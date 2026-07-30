import fs from 'node:fs/promises'
import path from 'node:path'
import { getDb } from '../db/connection'
import { COVER_EXT_CONTENT_TYPE } from './tracks'
import { getProfileDataDir } from '../profiles/profileStore'
import { getActiveProfile } from '../profiles/activeProfile'
import { isWithinRoot } from '../lib/pathGuard'

// Id spécial (aucune vraie playlist ne peut avoir cet id, AUTOINCREMENT part
// à 1) : les titres likés ne sont pas une vraie playlist en base (pas de
// ligne dans `playlists`), mais l'utilisateur veut pouvoir les traiter comme
// une playlist partout (téléchargement, mosaïque de pochettes...). Défini
// ici (pas dans download/playlistDownload.ts, qui le réexporte pour ne pas
// casser ses propres importeurs) : ce module a besoin de le lire, et
// playlistDownload.ts a besoin d'appeler getPlaylistCoverVersion ci-dessous —
// le définir ici évite un import circulaire entre les deux fichiers.
export const LIKED_SONGS_ID = 0

// Playlists créées localement dans l'app (external_id NULL) : même table que
// les playlists importées de source externe (étape 3), pas de distinction de schéma
// nécessaire. Une playlist importée peut aussi être renommée/supprimée ici —
// si l'utilisateur relance un import ensuite, le nom externe écrasera un
// renommage local (comportement du upsert d'import, pas un bug : une
// playlist importée reste "gérée" par la source externe tant qu'on la réimporte).
export function createPlaylist(name: string): number {
  const trimmed = name.trim()
  if (!trimmed) throw new Error('Le nom de la playlist ne peut pas être vide.')

  const db = getDb()
  const result = db.prepare('INSERT INTO playlists (name) VALUES (?)').run(trimmed)
  return Number(result.lastInsertRowid)
}

export function renamePlaylist(playlistId: number, name: string): void {
  const trimmed = name.trim()
  if (!trimmed) throw new Error('Le nom de la playlist ne peut pas être vide.')

  getDb().prepare('UPDATE playlists SET name = ? WHERE id = ?').run(trimmed, playlistId)
}

export async function deletePlaylist(playlistId: number): Promise<void> {
  const db = getDb()
  const row = db.prepare('SELECT cover_path AS coverPath FROM playlists WHERE id = ?').get(playlistId) as
    | { coverPath: string | null }
    | undefined

  // playlist_tracks a ON DELETE CASCADE (schéma étape 1) : pas besoin de
  // supprimer les lignes de liaison à la main.
  db.prepare('DELETE FROM playlists WHERE id = ?').run(playlistId)

  // Nettoyage de la pochette personnalisée APRÈS la suppression en base :
  // si le rm échouait (verrou fichier...), la playlist reste malgré tout
  // supprimée plutôt que de laisser une erreur fs bloquer toute l'opération.
  // isWithinRoot(...) : même raisonnement que deleteTrack (library/tracks.ts)
  // — trouvé lors de l'audit du 17/07/2026, non exploitable aujourd'hui mais
  // évite qu'un futur bug transforme ce nettoyage en suppression arbitraire.
  if (row?.coverPath && (await isWithinRoot(row.coverPath, playlistCoversDir()))) {
    await fs.rm(row.coverPath, { force: true })
  }
}

export function addTrackToPlaylist(playlistId: number, trackId: number): void {
  const db = getDb()
  const { maxPosition } = db
    .prepare('SELECT COALESCE(MAX(position), -1) AS maxPosition FROM playlist_tracks WHERE playlist_id = ?')
    .get(playlistId) as { maxPosition: number }

  db.prepare(
    `INSERT INTO playlist_tracks (playlist_id, track_id, position) VALUES (?, ?, ?)
     ON CONFLICT(playlist_id, track_id) DO NOTHING`,
  ).run(playlistId, trackId, maxPosition + 1)
}

export function removeTrackFromPlaylist(playlistId: number, trackId: number): void {
  getDb().prepare('DELETE FROM playlist_tracks WHERE playlist_id = ? AND track_id = ?').run(playlistId, trackId)
}

// Jusqu'à 4 titres pris au hasard PARMI CEUX TÉLÉCHARGÉS de la playlist
// (seuls ceux-là ont une pochette extractible des tags audio, cf.
// library/tracks.ts::getTrackCoverFile) — pour la mosaïque façon externe
// affichée sur chaque carte de PlaylistsGrid. Recalculé à chaque appel
// (ORDER BY RANDOM(), pas de cache/mémorisation) : le renderer ne le demande
// qu'à l'ouverture de la grille, donc une nouvelle sélection "à chaque
// nouvelle ouverture de la page" vient naturellement du moment où l'appel
// est déclenché plutôt que d'une logique dédiée ici.
export function getPlaylistCoverTrackIds(playlistId: number): number[] {
  const db = getDb()
  const rows = (
    playlistId === LIKED_SONGS_ID
      ? db
          .prepare(
            `SELECT t.id AS id FROM liked_tracks lt JOIN tracks t ON t.id = lt.track_id
             WHERE t.file_path IS NOT NULL ORDER BY RANDOM() LIMIT 4`,
          )
          .all()
      : db
          .prepare(
            `SELECT t.id AS id FROM playlist_tracks pt JOIN tracks t ON t.id = pt.track_id
             WHERE pt.playlist_id = ? AND t.file_path IS NOT NULL ORDER BY RANDOM() LIMIT 4`,
          )
          .all(playlistId)
  ) as { id: number }[]
  return rows.map((r) => r.id)
}

// Dans le dossier de données du profil actif (cf. le commentaire de
// coverCacheDir dans tracks.ts — même raisonnement, playlists.id repart
// aussi de 1 dans chaque base de profil).
function playlistCoversDir(): string {
  return path.join(getProfileDataDir(getActiveProfile().id), 'playlist-covers')
}

// Copie le fichier CHOISI PAR L'UTILISATEUR VIA LE SÉLECTEUR SYSTÈME (jamais
// un chemin fourni par le renderer — cf. main.ts, dialog.showOpenDialog
// tourne côté main process) dans un dossier géré par l'app, plutôt que de
// garder une référence vers son emplacement d'origine (qui pourrait être
// déplacé/supprimé par l'utilisateur sans que l'app ne le sache).
export async function setPlaylistCoverFromFile(playlistId: number, sourcePath: string): Promise<void> {
  const db = getDb()
  const dir = playlistCoversDir()
  await fs.mkdir(dir, { recursive: true })

  const ext = path.extname(sourcePath).toLowerCase()
  const destPath = path.join(dir, `${playlistId}${ext}`)

  // Nettoie une éventuelle pochette précédente d'extension différente (jpg
  // remplacé par png, etc.) : sans ça, l'ancien fichier resterait orphelin
  // sur le disque indéfiniment.
  const row = db.prepare('SELECT cover_path AS coverPath FROM playlists WHERE id = ?').get(playlistId) as
    | { coverPath: string | null }
    | undefined
  if (row?.coverPath && row.coverPath !== destPath && (await isWithinRoot(row.coverPath, dir))) {
    await fs.rm(row.coverPath, { force: true })
  }

  await fs.copyFile(sourcePath, destPath)
  db.prepare('UPDATE playlists SET cover_path = ? WHERE id = ?').run(destPath, playlistId)
}

export async function removePlaylistCover(playlistId: number): Promise<void> {
  const db = getDb()
  const row = db.prepare('SELECT cover_path AS coverPath FROM playlists WHERE id = ?').get(playlistId) as
    | { coverPath: string | null }
    | undefined
  if (row?.coverPath && (await isWithinRoot(row.coverPath, playlistCoversDir()))) {
    await fs.rm(row.coverPath, { force: true })
  }
  db.prepare('UPDATE playlists SET cover_path = NULL WHERE id = ?').run(playlistId)
}

// Sert la pochette personnalisée via le protocole despote-media (route
// "playlist-cover", cf. main.ts) — même principe que getTrackCoverFile
// (library/tracks.ts) pour les pochettes de titre.
export async function getPlaylistCoverFile(playlistId: number): Promise<{ path: string; contentType: string } | null> {
  const db = getDb()
  const row = db.prepare('SELECT cover_path AS coverPath FROM playlists WHERE id = ?').get(playlistId) as
    | { coverPath: string | null }
    | undefined
  if (!row?.coverPath) return null

  const contentType = COVER_EXT_CONTENT_TYPE[path.extname(row.coverPath).toLowerCase()] ?? 'application/octet-stream'
  return { path: row.coverPath, contentType }
}

// mtime du fichier de pochette : sert de "version" pour forcer le
// rafraîchissement de l'<img> côté renderer après un changement (l'URL
// despote-media://playlist-cover/<id> resterait sinon identique avant/après,
// et le navigateur servirait l'ancienne image depuis son cache). `null` si
// pas de pochette personnalisée, ou si le fichier référencé en base a été
// déplacé/supprimé manuellement (pas de crash, juste pas de pochette).
export async function getPlaylistCoverVersion(coverPath: string | null): Promise<number | null> {
  if (!coverPath) return null
  try {
    const stat = await fs.stat(coverPath)
    return Math.round(stat.mtimeMs)
  } catch {
    return null
  }
}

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

  const playlists = await Promise.all(
    rows.map(async ({ coverPath, ...rest }) => ({
      ...rest,
      coverVersion: await getPlaylistCoverVersion(coverPath),
    })),
  )

  return [{ id: LIKED_SONGS_ID, name: 'Titres likés', coverVersion: null, ...liked }, ...playlists]
}
