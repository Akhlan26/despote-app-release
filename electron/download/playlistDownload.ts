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

export interface PlaylistInfo {
  id: number
  name: string
  trackCount: number
  downloadedCount: number
}

export function listPlaylists(): PlaylistInfo[] {
  const db = getDb()
  return db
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
}

interface PlaylistTrack extends TrackToDownload {
  filePath: string | null
  lyricsPath: string | null
  position: number
}

function getPlaylistTracks(playlistId: number): PlaylistTrack[] {
  const db = getDb()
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

export interface PlaylistDownloadProgress {
  title: string
  artist: string
  status: 'copied' | 'failed'
  error?: string
  remaining: number
}

export type PlaylistStopReason = 'done' | 'circuit-breaker'

// Un seul par playlist à la fois (même logique que isProcessing dans
// downloadManager.ts, mais indépendant : une playlist en cours ne doit pas
// empêcher qu'on en démarre une autre).
const activeDownloads = new Set<number>()

export function isPlaylistDownloading(playlistId: number): boolean {
  return activeDownloads.has(playlistId)
}

// Télécharge (si pas déjà fait — jamais de retéléchargement d'un titre déjà
// en bibliothèque, juste une copie) puis copie chaque titre de la playlist
// dans un dossier dédié Musique/Despote Hi-Fi/Playlists/<nom playlist>/,
// numéroté selon l'ordre de la playlist. Les fichiers restent aussi dans
// Artiste/Album (bibliothèque principale) : c'est une copie, pas un
// déplacement — le titre appartient logiquement aux deux endroits.
export async function downloadPlaylist(
  playlistId: number,
  onProgress: (progress: PlaylistDownloadProgress) => void,
): Promise<{ copied: number; failed: number; stopReason: PlaylistStopReason }> {
  if (activeDownloads.has(playlistId)) {
    throw new Error('Cette playlist est déjà en cours de téléchargement.')
  }

  const db = getDb()
  const playlist = db.prepare('SELECT name FROM playlists WHERE id = ?').get(playlistId) as
    | { name: string }
    | undefined
  if (!playlist) {
    throw new Error('Playlist introuvable.')
  }

  activeDownloads.add(playlistId)

  try {
    const tracks = getPlaylistTracks(playlistId)
    const playlistDir = path.join(getMusicRoot(), 'Playlists', sanitizeFilename(playlist.name))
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
        if (circuitBroken) return

        const track = tracks[cursor++]
        if (!track) return
        const remaining = tracks.length - cursor

        const result = await attemptTrack(track)

        if (result.ok) {
          copied++
          consecutiveFailures = 0
          onProgress({ title: track.title, artist: track.artistName, status: 'copied', remaining })
        } else {
          failed++
          consecutiveFailures++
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

    return { copied, failed, stopReason: circuitBroken ? 'circuit-breaker' : 'done' }
  } finally {
    activeDownloads.delete(playlistId)
  }
}
