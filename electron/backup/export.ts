import fs from 'node:fs/promises'
import fsSync from 'node:fs'
import path from 'node:path'
import { app, nativeImage, Notification } from 'electron'
import type Database from 'better-sqlite3-multiple-ciphers'
import { getDb } from '../db/connection'
import { getActiveProfile } from '../profiles/activeProfile'
import { getMusicRoot } from '../download/musicRoot'
import { moveFile } from '../download/atomicMove'
import { logError } from '../lib/errorLog'
import { BackupFailureError } from './backupErrors'
import { type BackupData } from './backupFormat'

// Clés app_state noyau toujours exportées. Les clés plugin_config:* (toute
// configuration de plugin) sont incluses dynamiquement : un futur second
// plugin est exporté sans aucun changement ici, et la connaissance d'une clé
// spécifique (plugin_config) n'appartient plus au noyau.
const CORE_EXPORT_KEYS = ['theme', 'playback'] as const

function getAppStateExportKeys(db: Database.Database): string[] {
  const pluginKeys = (db.prepare("SELECT key FROM app_state WHERE key LIKE 'plugin_config:%'").all() as { key: string }[]).map(r => r.key)
  return [...CORE_EXPORT_KEYS, ...pluginKeys]
}

// Ne touche JAMAIS oauth_tokens (refresh token externe) ni download_queue
// (état de file éphémère, pas de la bibliothèque) — cf. invariant CLAUDE.md
// "aucune clé API... dans les logs" et 06_MODULE_SAUVEGARDE.md §4.
function buildBackupData(db: Database.Database): BackupData {
  const exportKeys = getAppStateExportKeys(db)
  const placeholders = exportKeys.map(() => '?').join(',')
  const coreSchemaVersion = db.pragma('user_version', { simple: true }) as number
  const pluginVersions = (
    db.prepare('SELECT plugin_id, version FROM plugin_schema_versions').all() as {
      plugin_id: string
      version: number
    }[]
  ).reduce(
    (acc, row) => {
      acc[row.plugin_id] = row.version
      return acc
    },
    {} as Record<string, number>,
  )
  return {
    core_schema_version: coreSchemaVersion === 0 ? 1 : coreSchemaVersion,
    plugin_schema_versions: Object.keys(pluginVersions).length > 0 ? pluginVersions : undefined,
    exported_at: new Date().toISOString(),
    profile_name: getActiveProfile().name,
    artists: db.prepare('SELECT id, name FROM artists').all() as BackupData['artists'],
    albums: db.prepare('SELECT id, artist_id, title, cover_path FROM albums').all() as BackupData['albums'],
    tracks: db
      .prepare(
        `SELECT id, album_id, artist_id, title, duration_seconds, file_path, lyrics_path, external_id, added_at,
                external_metadata_json
         FROM tracks`,
      )
      .all() as BackupData['tracks'],
    playlists: db
      .prepare('SELECT id, name, external_id, created_at, cover_path FROM playlists')
      .all() as BackupData['playlists'],
    playlist_tracks: db
      .prepare('SELECT playlist_id, track_id, position FROM playlist_tracks')
      .all() as BackupData['playlist_tracks'],
    liked_tracks: db.prepare('SELECT track_id, added_at FROM liked_tracks').all() as BackupData['liked_tracks'],
    dedup_dismissals: db
      .prepare('SELECT track_a, track_b, dismissed_at FROM dedup_dismissals')
      .all() as BackupData['dedup_dismissals'],
    merged_external_ids: db
      .prepare('SELECT external_id, merged_at FROM merged_external_ids')
      .all() as BackupData['merged_external_ids'],
    app_state: db
      .prepare(`SELECT key, value FROM app_state WHERE key IN (${placeholders})`)
      .all(...exportKeys) as BackupData['app_state'],
  }
}

// Clés app_state internes au module (jamais dans APP_STATE_EXPORT_KEYS, donc
// jamais exportées) : dossier de destination choisi et statut de la dernière
// sauvegarde, affichés dans Réglages.
const BACKUP_DEST_KEY = 'backup_destination'
const LAST_BACKUP_AT_KEY = 'last_backup_at'
const LAST_BACKUP_STATUS_KEY = 'last_backup_status'
const LAST_BACKUP_ERROR_KEY = 'last_backup_error'

function readState(db: Database.Database, key: string): string | null {
  return (db.prepare('SELECT value FROM app_state WHERE key = ?').get(key) as { value: string } | undefined)?.value ?? null
}

function writeState(db: Database.Database, key: string, value: string): void {
  db.prepare(
    `INSERT INTO app_state (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  ).run(key, value)
}

// %MUSIQUE%\Despote Hi-Fi[\<profil>]\.backups par défaut : à côté des
// fichiers audio, pour qu'une sauvegarde du dossier Musique embarque tout
// (rationale de 06_MODULE_SAUVEGARDE.md §3 — le chemin exact `%MUSIC%\Despote\`
// du doc était basé sur un nom de dossier obsolète, corrigé ici pour suivre
// le vrai getMusicRoot()).
export function getBackupDir(): string {
  const custom = readState(getDb(), BACKUP_DEST_KEY)
  return custom || path.join(getMusicRoot(), '.backups')
}

export function setBackupDir(dir: string): void {
  writeState(getDb(), BACKUP_DEST_KEY, dir)
}

export interface BackupStatus {
  lastBackupAt: string | null
  lastBackupOk: boolean | null
  lastBackupError: string | null
  destination: string
}

export function getBackupStatus(): BackupStatus {
  const db = getDb()
  const status = readState(db, LAST_BACKUP_STATUS_KEY)
  return {
    lastBackupAt: readState(db, LAST_BACKUP_AT_KEY),
    lastBackupOk: status === null ? null : status === 'ok',
    lastBackupError: readState(db, LAST_BACKUP_ERROR_KEY),
    destination: getBackupDir(),
  }
}

function recordResult(db: Database.Database, ok: boolean, error?: string): void {
  writeState(db, LAST_BACKUP_STATUS_KEY, ok ? 'ok' : 'failed')
  writeState(db, LAST_BACKUP_AT_KEY, new Date().toISOString())
  writeState(db, LAST_BACKUP_ERROR_KEY, error ?? '')
}

const ROTATION_KEEP = 8
const STALE_MS = 7 * 24 * 60 * 60 * 1000
const FILE_PREFIX = 'despote-backup-v'

function backupFileName(date: Date, coreVersion: number): string {
  return `${FILE_PREFIX}v${coreVersion}-${date.toISOString().replace(/[:.]/g, '-')}.json`
}

// Garde les ROTATION_KEEP fichiers les plus récents (tri alphabétique = tri
// chronologique, l'horodatage ISO du nom de fichier est lexicographiquement
// ordonné). Best-effort : un fichier qu'on n'arrive pas à supprimer ne fait
// PAS échouer la sauvegarde qui vient de réussir — mais l'échec est quand
// même journalisé (pas juste avalé) pour rester diagnosticable si la
// rotation dérive silencieusement au-delà de ROTATION_KEEP.
async function rotateBackups(dir: string): Promise<void> {
  const entries = await fs.readdir(dir).catch(() => [] as string[])
  const files = entries.filter((f) => f.startsWith(FILE_PREFIX) && f.endsWith('.json')).sort()
  const excess = files.length - ROTATION_KEEP
  if (excess <= 0) return
  const failed: string[] = []
  await Promise.all(
    files.slice(0, excess).map((f) => fs.unlink(path.join(dir, f)).catch(() => failed.push(f))),
  )
  if (failed.length > 0) {
    logError('handled', new Error(`Rotation des sauvegardes : ${failed.length} ancien(s) fichier(s) non supprimé(s) (${failed.join(', ')}).`))
  }
}

export interface BackupResult {
  success: boolean
  path?: string
  error?: string
}

// Écriture atomique (temp + rename, cf. atomicMove.ts) : un Alt+F4 en plein
// milieu laisse au pire un .tmp orphelin, jamais un backup à moitié écrit
// dans la rotation.
export async function runBackup(): Promise<BackupResult> {
  const db = getDb()
  try {
    const data = buildBackupData(db)
    const dir = getBackupDir()
    await fs.mkdir(dir, { recursive: true })
    const finalPath = path.join(dir, backupFileName(new Date(), data.core_schema_version ?? 1))
    const tmpPath = `${finalPath}.tmp`
    await fs.writeFile(tmpPath, JSON.stringify(data, null, 2), 'utf-8')
    await moveFile(tmpPath, finalPath)
    await rotateBackups(dir)
    recordResult(db, true)
    return { success: true, path: finalPath }
  } catch (err) {
    const failure =
      err instanceof BackupFailureError ? err : BackupFailureError.fromRaw(err instanceof Error ? err.message : String(err))
    logError('handled', failure)
    recordResult(db, false, failure.userMessage)
    return { success: false, error: failure.userMessage }
  }
}

// Appelée depuis profiles:activate (main.ts), jamais depuis app.whenReady()
// (getDb() exige un profil actif). Volontairement non-awaited par
// l'appelant : ne doit jamais retarder l'activation du profil pour l'écriture
// d'un backup en arrière-plan.
export async function maybeAutoBackup(): Promise<void> {
  const db = getDb()
  const lastAt = readState(db, LAST_BACKUP_AT_KEY)
  const stale = !lastAt || Date.now() - new Date(lastAt).getTime() > STALE_MS
  if (!stale) return

  const result = await runBackup()
  // Un backup silencieux qui échoue en silence est pire que pas de backup
  // (fausse assurance, cf. 06_MODULE_SAUVEGARDE.md §5) : notification OS
  // native (déjà dans Electron, zéro dépendance) puisqu'aucune UI n'est
  // forcément ouverte au moment de cet échec.
  if (!result.success && Notification.isSupported()) {
    const iconPath = path.join(app.getAppPath(), '..', 'build', 'icon.png')
    new Notification({
      title: 'Sauvegarde Déspote Hi-Fi échouée',
      body: result.error ?? 'La sauvegarde automatique a échoué.',
      icon: fsSync.existsSync(iconPath) ? nativeImage.createFromPath(iconPath) : undefined,
    }).show()
  }
}
