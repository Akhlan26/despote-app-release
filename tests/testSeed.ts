import fs from 'node:fs/promises'
import path from 'node:path'
import { getDb } from '../electron/db/connection'
import { getMusicRoot } from '../electron/download/musicRoot'
import { sanitizeFilename } from '../electron/download/sanitize'

// Seeding de bibliothèque pour les tests E2E (Playwright, tests/dedup.spec.ts) :
// il n'existe aucun autre moyen de faire apparaître des titres en base sans un
// vrai import externe (OAuth indisponible en test). Ce fichier n'est câblé sur
// aucun canal IPC ici — c'est main.ts qui décide de l'exposer, derrière la
// double garde (!app.isPackaged && DESPOTE_E2E_SEED=1) documentée là-bas.
// Toute entrée venant du renderer/IPC est validée ici (jamais de SQL libre).

export interface SeedTrackInput {
  title: string
  artist: string
  duration: number | null
  externalId?: string | null
  downloaded?: boolean
  queuePending?: boolean
}

function assertSeedTrackInput(v: unknown): SeedTrackInput {
  if (typeof v !== 'object' || v === null) throw new Error('SeedTrackInput invalide.')
  const o = v as Record<string, unknown>
  if (typeof o.title !== 'string' || !o.title.trim()) throw new Error('title invalide.')
  if (typeof o.artist !== 'string' || !o.artist.trim()) throw new Error('artist invalide.')
  if (o.duration !== null && typeof o.duration !== 'number') throw new Error('duration invalide.')
  if (o.externalId !== undefined && o.externalId !== null && typeof o.externalId !== 'string') {
    throw new Error('externalId invalide.')
  }
  if (o.queuePending && !o.externalId) throw new Error('queuePending nécessite externalId.')
  return {
    title: o.title,
    artist: o.artist,
    duration: (o.duration as number | null) ?? null,
    externalId: (o.externalId as string | null | undefined) ?? null,
    downloaded: Boolean(o.downloaded),
    queuePending: Boolean(o.queuePending),
  }
}

function getOrCreateArtist(artistName: string): number {
  const db = getDb()
  const existing = db.prepare('SELECT id FROM artists WHERE name = ?').get(artistName) as { id: number } | undefined
  if (existing) return existing.id
  return Number(db.prepare('INSERT INTO artists (name) VALUES (?)').run(artistName).lastInsertRowid)
}

export interface SeedTrackResult {
  trackId: number
  filePath: string | null
}

// Crée un titre synthétique (+ fichier bidon sous un dossier dédié si
// `downloaded`, pour que le test de corbeille ait un vrai fichier à envoyer
// à shell.trashItem) et, si demandé, une entrée download_queue pending.
// Renvoie filePath (pas seulement l'id) pour que le test puisse vérifier
// avec fs.existsSync que le fichier a bien disparu de cet emplacement après
// une fusion "corbeille" — l'API publique (DespoteAPI) n'expose jamais de
// chemin de fichier arbitraire, seulement ce canal de test le fait.
export async function seedTrack(raw: unknown): Promise<SeedTrackResult> {
  const input = assertSeedTrackInput(raw)
  const db = getDb()
  const artistId = getOrCreateArtist(input.artist)

  let filePath: string | null = null
  if (input.downloaded) {
    const dir = path.join(getMusicRoot(), 'E2E Fixtures')
    await fs.mkdir(dir, { recursive: true })
    filePath = path.join(dir, `${sanitizeFilename(input.title)}-${Date.now()}-${Math.random().toString(36).slice(2)}.mp3`)
    await fs.writeFile(filePath, 'fixture audio (test E2E, contenu sans importance)')
  }

  const trackId = Number(
    db
      .prepare(
        `INSERT INTO tracks (artist_id, title, duration_seconds, external_id, file_path)
         VALUES (@artistId, @title, @duration, @externalId, @filePath)`,
      )
      .run({
        artistId,
        title: input.title,
        duration: input.duration,
        externalId: input.externalId,
        filePath,
      }).lastInsertRowid,
  )

  if (input.queuePending) {
    db.exec('CREATE TABLE IF NOT EXISTS plugin_spotify_download_queue (id INTEGER PRIMARY KEY AUTOINCREMENT, spotify_track_id TEXT NOT NULL UNIQUE, status TEXT NOT NULL DEFAULT \'pending\', attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT, created_at TEXT NOT NULL DEFAULT (datetime(\'now\')))')
    db.prepare("INSERT INTO plugin_spotify_download_queue (spotify_track_id, status) VALUES (?, 'pending')").run(input.externalId)
  }

  return { trackId, filePath }
}

// Pour le test manuel #6 de 01_MODULE_DEDOUBLONNAGE.md (bibliothèque 5000+
// pistes, analyse de doublons < 2 s) : une boucle de seedTrack() (un aller-
// retour IPC par titre) serait elle-même plus lente que ce qu'on cherche à
// mesurer. Une seule transaction, artiste dédié par titre (pas de fan-out de
// paires candidates accidentel — l'objectif est l'échelle brute, pas un
// scénario de doublons).
//
// Durées pseudo-aléatoires étalées sur 60-480 s (plage réaliste d'une
// bibliothèque réelle), PAS un cycle court répété : le blocking par bucket de
// 5 s (dedupEngine.ts) suppose des durées dispersées comme de vrais morceaux
// — un cycle de peu de valeurs distinctes concentre artificiellement des
// centaines de titres dans les mêmes buckets, un scénario pathologique que
// personne n'a en pratique, pas une mesure de perf honnête. RNG à graine fixe
// (LCG maison, déterministe) plutôt que Math.random() : un résultat de test
// reproductible d'un run à l'autre.
function seededRandom(seed: number): () => number {
  let s = seed
  return () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff
    return s / 0x7fffffff
  }
}

// Mots piochés pour composer des titres variés (pas un simple suffixe
// numérique sur un préfixe commun) : "QA Perf Track 123"/"QA Perf Track 124"
// partagent un long préfixe identique, que le fuzzy-match (conçu pour
// pardonner de petites variations, ex. "Remastered") juge artificiellement
// très proches — ça gonflerait le nombre de paires candidates au-delà de ce
// qu'une bibliothèque réelle (titres réellement différents) produirait.
const TITLE_WORDS = [
  'Midnight', 'Ocean', 'Fire', 'Shadow', 'Golden', 'Broken', 'Electric', 'Silent',
  'Wild', 'Neon', 'Crystal', 'Velvet', 'Northern', 'Distant', 'Hollow', 'Radiant',
  'Iron', 'Paper', 'Winter', 'Echo', 'Amber', 'Frozen', 'Falling', 'Burning',
]

function pick<T>(rand: () => number, arr: T[]): T {
  return arr[Math.floor(rand() * arr.length)]
}

export function seedManyTracks(rawCount: unknown): { seeded: number } {
  const count = typeof rawCount === 'number' && Number.isInteger(rawCount) && rawCount > 0 ? rawCount : 0
  if (count === 0) throw new Error('count invalide.')
  const db = getDb()
  const rand = seededRandom(42)
  const insertArtist = db.prepare('INSERT INTO artists (name) VALUES (?)')
  const insertTrack = db.prepare(
    'INSERT INTO tracks (artist_id, title, duration_seconds) VALUES (?, ?, ?)',
  )
  const tx = db.transaction(() => {
    for (let i = 0; i < count; i++) {
      const artistId = Number(insertArtist.run(`QA Perf Artist ${i}`).lastInsertRowid)
      const duration = 60 + Math.floor(rand() * 420)
      const title = `${pick(rand, TITLE_WORDS)} ${pick(rand, TITLE_WORDS)} ${pick(rand, TITLE_WORDS)}`
      insertTrack.run(artistId, title, duration)
    }
  })
  tx()
  return { seeded: count }
}

function assertIdArray(v: unknown): number[] {
  if (!Array.isArray(v) || !v.every((x) => typeof x === 'number' && Number.isInteger(x) && x >= 0)) {
    throw new Error('Liste de track ids invalide.')
  }
  return v
}

function assertNonEmptyString(v: unknown, label: string): string {
  if (typeof v !== 'string' || !v.trim()) throw new Error(`${label} invalide.`)
  return v
}

// Pour le test manuel #1 de 06_MODULE_SAUVEGARDE.md ("zéro refresh_token dans
// un export") : sans compte externe réel connecté en test (OAuth
// indisponible ici, cf. testSeed.ts en-tête), oauth_tokens reste vide et le
// test grep serait vide de sens (rien à trouver). Insère une fausse ligne
// pour vérifier que buildBackupData() (export.ts) l'exclut vraiment, pas
// seulement "il n'y avait rien à fuiter".
export function seedExternalToken(rawToken: unknown): void {
  const token = assertNonEmptyString(rawToken, 'token')
  const db = getDb()
  db.exec('CREATE TABLE IF NOT EXISTS plugin_spotify_oauth_tokens (provider TEXT PRIMARY KEY, refresh_token TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT (datetime(\'now\')))')
  db
    .prepare(
      `INSERT INTO plugin_spotify_oauth_tokens (provider, refresh_token) VALUES ('external', ?)
       ON CONFLICT(provider) DO UPDATE SET refresh_token = excluded.refresh_token`,
    )
    .run(token)
}

// Crée une playlist synthétique contenant les titres donnés, dans l'ordre
// (position croissante) — pour le test §5 #3 (fusion d'un doublon présent
// dans une playlist).
export function seedPlaylistWithTracks(rawName: unknown, rawTrackIds: unknown): number {
  const name = assertNonEmptyString(rawName, 'name')
  const trackIds = assertIdArray(rawTrackIds)
  const db = getDb()
  const playlistId = Number(db.prepare('INSERT INTO playlists (name) VALUES (?)').run(name).lastInsertRowid)
  trackIds.forEach((trackId, position) => {
    db.prepare('INSERT INTO playlist_tracks (playlist_id, track_id, position) VALUES (?, ?, ?)').run(
      playlistId,
      trackId,
      position,
    )
  })
  return playlistId
}
