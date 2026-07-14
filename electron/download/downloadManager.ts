import { app } from 'electron'
import fs from 'node:fs/promises'
import path from 'node:path'
import type Database from 'better-sqlite3-multiple-ciphers'
import { getDb } from '../db/connection'
import { runSpotdl, AUDIO_FORMAT } from './spotdlRunner'
import { sanitizeFilename } from './sanitize'

// Exportées : réutilisées telles quelles par playlistDownload.ts, pour que le
// téléchargement de playlist ait la même résilience (retries, coupe-circuit)
// que la queue principale plutôt qu'une version au rabais.
export const MAX_ATTEMPTS = 3
// Coupe-circuit : plusieurs échecs consécutifs (pas forcément le même titre)
// indiquent probablement un problème systémique (réseau coupé, spotDL/ffmpeg
// cassé) plutôt que des titres individuellement introuvables. Sans ça, une
// coupure réseau pendant un import de plusieurs milliers de titres
// épuiserait les tentatives de TOUTE la bibliothèque en quelques minutes
// (cf. CLAUDE.md, test "couper le wifi en plein téléchargement").
export const CONSECUTIVE_FAILURE_LIMIT = 3

// Plusieurs téléchargements à la fois : le temps par titre est dominé par de
// l'attente réseau (YouTube, paroles), pas du calcul — le paralléliser réduit
// le temps total sans rien changer à la sécurité (chaque titre a déjà son
// propre dossier de staging isolé, cf. spotdlRunner.ts). 3 à la fois est un
// compromis : assez pour accélérer nettement, pas assez pour se faire
// throttle/bannir par YouTube comme le ferait un scraping massif en parallèle.
export const CONCURRENT_DOWNLOADS = 3

export interface DownloadProgress {
  trackId: number
  title: string
  artist: string
  status: 'downloading' | 'completed' | 'failed'
  error?: string
  remaining: number
}

export interface QueueSummary {
  pending: number
  failed: number
  totalTracks: number
  downloadedTracks: number
}

export function getMusicRoot(): string {
  return path.join(app.getPath('music'), 'Despote Hi-Fi')
}

export function getStagingRoot(): string {
  return path.join(app.getPath('temp'), 'despote-hifi-staging')
}

// Un seul traitement de queue à la fois (protège contre un double-clic sur
// "Démarrer" qui lancerait deux boucles concurrentes sur la même base).
let isProcessing = false
let stopRequested = false

export function requestStop(): void {
  stopRequested = true
}

export function isDownloading(): boolean {
  return isProcessing
}

// À appeler une fois au démarrage de l'app : toute ligne encore "downloading"
// vient d'un crash/coupure pendant un téléchargement précédent (test CLAUDE.md
// #7). On la remet en pending pour qu'elle soit retentée, et on nettoie le
// dossier de staging correspondant (fichier potentiellement à moitié écrit).
export async function resetStaleDownloads(): Promise<void> {
  const db = getDb()
  const stale = db
    .prepare("SELECT spotify_track_id FROM download_queue WHERE status = 'downloading'")
    .all() as { spotify_track_id: string }[]

  db.prepare("UPDATE download_queue SET status = 'pending' WHERE status = 'downloading'").run()

  for (const { spotify_track_id: spotifyId } of stale) {
    await fs.rm(path.join(getStagingRoot(), spotifyId), { recursive: true, force: true })
  }
}

export function enqueuePendingTracks(): number {
  const db = getDb()
  const result = db
    .prepare(
      `INSERT INTO download_queue (spotify_track_id)
       SELECT spotify_id FROM tracks
       WHERE file_path IS NULL AND spotify_id IS NOT NULL
       ON CONFLICT(spotify_track_id) DO NOTHING`,
    )
    .run()
  return result.changes
}

// Remet à zéro les titres définitivement échoués : ils repartent pour
// MAX_ATTEMPTS tentatives fraîches (sans ça, un seul nouvel échec les
// renverrait direct en "failed" puisque `attempts` resterait à son maximum).
export function retryFailedTracks(): number {
  const db = getDb()
  const result = db
    .prepare("UPDATE download_queue SET status = 'pending', attempts = 0, last_error = NULL WHERE status = 'failed'")
    .run()
  return result.changes
}

export interface FailedTrackInfo {
  title: string
  artist: string
  error: string
}

export function getFailedTracks(): FailedTrackInfo[] {
  const db = getDb()
  return db
    .prepare(
      `SELECT t.title AS title, a.name AS artist, q.last_error AS error
       FROM download_queue q
       JOIN tracks t ON t.spotify_id = q.spotify_track_id
       JOIN artists a ON a.id = t.artist_id
       WHERE q.status = 'failed'
       ORDER BY q.id`,
    )
    .all() as FailedTrackInfo[]
}

export function getQueueSummary(): QueueSummary {
  const db = getDb()
  const pending = (
    db.prepare("SELECT count(*) AS c FROM download_queue WHERE status IN ('pending', 'downloading')").get() as {
      c: number
    }
  ).c
  const failed = (
    db.prepare("SELECT count(*) AS c FROM download_queue WHERE status = 'failed'").get() as { c: number }
  ).c
  const totalTracks = (db.prepare('SELECT count(*) AS c FROM tracks').get() as { c: number }).c
  const downloadedTracks = (
    db.prepare('SELECT count(*) AS c FROM tracks WHERE file_path IS NOT NULL').get() as { c: number }
  ).c

  return { pending, failed, totalTracks, downloadedTracks }
}

export interface TrackToDownload {
  trackId: number
  spotifyId: string
  title: string
  artistName: string
  albumTitle: string | null
}

// Cœur du téléchargement, réutilisé par la queue principale et par le
// téléchargement de playlist (electron/download/playlistDownload.ts) :
// télécharge, place le fichier dans Artiste/Album/Titre.mp3, met à jour
// tracks.file_path/lyrics_path. Ne touche pas à download_queue — c'est aux
// appelants de gérer leur propre suivi (queue partagée ou liste de playlist).
export async function downloadTrackToLibrary(track: TrackToDownload): Promise<void> {
  const db = getDb()
  const stagingDir = path.join(getStagingRoot(), track.spotifyId)

  try {
    const { audioPath, lyricsPath } = await runSpotdl(track.spotifyId, stagingDir)

    const artistDir = sanitizeFilename(track.artistName)
    const albumDir = sanitizeFilename(track.albumTitle ?? 'Titres divers')
    const fileBase = sanitizeFilename(track.title)
    const finalDir = path.join(getMusicRoot(), artistDir, albumDir)
    await fs.mkdir(finalDir, { recursive: true })

    const finalAudioPath = path.join(finalDir, `${fileBase}.${AUDIO_FORMAT}`)
    await fs.rename(audioPath, finalAudioPath)

    let finalLyricsPath: string | null = null
    if (lyricsPath) {
      finalLyricsPath = path.join(finalDir, `${fileBase}.lrc`)
      await fs.rename(lyricsPath, finalLyricsPath)
    }

    db.prepare('UPDATE tracks SET file_path = ?, lyrics_path = ? WHERE id = ?').run(
      finalAudioPath,
      finalLyricsPath,
      track.trackId,
    )
  } finally {
    await fs.rm(stagingDir, { recursive: true, force: true })
  }
}

interface QueuedTrack extends TrackToDownload {
  queueId: number
  attempts: number
}

// Lit ET marque "downloading" en deux appels synchrones consécutifs, sans
// `await` entre les deux : Node étant mono-thread, aucun autre worker ne peut
// s'intercaler entre la lecture et l'écriture, donc deux workers concurrents
// ne peuvent jamais réclamer la même ligne malgré l'absence de verrou explicite.
function claimNextTrack(db: Database.Database): QueuedTrack | undefined {
  const next = db
    .prepare(
      `SELECT
         q.id AS queueId, q.attempts AS attempts,
         t.id AS trackId, t.spotify_id AS spotifyId, t.title AS title,
         a.name AS artistName, al.title AS albumTitle
       FROM download_queue q
       JOIN tracks t ON t.spotify_id = q.spotify_track_id
       JOIN artists a ON a.id = t.artist_id
       LEFT JOIN albums al ON al.id = t.album_id
       WHERE q.status = 'pending'
       ORDER BY q.id
       LIMIT 1`,
    )
    .get() as QueuedTrack | undefined

  if (next) {
    db.prepare("UPDATE download_queue SET status = 'downloading' WHERE id = ?").run(next.queueId)
  }

  return next
}

export type StopReason = 'empty' | 'stopped' | 'circuit-breaker'

// Traite un titre déjà réclamé (claimNextTrack) et renvoie true en cas de
// succès, false en cas d'échec — utilisé par chaque worker de processQueue.
async function downloadOneTrack(
  db: Database.Database,
  next: QueuedTrack,
  onProgress: (progress: DownloadProgress) => void,
): Promise<boolean> {
  const remaining = (
    db.prepare("SELECT count(*) AS c FROM download_queue WHERE status IN ('pending', 'downloading')").get() as {
      c: number
    }
  ).c

  onProgress({
    trackId: next.trackId,
    title: next.title,
    artist: next.artistName,
    status: 'downloading',
    remaining,
  })

  try {
    await downloadTrackToLibrary(next)
    db.prepare('DELETE FROM download_queue WHERE id = ?').run(next.queueId)

    onProgress({
      trackId: next.trackId,
      title: next.title,
      artist: next.artistName,
      status: 'completed',
      remaining: remaining - 1,
    })
    return true
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    const attempts = next.attempts + 1
    const status = attempts >= MAX_ATTEMPTS ? 'failed' : 'pending'
    db.prepare('UPDATE download_queue SET status = ?, attempts = ?, last_error = ? WHERE id = ?').run(
      status,
      attempts,
      message,
      next.queueId,
    )

    onProgress({
      trackId: next.trackId,
      title: next.title,
      artist: next.artistName,
      status: 'failed',
      error: message,
      remaining: remaining - (status === 'failed' ? 1 : 0),
    })
    return false
  }
}

export async function processQueue(
  onProgress: (progress: DownloadProgress) => void,
): Promise<StopReason> {
  if (isProcessing) return 'stopped'
  isProcessing = true
  stopRequested = false
  let consecutiveFailures = 0
  let circuitBroken = false

  const db = getDb()

  // CONCURRENT_DOWNLOADS workers tournent en parallèle, chacun réclamant le
  // prochain titre disponible via claimNextTrack (sûr sans verrou explicite,
  // cf. son commentaire) jusqu'à ce qu'il n'y ait plus rien, qu'un arrêt soit
  // demandé, ou que le coupe-circuit se déclenche (partagé entre workers :
  // un problème réseau touche généralement plusieurs téléchargements
  // simultanés en même temps, pas un seul).
  async function worker(): Promise<void> {
    for (;;) {
      if (stopRequested || circuitBroken) return

      const next = claimNextTrack(db)
      if (!next) return

      const success = await downloadOneTrack(db, next, onProgress)

      if (success) {
        consecutiveFailures = 0
      } else {
        consecutiveFailures++
        if (consecutiveFailures >= CONSECUTIVE_FAILURE_LIMIT) {
          circuitBroken = true
          return
        }
      }
    }
  }

  try {
    await Promise.all(Array.from({ length: CONCURRENT_DOWNLOADS }, () => worker()))
  } finally {
    isProcessing = false
  }

  if (stopRequested) return 'stopped'
  if (circuitBroken) return 'circuit-breaker'
  return 'empty'
}
