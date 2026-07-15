import fs from 'node:fs/promises'
import { parseFile } from 'music-metadata'
import { getDb } from '../db/connection'
import { LIKED_SONGS_ID } from '../download/playlistDownload'

export interface LibraryTrack {
  id: number
  title: string
  artist: string
  album: string | null
  duration: number | null
  addedAt: string
  downloaded: boolean
  filePath: string | null
}

export type TrackSortBy = 'added_at' | 'title' | 'artist' | 'album'
export type SortDir = 'asc' | 'desc'

// Whitelist plutôt qu'interpolation directe du tri demandé par le renderer :
// SQLite n'accepte pas de paramètre lié pour un nom de colonne, donc on valide
// contre des valeurs connues avant de construire la requête.
const SORT_COLUMNS: Record<TrackSortBy, string> = {
  added_at: 't.added_at',
  title: 't.title',
  artist: 'a.name',
  album: 'al.title',
}

export interface GetTracksOptions {
  search?: string
  sortBy?: TrackSortBy
  sortDir?: SortDir
}

// Défaut = date d'ajout (la plus récente en premier), comme spécifié pour la
// bibliothèque "Tous les titres".
export function getTracks(options: GetTracksOptions = {}): LibraryTrack[] {
  const db = getDb()
  const column = SORT_COLUMNS[options.sortBy ?? 'added_at']
  const direction = options.sortDir === 'asc' ? 'ASC' : 'DESC'
  const search = (options.search ?? '').trim()

  const rows = db
    .prepare(
      `SELECT
         t.id AS id, t.title AS title, a.name AS artist, al.title AS album,
         t.duration_seconds AS duration, t.added_at AS addedAt, t.file_path AS filePath
       FROM tracks t
       JOIN artists a ON a.id = t.artist_id
       LEFT JOIN albums al ON al.id = t.album_id
       WHERE (@search = '' OR t.title LIKE @pattern OR a.name LIKE @pattern OR al.title LIKE @pattern)
       ORDER BY ${column} ${direction}, t.id ASC`,
    )
    .all({ search, pattern: `%${search}%` }) as {
    id: number
    title: string
    artist: string
    album: string | null
    duration: number | null
    addedAt: string
    filePath: string | null
  }[]

  return rows.map((r) => ({ ...r, downloaded: r.filePath !== null }))
}

// Pour l'affichage (navigation sidebar → contenu d'une playlist), distinct de
// playlistDownload.ts qui ne s'occupe que du téléchargement vers un dossier.
// LIKED_SONGS_ID (0) est géré à part car les titres likés n'ont pas de ligne
// dans `playlists` (cf. étape 8, liked_tracks).
export function getPlaylistTrackList(playlistId: number): LibraryTrack[] {
  const db = getDb()

  const rows =
    playlistId === LIKED_SONGS_ID
      ? (db
          .prepare(
            `SELECT
               t.id AS id, t.title AS title, a.name AS artist, al.title AS album,
               t.duration_seconds AS duration, lt.added_at AS addedAt, t.file_path AS filePath
             FROM liked_tracks lt
             JOIN tracks t ON t.id = lt.track_id
             JOIN artists a ON a.id = t.artist_id
             LEFT JOIN albums al ON al.id = t.album_id
             ORDER BY lt.added_at DESC`,
          )
          .all() as {
          id: number
          title: string
          artist: string
          album: string | null
          duration: number | null
          addedAt: string
          filePath: string | null
        }[])
      : (db
          .prepare(
            `SELECT
               t.id AS id, t.title AS title, a.name AS artist, al.title AS album,
               t.duration_seconds AS duration, t.added_at AS addedAt, t.file_path AS filePath
             FROM playlist_tracks pt
             JOIN tracks t ON t.id = pt.track_id
             JOIN artists a ON a.id = t.artist_id
             LEFT JOIN albums al ON al.id = t.album_id
             WHERE pt.playlist_id = ?
             ORDER BY pt.position`,
          )
          .all(playlistId) as {
          id: number
          title: string
          artist: string
          album: string | null
          duration: number | null
          addedAt: string
          filePath: string | null
        }[])

  return rows.map((r) => ({ ...r, downloaded: r.filePath !== null }))
}

// Le renderer ne lit jamais le fichier .lrc lui-même (pas d'accès fs côté
// renderer, sandbox oblige) : le main process lit le texte et le renvoie tel
// quel, le parsing du format LRC ([mm:ss.xx]texte) se fait côté UI.
export async function getLyrics(trackId: number): Promise<string | null> {
  const db = getDb()
  const row = db.prepare('SELECT lyrics_path AS lyricsPath FROM tracks WHERE id = ?').get(trackId) as
    | { lyricsPath: string | null }
    | undefined
  if (!row?.lyricsPath) return null

  try {
    return await fs.readFile(row.lyricsPath, 'utf-8')
  } catch {
    return null
  }
}

// spotDL embarque la jaquette directement dans les tags du fichier audio (pas
// de fichier cover.jpg séparé) : on l'extrait à la demande plutôt qu'à
// l'import, pour ne payer ce coût que pour le titre réellement affiché dans
// le lecteur.
export async function getTrackCover(trackId: number): Promise<string | null> {
  const db = getDb()
  const row = db.prepare('SELECT file_path AS filePath FROM tracks WHERE id = ?').get(trackId) as
    | { filePath: string | null }
    | undefined
  if (!row?.filePath) return null

  try {
    const metadata = await parseFile(row.filePath, { skipCovers: false })
    const picture = metadata.common.picture?.[0]
    if (!picture) return null
    return `data:${picture.format};base64,${Buffer.from(picture.data).toString('base64')}`
  } catch {
    return null
  }
}
