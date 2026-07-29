import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3-multiple-ciphers'
import { getDb } from '../../../electron/db/connection'
import { sanitizeFilename } from './sanitize'
import {
  downloadTrackToLibrary,
  CONCURRENT_DOWNLOADS,
  MAX_ATTEMPTS,
  type TrackToDownload,
} from './downloadManager'
import { getMusicRoot } from '../../../electron/download/musicRoot'
import { ExternalRateLimitedError } from '../api'
import { LIKED_SONGS_ID, getPlaylistCoverVersion } from '../../../electron/library/playlists'
import { isSwitchingProfile } from '../../../electron/profiles/activeProfile'
import { classifyDownloadError, DownloadFailureError } from './downloadErrors'
import { logError } from '../../../electron/lib/errorLog'

// Réexporté : les autres modules (main.ts, library/tracks.ts) continuent de
// l'importer depuis ce fichier, comme avant — seule sa définition a bougé
// (cf. le commentaire de LIKED_SONGS_ID dans library/playlists.ts, pour
// éviter un import circulaire entre les deux fichiers).
export { LIKED_SONGS_ID }

export interface PlaylistInfo {
  id: number
  name: string
  trackCount: number
  downloadedCount: number
  coverVersion: number | null
}

export async function listPlaylists(): Promise<PlaylistInfo[]> {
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

  const rows = db
    .prepare(
      `SELECT
         p.id AS id, p.name AS name, p.cover_path AS coverPath,
         count(pt.track_id) AS trackCount,
         count(CASE WHEN t.file_path IS NOT NULL THEN 1 END) AS downloadedCount
       FROM playlists p
       LEFT JOIN playlist_tracks pt ON pt.playlist_id = p.id
       LEFT JOIN tracks t ON t.id = pt.track_id
       GROUP BY p.id
       ORDER BY p.name`,
    )
    .all() as { id: number; name: string; coverPath: string | null; trackCount: number; downloadedCount: number }[]

  // stat() par playlist pour la "version" de pochette (cf. son commentaire
  // dans library/playlists.ts) : nombre de playlists toujours modeste pour un
  // usage personnel, pas besoin de paralléliser autrement qu'avec
  // Promise.all ici.
  const playlists = await Promise.all(
    rows.map(async ({ coverPath, ...rest }) => ({
      ...rest,
      coverVersion: await getPlaylistCoverVersion(coverPath),
    })),
  )

  return [{ id: LIKED_SONGS_ID, name: 'Titres likés', coverVersion: null, ...liked }, ...playlists]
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

// Lien physique (même fichier sur le disque, deux chemins) plutôt qu'une
// copie : un titre présent dans 5 playlists ne coûte l'espace disque qu'une
// seule fois au lieu de 6 (bibliothèque + 5 copies). Musique/Despote Hi-Fi/
// et ses sous-dossiers sont toujours sur le même volume NTFS, donc ça marche
// en pratique ; le repli en copie couvre le cas où ce ne serait pas vrai
// (EXDEV = source et destination sur des volumes différents).
// Passe par un fichier temporaire + renommage atomique plutôt qu'un rm(dest)
// suivi d'un link/copy direct : fs.rename remplace la destination en une
// seule opération, donc un échec de link/copy (verrou antivirus, disque
// plein...) ne laisse jamais dest supprimé sans remplacement — un titre déjà
// présent dans le dossier playlist (essai précédent réussi) survit à un
// retry raté du lien/copie, au lieu de disparaître silencieusement.
async function linkOrCopy(src: string, dest: string): Promise<void> {
  const tmp = `${dest}.tmp-${randomUUID()}`
  try {
    await fs.link(src, tmp)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err
    await fs.copyFile(src, tmp)
  }
  await fs.rename(tmp, dest)
}

export interface PlaylistDownloadProgress {
  title: string
  artist: string
  status: 'downloading' | 'copied' | 'failed'
  error?: string
  remaining: number
}

// 'error' : même raisonnement que StopReason dans downloadManager.ts — un
// échec inattendu hors du traitement d'un titre précis ne doit jamais faire
// rejeter downloadPlaylist() (sinon 'playlist:finished' n'est jamais émis
// côté main.ts et l'UI reste bloquée en silence, sans message).
export type PlaylistStopReason = 'done' | 'stopped' | 'rate-limited' | 'error'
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

export function isAnyPlaylistDownloading(): boolean {
  return activeDownloads.size > 0
}

// Utilisées lors d'un changement de profil (cf. profiles:switchProfile dans
// main.ts) : demande l'arrêt de TOUS les téléchargements de playlist en
// cours (pas un id précis, contrairement à requestPlaylistStop), pour que le
// process puisse ensuite basculer la connexion DB vers le nouveau profil
// sans qu'un worker resté en vol n'écrive dans la mauvaise base.
export function requestAllPlaylistStops(): void {
  for (const id of activeDownloads) requestPlaylistStop(id)
}

// À appeler seulement une fois isAnyPlaylistDownloading() redevenu false
// (cf. l'attente dans profiles:switchProfile) : stopRequests devrait déjà
// être vide à ce stade (chaque worker le nettoie en terminant), mais on
// s'assure de repartir sur un état neuf pour le profil suivant plutôt que de
// suivre uniquement les invariants internes.
export function resetPlaylistDownloadState(): void {
  stopRequests.clear()
  lastFailures.clear()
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
): Promise<{
  copied: number
  failed: number
  newlyDownloaded: number
  stopReason: PlaylistStopReason
  retryAfterSeconds?: number
  message?: string
}> {
  // Tout le corps est enveloppé (jusqu'au bout de la fonction) : downloadPlaylist()
  // ne doit jamais rejeter sa promesse, sinon le 'then' fire-and-forget de
  // main.ts (download:playlist) ne s'exécute jamais, 'playlist:finished'
  // n'est jamais émis, et l'UI reste bloquée en silence sans le moindre
  // message (cf. commentaire de PlaylistStopReason 'error').
  try {
    if (activeDownloads.has(playlistId)) {
      throw new Error('Ce téléchargement est déjà en cours.')
    }
    // Même garde-fou que processQueue() (downloadManager.ts) et pour la même
    // raison (audit du 17/07/2026) : refuse de démarrer un nouveau
    // téléchargement de playlist tant qu'un changement de profil est en
    // cours, pour ne jamais écrire sur la connexion DB en train de se fermer.
    if (isSwitchingProfile()) {
      throw new Error('Changement de profil en cours — réessaie dans un instant.')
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

    return await runPlaylistDownload(playlistId, playlistName, db, onProgress)
  } catch (err) {
    return {
      copied: 0,
      failed: 0,
      newlyDownloaded: 0,
      stopReason: 'error',
      message: err instanceof Error ? err.message : String(err),
    }
  }
}

async function runPlaylistDownload(
  playlistId: number,
  playlistName: string,
  db: Database.Database,
  onProgress: (progress: PlaylistDownloadProgress) => void,
): Promise<{
  copied: number
  failed: number
  newlyDownloaded: number
  stopReason: PlaylistStopReason
  retryAfterSeconds?: number
  message?: string
}> {
  try {
    const tracks = getPlaylistTracks(playlistId)
    const playlistDir = getPlaylistFolder(playlistId, playlistName)
    await fs.mkdir(playlistDir, { recursive: true })

    let copied = 0
    let failed = 0
    let newlyDownloaded = 0
    let cursor = 0
    // Propriété d'objet plutôt que `let` capturé : TS ne "sur-rétrécit" pas
    // le type d'une propriété d'objet à travers les frontières de closures
    // (cf. le même commentaire dans downloadManager.ts).
    const state: { rateLimitedBy: ExternalRateLimitedError | null } = { rateLimitedBy: null }

    // Même résilience que la queue principale (downloadManager.ts) : chaque
    // titre a droit à MAX_ATTEMPTS essais. Pas de coupe-circuit sur les
    // échecs "normaux" (contenu introuvable...) — un titre en échec ne doit
    // jamais arrêter les autres, l'utilisateur voit les échecs dans le
    // panneau dédié (getPlaylistFailures) et gère ça après coup. Un
    // ExternalRateLimitedError est différent : systémique, donc pas retenté
    // ici (cf. son commentaire dans spotify/api.ts) — il remonte tel quel.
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
          await linkOrCopy(track.filePath, path.join(playlistDir, `${destBase}${ext}`))

          if (track.lyricsPath) {
            await linkOrCopy(track.lyricsPath, path.join(playlistDir, `${destBase}.lrc`))
          }

          return { ok: true }
        } catch (err) {
          if (err instanceof ExternalRateLimitedError) throw err
          // Même consommation directe de DownloadFailureError que
          // downloadManager.ts : code et message déjà classifiés à la source.
          const raw =
            err instanceof DownloadFailureError
              ? err.technicalDetails || err.userMessage
              : err instanceof Error
                ? err.message
                : String(err)
          if (attempt === MAX_ATTEMPTS - 1) {
            const classified =
              err instanceof DownloadFailureError
                ? { code: err.code, message: err.userMessage }
                : classifyDownloadError(raw)
            logError(
              'handled',
              new Error(`[download:${classified.code}] ${track.artistName} — ${track.title} :: ${raw}`),
            )
            return { ok: false, error: classified.message }
          }
        }
      }
      return { ok: false, error: 'Échec inconnu.' }
    }

    async function worker(): Promise<void> {
      for (;;) {
        if (stopRequests.has(playlistId) || state.rateLimitedBy) return

        const track = tracks[cursor++]
        if (!track) return
        const remaining = tracks.length - cursor
        // Déjà en bibliothèque avant cet essai : attemptTrack ne va faire
        // qu'un relink (dossier playlist tenu à jour), pas un vrai
        // téléchargement — pas la peine de le montrer à l'utilisateur comme
        // s'il se passait quelque chose de neuf (cf. retour d'usage réel :
        // sur une playlist déjà complète, ça faisait défiler un ✓ par titre
        // en une fraction de seconde, illisible).
        const alreadyHad = track.filePath !== null

        if (!alreadyHad) {
          onProgress({ title: track.title, artist: track.artistName, status: 'downloading', remaining })
        }

        let result: { ok: boolean; error?: string }
        try {
          result = await attemptTrack(track)
        } catch (err) {
          if (err instanceof ExternalRateLimitedError) {
            state.rateLimitedBy = err
            return
          }
          throw err
        }

        if (result.ok) {
          copied++
          if (alreadyHad) {
            // Relink silencieux : compté, mais pas flashé (cf. commentaire ci-dessus).
          } else {
            newlyDownloaded++
            onProgress({ title: track.title, artist: track.artistName, status: 'copied', remaining })
          }
        } else {
          failed++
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
        }
      }
    }

    await Promise.all(Array.from({ length: CONCURRENT_DOWNLOADS }, () => worker()))

    const stopReason: PlaylistStopReason = state.rateLimitedBy
      ? 'rate-limited'
      : stopRequests.has(playlistId)
        ? 'stopped'
        : 'done'
    return { copied, failed, newlyDownloaded, stopReason, retryAfterSeconds: state.rateLimitedBy?.retryAfterSeconds }
  } finally {
    activeDownloads.delete(playlistId)
    stopRequests.delete(playlistId)
  }
}
