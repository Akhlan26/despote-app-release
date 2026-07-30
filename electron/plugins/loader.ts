// Chargeur de plugins — découverte, activation, désactivation, désinstallation.
// Appelé après l'ouverture de la connexion DB et la sélection du profil actif.
//
// Flux :
//   1. scan plugins/*/manifest.json (un niveau, pas récursif)
//   2. validation de chaque manifeste → invalide = log + ignoré, jamais crash
//   3. pour chaque manifeste valide : lit plugin_enabled:<id> dans app_state
//   4. pour chaque plugin activé : charge son module, exécute ses migrations
//      de schéma, appelle activate(ctx)
//   5. expose des requêtes par point d'extension (getMetadataProviders, etc.)

import type Database from 'better-sqlite3-multiple-ciphers'
import type {
  PluginManifest,
  PluginModule,
  PluginContext,
  LoadedPlugin,
  MetadataProvider,
  ImportSource,
  AudioFileProvider,
  LyricsSource,
} from './types'
import type { ExternalArtistAlbum, ExternalAlbumTrackSimplified } from '../preload'
import { validateManifest, checkCoreVersion } from './manifest'
import { createEnforcement } from './enforcement'
import { runPluginMigrations } from './migration'
import fs from 'node:fs'
import path from 'node:path'

// ─── Erreurs ───────────────────────────────────────────────────

export class PluginLoadError extends Error {
  constructor(
    public readonly pluginId: string,
    message: string,
  ) {
    super(`[${pluginId}] Échec de chargement : ${message}`)
    this.name = 'PluginLoadError'
  }
}

// ─── État interne ───────────────────────────────────────────────

const plugins = new Map<string, LoadedPlugin>()
let pluginsRoot = ''
let db: Database.Database | null = null
let musicRoot = ''
// Version du noyau lue depuis package.json — utilisée pour vérifier
// coreVersionRange dans les manifestes de plugin.
let coreVersion = ''

// ─── API publique ───────────────────────────────────────────────

export function getCoreVersion(): string {
  return coreVersion
}

export function setCoreVersion(v: string): void {
  coreVersion = v
}

// Initialise le chargeur : découvre les plugins et active ceux qui sont
// marqués comme activés dans app_state. À appeler APRÈS l'ouverture de la
// connexion DB (getDb()) et APRÈS la définition du profil actif (donc après
// avoir le musicRoot), une seule fois par profil.
export function initializePlugins(
  _db: Database.Database,
  _pluginsRoot: string,
  _musicRoot: string,
  _coreVersion: string,
  log: (msg: string) => void,
): void {
  db = _db
  pluginsRoot = _pluginsRoot
  musicRoot = _musicRoot
  coreVersion = _coreVersion
  plugins.clear()

  if (!fs.existsSync(pluginsRoot)) {
    log(`Dossier plugins/ absent (${pluginsRoot}) — aucun plugin à charger.`)
    return
  }

  const entries = fs.readdirSync(pluginsRoot, { withFileTypes: true })
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const pluginDir = path.join(pluginsRoot, entry.name)
    const manifestPath = path.join(pluginDir, 'manifest.json')

    if (!fs.existsSync(manifestPath)) {
      log(`Dossier plugins/${entry.name}/ ignoré : pas de manifest.json.`)
      continue
    }

    let manifest: PluginManifest
    try {
      const raw = fs.readFileSync(manifestPath, 'utf-8')
      const parsed = JSON.parse(raw)
      manifest = validateManifest(parsed)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      log(`Manifeste plugins/${entry.name}/manifest.json INVALIDE — plugin ignoré. ${msg}`)
      continue
    }

    // Vérifie coreVersionRange — un plugin déclaré pour une version
    // incompatible du noyau est ignoré (pas de chargement partiel).
    if (!checkCoreVersion(coreVersion, manifest.coreVersionRange)) {
      log(
        `Plugin "${manifest.id}" ignoré : coreVersionRange "${manifest.coreVersionRange}" ` +
          `incompatible avec la version du noyau "${coreVersion}".`,
      )
      continue
    }

    // Vérifie qu'aucun autre plugin déjà découvert n'a le même id
    if (plugins.has(manifest.id)) {
      log(
        `Plugin "${manifest.id}" ignoré (doublon) : un plugin avec cet id ` +
          `est déjà chargé depuis "${plugins.get(manifest.id)!.dirPath}".`,
      )
      continue
    }

    // Vérifie qu'aucun autre plugin déjà découvert n'a le même tablePrefix
    const prefix = manifest.capabilities.database?.tablePrefix
    if (prefix) {
      let prefixConflict = false
      for (const [existingId, existing] of plugins) {
        const existingPrefix = existing.manifest.capabilities.database?.tablePrefix
        if (existingPrefix === prefix) {
          log(
            `Plugin "${manifest.id}" ignoré : le préfixe de table "${prefix}" ` +
              `est déjà déclaré par le plugin "${existingId}".`,
          )
          prefixConflict = true
          break
        }
      }
      if (prefixConflict) continue
    }

    // Lecture de l'état d'activation dans app_state.
    // Clé absente = activé par défaut (un plugin fraîchement découvert est actif).
    const stateRow = db
      .prepare('SELECT value FROM app_state WHERE key = ?')
      .get(`plugin_enabled:${manifest.id}`) as { value: string } | undefined
    const enabled = stateRow ? stateRow.value === 'true' : true

    if (enabled) {
      const loaded = activatePlugin(manifest, pluginDir, log)
      if (loaded) {
        plugins.set(manifest.id, loaded)
        log(`Plugin "${manifest.id}" v${manifest.version} activé.`)
      }
    } else {
      // Plugin désactivé : on enregistre son manifeste pour pouvoir le
      // réactiver plus tard, mais on ne charge pas son module.
      plugins.set(manifest.id, {
        module: { migrations: [] },
        manifest,
        dirPath: pluginDir,
        enabled: false,
        schemaVersion: 0,
      })
      log(`Plugin "${manifest.id}" désactivé (plugin_enabled:${manifest.id}=false).`)
    }
  }
}

// Active un plugin individuel — charge son module, exécute ses migrations,
// crée un contexte et appelle activate().
function activatePlugin(
  manifest: PluginManifest,
  pluginDir: string,
  log: (msg: string) => void,
): LoadedPlugin | null {
  const mod = loadPluginModule(pluginDir, manifest.id, log)
  if (!mod) return null

  // Exécute les migrations de schéma propres au plugin avant que son code
  // ne commence à interagir avec ses tables.
  if (mod.migrations && mod.migrations.length > 0 && db) {
    try {
      runPluginMigrations(manifest.id, db, mod.migrations)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      const causeDetail = err instanceof Error && err.cause ? ` (cause: ${err.cause instanceof Error ? err.cause.message : String(err.cause)})` : ''
      log(`Plugin "${manifest.id}" : échec des migrations — désactivé. ${msg}${causeDetail}`)
      setPluginEnabledFlag(manifest.id, false)
      return null
    }
  }

  // Récupère la version de schéma actuelle du plugin
  let schemaVersion = 0
  if (db) {
    const row = db
      .prepare('SELECT version FROM plugin_schema_versions WHERE plugin_id = ?')
      .get(manifest.id) as { version: number } | undefined
    schemaVersion = row?.version ?? 0
  }

  // Contexte passé au plugin — les fonctions d'enforcement sont pré-liées
  // à son id et ses capabilities.
  const ctx: PluginContext = {
    id: manifest.id,
    manifest,
    musicRoot,
    ...createEnforcement(manifest.id, manifest.capabilities, musicRoot),
  }

  try {
    if (mod.activate) {
      const result = mod.activate(ctx)
      if (result instanceof Promise) {
        // Activation asynchrone — on log mais on ne bloque pas le
        // démarrage. Le plugin est considéré comme actif immédiatement ;
        // si son activation échoue plus tard, il devra le signaler
        // lui-même.
        result.catch((err: unknown) => {
          const msg = err instanceof Error ? err.message : String(err)
          log(`Plugin "${manifest.id}" : erreur d'activation asynchrone — ${msg}`)
        })
      }
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    log(`Plugin "${manifest.id}" : erreur d'activation — ${msg}`)
  }

  return {
    module: mod,
    manifest,
    dirPath: pluginDir,
    enabled: true,
    schemaVersion,
  }
}

// Charge le module d'un plugin depuis son dossier.
// En production, le plugin est compilé en .js par tsc. En développement,
// le chemin peut pointer vers du .ts (via ts-node/esm) ou du .js si déjà
// compilé. On essaie les extensions dans l'ordre.
function loadPluginModule(pluginDir: string, manifestId: string, log: (msg: string) => void): PluginModule | null {
  const candidates = ['index.js', 'index.cjs', 'index.mjs']

  // En dev/build, le plugin est compilé par Vite dans dist-electron/plugins/<id>/
  // On utilise __dirname (toujours le dossier de ce module) plutôt que
  // app.getAppPath() qui, en test E2E (electron.launch), pointe vers
  // l'installation d'Electron et pas la racine du projet.
  const compiledDir = path.join(__dirname, '..', 'dist-electron', 'plugins', manifestId)
  for (const candidate of candidates) {
    const fullPath = path.resolve(compiledDir, candidate)
    if (!fs.existsSync(fullPath)) continue
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const mod = require(fullPath) as { default?: PluginModule } & PluginModule
      const plugin: PluginModule = mod.default ?? mod
      if (typeof plugin !== 'object' || plugin === null) {
        log(`Plugin "${manifestId}" : l'export n'est pas un objet valide (compiled).`)
        continue
      }
      return plugin
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      log(`Plugin "${manifestId}" : échec de chargement de ${candidate} depuis dist-electron — ${msg}`)
    }
  }

  // Fallback : dossier source (ex. si le plugin est un .js pur déjà présent)
  for (const candidate of candidates) {
    const fullPath = path.resolve(pluginDir, candidate)
    if (!fs.existsSync(fullPath)) continue
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const mod = require(fullPath) as { default?: PluginModule } & PluginModule
      const plugin: PluginModule = mod.default ?? mod
      if (typeof plugin !== 'object' || plugin === null) {
        log(`Plugin dans "${pluginDir}" : l'export n'est pas un objet valide.`)
        continue
      }
      return plugin
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      log(`Plugin dans "${pluginDir}" : échec de chargement de ${candidate} — ${msg}`)
    }
  }

  log(`Plugin "${manifestId}" : aucun point d'entrée trouvé (index.js, .cjs, .mjs).`)
  return null
}

// ─── Activation / désactivation à chaud ─────────────────────────

export function enablePlugin(pluginId: string, log: (msg: string) => void): boolean {
  const existing = plugins.get(pluginId)
  if (!existing) {
    log(`Plugin "${pluginId}" introuvable — activation impossible.`)
    return false
  }
  if (existing.enabled) {
    log(`Plugin "${pluginId}" déjà activé.`)
    return true
  }

  setPluginEnabledFlag(pluginId, true)

  const loaded = activatePlugin(existing.manifest, existing.dirPath, log)
  if (!loaded) {
    setPluginEnabledFlag(pluginId, false)
    return false
  }
  plugins.set(pluginId, loaded)
  return true
}

export function disablePlugin(pluginId: string, log: (msg: string) => void): boolean {
  const existing = plugins.get(pluginId)
  if (!existing) {
    log(`Plugin "${pluginId}" introuvable — désactivation impossible.`)
    return false
  }
  if (!existing.enabled) {
    log(`Plugin "${pluginId}" déjà désactivé.`)
    return true
  }

  try {
    if (existing.module.deactivate) {
      const result = existing.module.deactivate()
      if (result instanceof Promise) {
        result.catch((err: unknown) => {
          log(`Plugin "${pluginId}" : erreur de désactivation asynchrone — ${String(err)}`)
        })
      }
    }
  } catch (err) {
    log(`Plugin "${pluginId}" : erreur de désactivation — ${String(err)}`)
  }

  setPluginEnabledFlag(pluginId, false)

  plugins.set(pluginId, {
    module: { migrations: existing.module.migrations ?? [] },
    manifest: existing.manifest,
    dirPath: existing.dirPath,
    enabled: false,
    schemaVersion: existing.schemaVersion,
  })

  return true
}

// ─── Désinstallation ────────────────────────────────────────────

// Question ouverte 2 TRANCHÉE (Option A/C fusion, 29/07/2026) :
// désinstaller retire exactement ce que le manifeste déclare posséder —
// tables préfixées et colonnes ajoutées aux tables noyau. Tout ce que le
// noyau a lui-même écrit (métadonnées de base, fichier audio, playlist…)
// reste intact. Supprime aussi l'entrée dans plugin_schema_versions et le
// flag plugin_enabled:<id> dans app_state.
export function uninstallPlugin(pluginId: string, log: (msg: string) => void): boolean {
  const existing = plugins.get(pluginId)
  if (!existing) {
    log(`Plugin "${pluginId}" introuvable — désinstallation impossible.`)
    return false
  }

  // Désactive d'abord (nettoie IPC, arrête processus)
  disablePlugin(pluginId, log)

  const caps = existing.manifest.capabilities

  // Toutes les suppressions DDL dans une transaction unique : si l'une
  // échoue, rien n'est commité (même contrat que migrations.ts).
  if (caps.database && db) {
    try {
      db.pragma('foreign_keys = OFF')
      db.transaction(() => {
        // Supprime les tables du plugin (préfixées par son tablePrefix)
        if (caps.database?.tablePrefix) {
          const prefix = caps.database.tablePrefix
          const tables = db!
            .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE ?")
            .all(`${prefix}%`) as { name: string }[]
          for (const { name } of tables) {
            db!.exec(`DROP TABLE IF EXISTS "${name}"`)
            log(`Désinstallation de "${pluginId}" : table "${name}" supprimée.`)
          }
        }

        // Supprime les colonnes ajoutées aux tables noyau.
        if (caps.database?.columns) {
          for (const [table, columns] of Object.entries(caps.database.columns)) {
            for (const col of columns) {
              db!.exec(`ALTER TABLE "${table}" DROP COLUMN "${col}"`)
              log(`Désinstallation de "${pluginId}" : colonne "${table}.${col}" supprimée.`)
            }
          }
        }

        // Nettoie les métadonnées du plugin dans le noyau
        db!.prepare('DELETE FROM plugin_schema_versions WHERE plugin_id = ?').run(pluginId)
        db!.prepare('DELETE FROM app_state WHERE key = ?').run(`plugin_enabled:${pluginId}`)
      })()
      db.pragma('foreign_keys = ON')
    } catch (err) {
      db.pragma('foreign_keys = ON')
      log(
        `Désinstallation de "${pluginId}" : échec (transaction annulée) — ${String(err)}`,
      )
      return false
    }
  } else if (db) {
    // Pas de capabilities database : nettoie juste les métadonnées
    db.prepare('DELETE FROM plugin_schema_versions WHERE plugin_id = ?').run(pluginId)
    db.prepare('DELETE FROM app_state WHERE key = ?').run(`plugin_enabled:${pluginId}`)
  }

  plugins.delete(pluginId)
  return true
}

// ─── Requêtes par point d'extension ─────────────────────────────

export function getMetadataProviders(): MetadataProvider[] {
  const result: MetadataProvider[] = []
  for (const p of plugins.values()) {
    if (!p.enabled) continue
    for (const mp of p.module.metadataProviders ?? []) {
      result.push(mp)
    }
  }
  return result
}

export function getImportSources(): ImportSource[] {
  const result: ImportSource[] = []
  for (const p of plugins.values()) {
    if (!p.enabled) continue
    for (const is of p.module.importSources ?? []) {
      result.push(is)
    }
  }
  return result
}

export function getAudioFileProviders(): AudioFileProvider[] {
  const result: AudioFileProvider[] = []
  for (const p of plugins.values()) {
    if (!p.enabled) continue
    for (const afp of p.module.audioFileProviders ?? []) {
      result.push(afp)
    }
  }
  return result
}

export function getLyricsSources(): LyricsSource[] {
  const result: LyricsSource[] = []
  for (const p of plugins.values()) {
    if (!p.enabled) continue
    for (const ls of p.module.lyricsSources ?? []) {
      result.push(ls)
    }
  }
  return result
}

// ─── Utilitaires ────────────────────────────────────────────────

export function getLoadedPlugins(): LoadedPlugin[] {
  return [...plugins.values()]
}

export function getPlugin(pluginId: string): LoadedPlugin | undefined {
  return plugins.get(pluginId)
}

export function isPluginEnabled(pluginId: string): boolean {
  return plugins.get(pluginId)?.enabled ?? false
}

// ─── Interne ────────────────────────────────────────────────────

function setPluginEnabledFlag(pluginId: string, enabled: boolean): void {
  if (!db) return
  db.prepare(
    `INSERT INTO app_state (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  ).run(`plugin_enabled:${pluginId}`, String(enabled))
}

export async function notifyPluginsProfileActivate(): Promise<void> {
  for (const p of plugins.values()) {
    if (!p.enabled || !p.module.onProfileActivate) continue
    await p.module.onProfileActivate()
  }
}

export async function notifyPluginsProfileDeactivate(): Promise<void> {
  for (const p of plugins.values()) {
    if (!p.enabled || !p.module.onProfileDeactivate) continue
    await p.module.onProfileDeactivate()
  }
}

export function notifyPluginsAppQuit(): void {
  for (const p of plugins.values()) {
    if (!p.enabled || !p.module.onAppQuit) continue
    p.module.onAppQuit()
  }
}

let remoteCoverProvider: ((srcUrl: string) => Promise<{ path: string; contentType: string } | null>) | null = null

export function registerRemoteCoverProvider(
  fn: (srcUrl: string) => Promise<{ path: string; contentType: string } | null>,
): void {
  remoteCoverProvider = fn
}

export function getRemoteCoverFile(srcUrl: string): Promise<{ path: string; contentType: string } | null> | null {
  if (!remoteCoverProvider) return null
  return remoteCoverProvider(srcUrl)
}

// Point d'extension onTrackDeleted — appelé par electron/library/tracks.ts
// (deleteTrack / mergeTracks) quand un titre est supprimé. Le noyau ne connaît
// AUCUNE table de plugin (pas de table en dur, pas d'identifiant
// de piste spécifique) : il délègue à cette liste de callbacks. Un plugin qui a
// besoin de nettoyer ses tables propres s'y enregistre à l'activation.
// Pattern simple (tableau de callbacks) : pas d'abstraction générique
// superflue pour un cas d'usage encore unique (cf. 16_BASCULE_ET_AUDIT.md).
type TrackDeletedCallback = (trackId: number, externalId: string | null) => void
const trackDeletedCallbacks: TrackDeletedCallback[] = []

export function registerTrackDeletedCallback(cb: TrackDeletedCallback): void {
  trackDeletedCallbacks.push(cb)
}

export function unregisterTrackDeletedCallback(cb: TrackDeletedCallback): void {
  const idx = trackDeletedCallbacks.indexOf(cb)
  if (idx !== -1) trackDeletedCallbacks.splice(idx, 1)
}

export function notifyTrackDeleted(trackId: number, externalId: string | null): void {
  for (const cb of trackDeletedCallbacks) {
    try { cb(trackId, externalId) } catch { /* un callback qui échoue ne bloque pas les autres */ }
  }
}

// Discographie (Phase 3, module 12/11) : un plugin catalogue (externe
// aujourd'hui) peut s'enregistrer ici pour fournir la discographie d'un
// artiste LIÉ à son catalogue — le noyau (main.ts) l'appelle en priorité et
// retombe sur sa propre implémentation MusicBrainz (coreDiscography.ts) si
// aucun plugin n'est enregistré, ou si le plugin renvoie "pas de lien" pour
// cet artiste. Même pattern que remoteCoverProvider ci-dessus : un seul
// fournisseur actif à la fois (pas de second plugin catalogue prévu à ce
// stade, cf. 00_PHASE3_INDEX.md Q4).
export interface DiscographyProvider {
  getArtistDiscography(
    artistId: number,
    forceRefresh: boolean,
  ): Promise<
    | { ok: true; albums: ExternalArtistAlbum[]; fetchedAt: string; stale: boolean }
    | { ok: false; reason: string }
  >
  getAlbumTracks(
    albumExternalId: string,
    forceRefresh: boolean,
  ): Promise<{ tracks: ExternalAlbumTrackSimplified[]; fetchedAt: string; stale: boolean }>
}

let discographyProvider: DiscographyProvider | null = null

export function registerDiscographyProvider(provider: DiscographyProvider): void {
  discographyProvider = provider
}

export function getDiscographyProvider(): DiscographyProvider | null {
  return discographyProvider
}
