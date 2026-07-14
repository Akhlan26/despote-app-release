import fs from 'node:fs/promises'
import path from 'node:path'
import { getDb } from '../db/connection'
import { sanitizeFilename } from './sanitize'
import {
  getMusicRoot,
  downloadTrackToLibrary,
  CONCURRENT_DOWNLOADS,
  MAX_ATTEMPTS,
  CONSECUTIVE_FAILURE_LIMIT,
  type TrackToDownload,
} from './downloadManager'

// Id spécial (aucune vraie playlist ne peut avoir cet id, AUTOINCREMENT part
// à 1) : les titres likés ne sont pas une vraie playlist en base (pas de
// ligne dans `playlists`), mais l'utilisateur veut pouvoir les télécharger
// exactement comme une playlist — même liste déroulante, même dossier dédié,
// même suivi de progression.
export const LIKED_SONGS_ID = 0

export interface PlaylistInfo {
  id: number
  name: string
  trackCount: number
  downloadedCount: number
}

export function listPlaylists(): PlaylistInfo[] {
  const db = getDb()

  const liked = db
    .prepare(
      `SELECT
         count(lt.track_id) AS trackCount,
         count(CASE WHEN t.file_path IS NOT NULL THEN 1 END) AS downloadedCount
       FROM liked_tracks lt
       JOIN tracks t ON t.id = lt.track_id`,
    )
    .get() as { trackCount: number; downloadedCount: number }

  const playlists = db
    .prepare(
      `SELECT
         p.id AS id, p.name AS name,
         count(pt.track_id) AS trackCount,
         count(CASE WHEN t.file_path IS NOT NULL THEN 1 END) AS downloadedCount
       FROM playlists p
       LEFT JOIN playlist_tracks pt ON pt.playlist_id = p.id
       LEFT JOIN tracks t ON t.id = pt.track_id
       GROUP BY p.id
       ORDER BY p.name`,
    )
    .all() as PlaylistInfo[]

  return [{ id: LIKED_SONGS_ID, name: 'Titres likés', ...liked }, ...playlists]
}

interface PlaylistTrack extends TrackToDownload {
  filePath: string | null
  lyricsPath: string | null
  position: number
}

function getPlaylistTracks(playlistId: number): PlaylistTrack[] {
  const db = getDb()

  if (playlistId === LIKED_SONGS_ID) {
    return db
      .prepare(
        `SELECT
           t.id AS trackId, t.spotify_id AS spotifyId, t.title AS title,
           a.name AS artistName, al.title AS albumTitle,
           t.file_path AS filePath, t.lyrics_path AS lyricsPath,
           row_number() OVER (ORDER BY lt.added_at) - 1 AS position
         FROM liked_tracks lt
         JOIN tracks t ON t.id = lt.track_id
         JOIN artists a ON a.id = t.artist_id
         LEFT JOIN albums al ON al.id = t.album_id
         ORDER BY lt.added_at`,
      )
      .all() as PlaylistTrack[]
  }

  return db
    .prepare(
      `SELECT
         t.id AS trackId, t.spotify_id AS spotifyId, t.title AS title,
         a.name AS artistName, al.title AS albumTitle,
         t.file_path AS filePath, t.lyrics_path AS lyricsPath,
         pt.position AS position
       FROM playlist_tracks pt
       JOIN tracks t ON t.id = pt.track_id
       JOIN artists a ON a.id = t.artist_id
       LEFT JOIN albums al ON al.id = t.album_id
       WHERE pt.playlist_id = ?
       ORDER BY pt.position`,
    )
    .all(playlistId) as PlaylistTrack[]
}

// Dossier de destination : les titres likés vont directement sous la racine
// (Musique/Despote Hi-Fi/Titres likés/), pas sous Playlists/ — Spotify
// lui-même les traite comme une collection à part, pas une playlist parmi
// d'autres.
function getPlaylistFolder(playlistId: number, playlistName: string): string {
  return playlistId === LIKED_SONGS_ID
    ? path.join(getMusicRoot(), 'Titres likés')
    : path.join(getMusicRoot(), 'Playlists', sanitizeFilename(playlistName))
}

export interface PlaylistDownloadProgress {
  title: string
  artist: string
  status: 'downloading' | 'copied' | 'failed'
  error?: string
  remaining: number
}

export type PlaylistStopReason = 'done' | 'stopped' | 'circuit-breaker'
export interface PlaylistFailure {
  title: string
  artist: string
  error: string
}

// Un seul par playlist à la fois (même logique que isProcessing dans
// downloadManager.ts, mais indépendant : une playlist en cours ne doit pas
// empêcher qu'on en démarre une autre, ni empêcher la queue principale).
const activeDownloads = new Set<number>()
const stopRequests = new Set<number>()
const lastFailures = new Map<number, PlaylistFailure[]>()

export function isPlaylistDownloading(playlistId: number): boolean {
  return activeDownloads.has(playlistId)
}

// Arrêt "après le titre en cours", comme la queue principale : les titres
// déjà téléchargés/copiés restent acquis, relancer le téléchargement reprend
// exactement là où ça s'était arrêté (rien n'est retéléchargé inutilement).
export function requestPlaylistStop(playlistId: number): void {
  stopRequests.add(playlistId)
}

export function getPlaylistFailures(playlistId: number): PlaylistFailure[] {
  return lastFailures.get(playlistId) ?? []
}

// Télécharge (si pas déjà fait — jamais de retéléchargement d'un titre déjà
// en bibliothèque, juste une copie) puis copie chaque titre de la playlist
// (ou des titres likés, cf. LIKED_SONGS_ID) dans un dossier dédié, numéroté
// selon l'ordre de la playlist. Les fichiers restent aussi dans Artiste/
// Album (bibliothèque principale) : c'est une copie, pas un déplacement.
export async function downloadPlaylist(
  playlistId: number,
  onProgress: (progress: PlaylistDownloadProgress) => void,
): Promise<{ copied: number; failed: number; stopReason: PlaylistStopReason }> {
  if (activeDownloads.has(playlistId)) {
    throw new Error('Ce téléchargement est déjà en cours.')
  }

  const db = getDb()
  let playlistName = 'Titres likés'
  if (playlistId !== LIKED_SONGS_ID) {
    const playlist = db.prepare('SELECT name FROM playlists WHERE id = ?').get(playlistId) as
      | { name: string }
      | undefined
    if (!playlist) {
      throw new Error('Playlist introuvable.')
    }
    playlistName = playlist.name
  }

  activeDownloads.add(playlistId)
  stopRequests.delete(playlistId)
  lastFailures.set(playlistId, [])

  try {
    const tracks = getPlaylistTracks(playlistId)
    const playlistDir = getPlaylistFolder(playlistId, playlistName)
    await fs.mkdir(playlistDir, { recursive: true })

    let copied = 0
    let failed = 0
    let cursor = 0
    let consecutiveFailures = 0
    let circuitBroken = false

    // Même résilience que la queue principale (downloadManager.ts) : chaque
    // titre a droit à MAX_ATTEMPTS essais, et un coupe-circuit partagé entre
    // workers arrête les nouvelles prises en cas de problème systémique
    // (réseau coupé, spotDL cassé) plutôt que d'essayer aveuglément tous les
    // titres restants un par un.
    async function attemptTrack(track: PlaylistTrack): Promise<{ ok: boolean; error?: string }> {
      for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
        try {
          if (!track.filePath) {
            await downloadTrackToLibrary(track)
            const updated = db
              .prepare('SELECT file_path AS filePath, lyrics_path AS lyricsPath FROM tracks WHERE id = ?')
              .get(track.trackId) as { filePath: string | null; lyricsPath: string | null }
            track.filePath = updated.filePath
            track.lyricsPath = updated.lyricsPath
          }

          if (!track.filePath) {
            throw new Error('Téléchargement indisponible pour ce titre.')
          }

          const ext = path.extname(track.filePath)
          const destBase = `${String(track.position + 1).padStart(3, '0')} - ${sanitizeFilename(track.artistName)} - ${sanitizeFilename(track.title)}`
          await fs.copyFile(track.filePath, path.join(playlistDir, `${destBase}${ext}`))

          if (track.lyricsPath) {
            await fs.copyFile(track.lyricsPath, path.join(playlistDir, `${destBase}.lrc`))
          }

          return { ok: true }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          if (attempt === MAX_ATTEMPTS - 1) return { ok: false, error: message }
        }
      }
      return { ok: false, error: 'Échec inconnu.' }
    }

    async function worker(): Promise<void> {
      for (;;) {
        if (circuitBroken || stopRequests.has(playlistId)) return

        const track = tracks[cursor++]
        if (!track) return
        const remaining = tracks.length - cursor

        onProgress({ title: track.title, artist: track.artistName, status: 'downloading', remaining })

        const result = await attemptTrack(track)

        if (result.ok) {
          copied++
          consecutiveFailures = 0
          onProgress({ title: track.title, artist: track.artistName, status: 'copied', remaining })
        } else {
          failed++
          consecutiveFailures++
          lastFailures.get(playlistId)?.push({
            title: track.title,
            artist: track.artistName,
            error: result.error ?? 'Échec inconnu.',
          })
          onProgress({
            title: track.title,
            artist: track.artistName,
            status: 'failed',
            error: result.error,
            remaining,
          })
          if (consecutiveFailures >= CONSECUTIVE_FAILURE_LIMIT) {
            circuitBroken = true
          }
        }
      }
    }

    await Promise.all(Array.from({ length: CONCURRENT_DOWNLOADS }, () => worker()))

    const stopReason: PlaylistStopReason = circuitBroken
      ? 'circuit-breaker'
      : stopRequests.has(playlistId)
        ? 'stopped'
        : 'done'
    return { copied, failed, stopReason }
  } finally {
    activeDownloads.delete(playlistId)
    stopRequests.delete(playlistId)
  }
}
