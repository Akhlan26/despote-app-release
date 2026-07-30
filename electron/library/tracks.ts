import fs from 'node:fs/promises'
import path from 'node:path'
import { shell } from 'electron'
import { parseFile } from 'music-metadata'
import { getDb } from '../db/connection'
import { LIKED_SONGS_ID } from './playlists'
import { getProfileDataDir } from '../profiles/profileStore'
import { getActiveProfile } from '../profiles/activeProfile'
import { COVER_EXT_CONTENT_TYPE } from '../lib/imageContentType'
import { isWithinRoot } from '../lib/pathGuard'
import { getMusicRoot } from '../download/musicRoot'

export interface LibraryTrack {
  id: number
  title: string
  artist: string
  album: string | null
  duration: number | null
  addedAt: string
  downloaded: boolean
  filePath: string | null
  // Module 04 (Pages Artiste/Album) : ids locaux pour naviguer depuis une
  // ligne déjà affichée (TrackTable) sans requête supplémentaire — artistId
  // toujours présent (artist_id NOT NULL), albumId absent seulement pour un
  // titre sans album associé (album_id nullable, cf. schema.ts).
  artistId: number
  albumId: number | null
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
  limit?: number
  offset?: number
}

// Défaut = date d'ajout (la plus récente en premier), comme spécifié pour la
// bibliothèque "Tous les titres".
export function getTracks(options: GetTracksOptions = {}): LibraryTrack[] {
  const db = getDb()
  // sortBy vient d'un canal IPC directement appelable : vérifié à l'exécution
  // contre SORT_COLUMNS (pas seulement le typage TS) pour ne jamais produire
  // un "ORDER BY undefined".
  const sortBy = options.sortBy && options.sortBy in SORT_COLUMNS ? options.sortBy : 'added_at'
  const column = SORT_COLUMNS[sortBy]
  const direction = options.sortDir === 'asc' ? 'ASC' : 'DESC'
  const search = (options.search ?? '').trim()
  // limit/offset optionnels : absents par défaut pour ne rien changer au
  // comportement existant (retour intégral, cf. audit P1 §7 — pagination
  // ajoutée seulement quand demandée explicitement par l'appelant).
  const hasLimit = typeof options.limit === 'number'
  const pageParams = hasLimit ? { limit: options.limit, offset: options.offset ?? 0 } : {}

  const rows = db
    .prepare(
      `SELECT
         t.id AS id, t.title AS title, a.name AS artist, al.title AS album,
         t.duration_seconds AS duration, t.added_at AS addedAt, t.file_path AS filePath,
         t.artist_id AS artistId, t.album_id AS albumId
       FROM tracks t
       JOIN artists a ON a.id = t.artist_id
       LEFT JOIN albums al ON al.id = t.album_id
       WHERE (@search = '' OR t.title LIKE @pattern OR a.name LIKE @pattern OR al.title LIKE @pattern)
       ORDER BY ${column} ${direction}, t.id ASC
       ${hasLimit ? 'LIMIT @limit OFFSET @offset' : ''}`,
    )
    .all({ search, pattern: `%${search}%`, ...pageParams }) as {
    id: number
    title: string
    artist: string
    album: string | null
    duration: number | null
    addedAt: string
    filePath: string | null
    artistId: number
    albumId: number | null
  }[]

  return rows.map((r) => ({ ...r, downloaded: r.filePath !== null }))
}

// Résout des external_id (tracklist d'un album via l'API) vers les titres
// LOCAUX correspondants (module 04, page Album/Artiste — lecture directe
// d'un album). external_id renvoyé en plus des champs LibraryTrack : c'est la
// seule clé commune entre la tracklist externe (SpotifyAlbumTrackSimplified,
// ordonnée par track_number) et ces lignes, indispensable pour reconstituer
// l'ordre de lecture côté appelant.
export function getTracksByExternalIds(externalIds: string[]): (LibraryTrack & { externalId: string })[] {
  if (externalIds.length === 0) return []
  const db = getDb()
  const placeholders = externalIds.map(() => '?').join(',')
  const rows = db
    .prepare(
      `SELECT
         t.id AS id, t.title AS title, a.name AS artist, al.title AS album,
         t.duration_seconds AS duration, t.added_at AS addedAt, t.file_path AS filePath,
         t.artist_id AS artistId, t.album_id AS albumId, t.spotify_id AS externalId
       FROM tracks t
       JOIN artists a ON a.id = t.artist_id
       LEFT JOIN albums al ON al.id = t.album_id
       WHERE t.spotify_id IN (${placeholders})`,
    )
    .all(...externalIds) as {
    id: number
    title: string
    artist: string
    album: string | null
    duration: number | null
    addedAt: string
    filePath: string | null
    artistId: number
    albumId: number | null
    externalId: string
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
               t.duration_seconds AS duration, lt.added_at AS addedAt, t.file_path AS filePath,
               t.artist_id AS artistId, t.album_id AS albumId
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
          artistId: number
          albumId: number | null
        }[])
      : (db
          .prepare(
            `SELECT
               t.id AS id, t.title AS title, a.name AS artist, al.title AS album,
               t.duration_seconds AS duration, t.added_at AS addedAt, t.file_path AS filePath,
               t.artist_id AS artistId, t.album_id AS albumId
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
          artistId: number
          albumId: number | null
        }[])

  return rows.map((r) => ({ ...r, downloaded: r.filePath !== null }))
}

// Le renderer ne lit jamais le fichier .lrc lui-même (pas d'accès fs côté
// renderer, sandbox oblige) : le main process lit le texte et le renvoie tel
// quel, le parsing du format LRC ([mm:ss.xx]texte) se fait côté UI.
//
// isWithinRoot(...) revalide que lyrics_path pointe bien dans musicRoot avant
// de lire quoi que ce soit — cette fonction est un IPC directement appelable
// par le renderer (window.despote.getLyrics), donc directement un lecteur de
// fichier arbitraire si jamais lyrics_path pouvait un jour être influencé
// autrement qu'en interne (trouvé lors de l'audit du 17/07/2026 ; non
// exploitable aujourd'hui, aucun chemin connu ne permet ça, mais l'invariant
// mérite d'être vérifié explicitement plutôt que supposé silencieusement —
// même raisonnement que la validation déjà en place pour despote-media).
export async function getLyrics(trackId: number): Promise<string | null> {
  const db = getDb()
  const row = db.prepare('SELECT lyrics_path AS lyricsPath FROM tracks WHERE id = ?').get(trackId) as
    | { lyricsPath: string | null }
    | undefined
  if (!row?.lyricsPath) return null
  if (!(await isWithinRoot(row.lyricsPath, getMusicRoot()))) return null

  try {
    return await fs.readFile(row.lyricsPath, 'utf-8')
  } catch {
    return null
  }
}

// spotDL embarque la jaquette directement dans les tags du fichier audio (pas
// de fichier cover.jpg séparé) : on l'extrait à la demande plutôt qu'à
// l'import, pour ne payer ce coût que pour le titre réellement affiché dans
// le lecteur. Même revalidation isWithinRoot que getLyrics ci-dessus et pour
// la même raison.
export async function getTrackCover(trackId: number): Promise<string | null> {
  const db = getDb()
  const row = db.prepare('SELECT file_path AS filePath FROM tracks WHERE id = ?').get(trackId) as
    | { filePath: string | null }
    | undefined
  if (!row?.filePath) return null
  if (!(await isWithinRoot(row.filePath, getMusicRoot()))) return null

  try {
    const metadata = await parseFile(row.filePath, { skipCovers: false })
    const picture = metadata.common.picture?.[0]
    if (!picture) return null
    return `data:${picture.format};base64,${Buffer.from(picture.data).toString('base64')}`
  } catch {
    return null
  }
}

// Cache disque des pochettes pour l'affichage EN LISTE (une vignette par
// ligne, potentiellement des milliers). getTrackCover ci-dessus parse le
// fichier audio ENTIER et renvoie un data-URL base64 : acceptable pour le seul
// titre en cours, ruineux répété par ligne (parsing massif + base64 gardé en
// mémoire JS). Ici on extrait UNE fois vers un petit fichier image dans le
// cache de l'app, puis le protocole despote-media le sert directement au
// <img loading="lazy"> — le navigateur ne réclame que les vignettes visibles
// et gère lui-même leur mémoire.
// Réexportée : réutilisée telle quelle par library/playlists.ts (pochettes
// de playlist) et profiles/profileStore.ts (photos de profil) — définie dans
// lib/imageContentType.ts (module sans dépendance) plutôt qu'ici pour éviter
// un import circulaire avec profileStore.ts, qui est lui-même importé par ce
// fichier (cf. getProfileDataDir ci-dessus).
export { COVER_EXT_CONTENT_TYPE }

// Supprime définitivement un titre de la bibliothèque, quel que soit
// l'endroit d'où l'action est déclenchée ("Tous les titres", une playlist,
// les titres likés) : contrairement à removeTrackFromPlaylist (playlists.ts),
// qui ne retire qu'un lien playlist_tracks, ici le titre disparaît partout.
// playlist_tracks et liked_tracks suivent via ON DELETE CASCADE (schéma
// étape 1) : pas besoin de les nettoyer à la main.
// Ligne SQL supprimée D'ABORD (même ordre que deletePlaylist) : si un rm
// échoue ensuite (verrou fichier, antivirus...), le titre reste malgré tout
// supprimé de la bibliothèque plutôt que de laisser une erreur fs bloquer
// toute l'opération — au pire un fichier orphelin reste sur le disque.
export async function deleteTrack(trackId: number): Promise<void> {
  const db = getDb()
  const row = db
    .prepare('SELECT file_path AS filePath, lyrics_path AS lyricsPath, spotify_id AS spotifyId FROM tracks WHERE id = ?')
    .get(trackId) as { filePath: string | null; lyricsPath: string | null; spotifyId: string | null } | undefined
  if (!row) return

  // Pas de FK entre plugin_spotify_download_queue et tracks (spotify_track_id est un TEXT
  // libre, cf. schema.ts) : un job encore en attente pour ce titre ne serait
  // jamais nettoyé tout seul sans cette suppression explicite.
  if (row.spotifyId) {
    db.prepare('DELETE FROM plugin_spotify_download_queue WHERE spotify_track_id = ?').run(row.spotifyId)
  }

  db.prepare('DELETE FROM tracks WHERE id = ?').run(trackId)

  // isWithinRoot(...) avant le rm : même raisonnement que getLyrics/
  // getTrackCover ci-dessus, mais pour une suppression plutôt qu'une
  // lecture (trouvé lors du même audit du 17/07/2026) — non exploitable
  // aujourd'hui, mais évite qu'un futur bug faisant pointer file_path hors
  // musicRoot ne transforme ce nettoyage en suppression de fichier arbitraire.
  if (row.filePath && (await isWithinRoot(row.filePath, getMusicRoot()))) await fs.rm(row.filePath, { force: true })
  if (row.lyricsPath && (await isWithinRoot(row.lyricsPath, getMusicRoot())))
    await fs.rm(row.lyricsPath, { force: true })

  for (const ext of Object.keys(COVER_EXT_CONTENT_TYPE)) {
    await fs.rm(path.join(coverCacheDir(), `${trackId}${ext}`), { force: true })
  }
}

// Fusionne deux titres jugés doublons (module 01). `keepId` survit, `dropId`
// est absorbé puis supprimé. TOUT le remaniement en base tient dans UNE
// transaction (db.transaction) : un crash au milieu laisse soit la fusion
// complète, soit rien — jamais un playlist_tracks à moitié réassigné (test §5 #4).
//
// La corbeille du fichier (shell.trashItem, réversible) se fait APRÈS la
// transaction et jamais fs.unlink : même ordre et même garde isWithinRoot que
// deleteTrack ci-dessus — au pire un fichier orphelin reste sur le disque,
// jamais une erreur fs qui annulerait une fusion déjà validée en base.
//
// `fileAction` est un enum fermé ('trash' | 'keep'), pas un chemin : le
// renderer ne choisit jamais QUEL fichier est mis à la corbeille, seulement
// SI celui de dropId l'est (cf. doc §3 — aucune surface de suppression
// arbitraire ouverte par l'IPC).
export async function mergeTracks(keepId: number, dropId: number, fileAction: 'trash' | 'keep'): Promise<void> {
  if (keepId === dropId) throw new Error('Un titre ne peut pas être fusionné avec lui-même.')
  const db = getDb()

  // Lu AVANT la transaction : après le DELETE, la ligne (et donc file_path)
  // n'existe plus pour décider quoi mettre à la corbeille.
  const drop = db
    .prepare('SELECT file_path AS filePath, spotify_id AS spotifyId FROM tracks WHERE id = ?')
    .get(dropId) as { filePath: string | null; spotifyId: string | null } | undefined
  if (!drop) return // déjà fusionné/supprimé — rien à faire (idempotent)
  if (!db.prepare('SELECT 1 FROM tracks WHERE id = ?').get(keepId)) {
    throw new Error('Le titre à conserver est introuvable.')
  }

  db.transaction(() => {
    // playlist_tracks : réassigner dropId → keepId. Conflit PK possible si les
    // deux sont dans la même playlist → on garde une seule ligne (celle de
    // keepId) à la position la plus basse, on supprime celle de dropId.
    const dropPlaylists = db
      .prepare('SELECT playlist_id AS pid, position AS pos FROM playlist_tracks WHERE track_id = ?')
      .all(dropId) as { pid: number; pos: number }[]
    for (const { pid, pos } of dropPlaylists) {
      const keepRow = db
        .prepare('SELECT position AS pos FROM playlist_tracks WHERE playlist_id = ? AND track_id = ?')
        .get(pid, keepId) as { pos: number } | undefined
      if (keepRow) {
        if (pos < keepRow.pos) {
          db.prepare('UPDATE playlist_tracks SET position = ? WHERE playlist_id = ? AND track_id = ?').run(
            pos,
            pid,
            keepId,
          )
        }
        db.prepare('DELETE FROM playlist_tracks WHERE playlist_id = ? AND track_id = ?').run(pid, dropId)
      } else {
        db.prepare('UPDATE playlist_tracks SET track_id = ? WHERE playlist_id = ? AND track_id = ?').run(
          keepId,
          pid,
          dropId,
        )
      }
    }

    // liked_tracks : si dropId est liké et pas keepId, transférer le like (en
    // conservant la date d'ajout d'origine). Si keepId est déjà liké, la ligne
    // de dropId part avec le DELETE final (ON DELETE CASCADE).
    const dropLiked = db.prepare('SELECT 1 FROM liked_tracks WHERE track_id = ?').get(dropId)
    if (dropLiked && !db.prepare('SELECT 1 FROM liked_tracks WHERE track_id = ?').get(keepId)) {
      db.prepare('UPDATE liked_tracks SET track_id = ? WHERE track_id = ?').run(keepId, dropId)
    }

    // Enrichissement NULL-only : keepId récupère les métadonnées que dropId a
    // et que lui n'a pas — jamais l'inverse, l'utilisateur a choisi keepId.
    db.prepare(
      `UPDATE tracks SET
         lyrics_path = COALESCE(lyrics_path, (SELECT lyrics_path FROM tracks WHERE id = @drop)),
          spotify_metadata_json = COALESCE(spotify_metadata_json, (SELECT spotify_metadata_json FROM tracks WHERE id = @drop))
       WHERE id = @keep`,
    ).run({ keep: keepId, drop: dropId })

    // play_history : réassigner dropId → keepId (même règle que playlist_tracks/
    // liked_tracks ci-dessus, doc 15_GAMIFICATION.md §7). Pas de suppression : un
    // historique d'écoute légitime ne doit jamais disparaître à la fusion.
    db.prepare('UPDATE play_history SET track_id = ? WHERE track_id = ?').run(keepId, dropId)

    // Même nettoyage plugin_spotify_download_queue que deleteTrack (pas de FK sur
    // spotify_track_id) avant de retirer la ligne : un job de téléchargement
    // encore en attente pour le titre absorbé n'a plus lieu d'être.
    if (drop.spotifyId) {
      db.prepare('DELETE FROM plugin_spotify_download_queue WHERE spotify_track_id = ?').run(drop.spotifyId)
      // Pierre tombale : sans ça, relancer "Importer playlists + titres likés"
      // recréerait ce doublon (upsertTrack insère par spotify_id). L'import
      // saute désormais cet spotify_id (cf. isMergedAway, import.ts).
      db.prepare('INSERT OR IGNORE INTO merged_external_ids (external_id) VALUES (?)').run(drop.spotifyId)
    }
    db.prepare('DELETE FROM tracks WHERE id = ?').run(dropId)
  })()

  if (fileAction === 'trash' && drop.filePath && (await isWithinRoot(drop.filePath, getMusicRoot()))) {
    // trashItem plutôt que fs.rm : récupérable depuis la corbeille Windows
    // (test §5 #5), la seule opération vraiment destructrice (le DELETE) ayant
    // déjà été précédée d'une validation humaine dans l'UI.
    await shell.trashItem(drop.filePath)
  }
}

// Dans le dossier de DONNÉES du profil actif (pas userData/ directement,
// sauf pour le profil legacy où c'est la même chose) : les ids de titres
// repartent de 1 dans chaque base de profil, un cache partagé entre profils
// ferait se collisionner/écraser les vignettes de titres différents portant
// le même id (cf. le commentaire de getProfileDataDir).
function coverCacheDir(): string {
  return path.join(getProfileDataDir(getActiveProfile().id), 'cover-cache')
}

function extForFormat(format: string): string {
  if (format.includes('png')) return '.png'
  if (format.includes('webp')) return '.webp'
  if (format.includes('gif')) return '.gif'
  return '.jpg'
}

export async function getTrackCoverFile(
  trackId: number,
): Promise<{ path: string; contentType: string } | null> {
  const dir = coverCacheDir()

  // Cache hit : les pochettes ne changent pas une fois le titre téléchargé, on
  // se contente de la clé trackId (au pire une pochette obsolète après un
  // retéléchargement — cas rare, sans gravité pour un usage personnel).
  for (const [ext, contentType] of Object.entries(COVER_EXT_CONTENT_TYPE)) {
    const candidate = path.join(dir, `${trackId}${ext}`)
    try {
      await fs.access(candidate)
      return { path: candidate, contentType }
    } catch {
      // pas ce format en cache, on essaie le suivant
    }
  }

  const db = getDb()
  const row = db.prepare('SELECT file_path AS filePath FROM tracks WHERE id = ?').get(trackId) as
    | { filePath: string | null }
    | undefined
  if (!row?.filePath) return null

  try {
    const metadata = await parseFile(row.filePath, { skipCovers: false })
    const picture = metadata.common.picture?.[0]
    if (!picture) return null

    const ext = extForFormat(picture.format)
    await fs.mkdir(dir, { recursive: true })
    const outPath = path.join(dir, `${trackId}${ext}`)
    await fs.writeFile(outPath, Buffer.from(picture.data))
    return { path: outPath, contentType: COVER_EXT_CONTENT_TYPE[ext] }
  } catch {
    return null
  }
}
