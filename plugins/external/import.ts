import type Database from 'better-sqlite3-multiple-ciphers'
import { getDb } from '../../electron/db/connection'
import {
  fetchAllPlaylists,
  fetchPlaylistItems,
  fetchLikedTracks,
  fetchLikedTracksIncremental,
  fetchLikedTracksTotal,
  ExternalRateLimitedError,
  type ExternalTrack,
  type ExternalPlaylist,
  type ImportedEntry,
} from './api'

export interface ImportSummary {
  playlistsImported: number
  playlistsSkipped: { name: string; reason: string }[]
  totalTracksInLibrary: number
}

function msToSeconds(ms: number): number {
  return Math.round(ms / 1000)
}

// Exportées pour reuse par sources/scanImport.ts (module 03) : même logique
// d'upsert artiste/album qu'un import Spotify, la provenance de la piste ne
// change rien à comment ranger son artiste/album.
//
// spotifyArtistId (module 04) : `artists.name` n'est plus UNIQUE depuis la
// migration v5 (deux artistes homonymes réels ne doivent plus fusionner,
// cf. 04_MODULE_PAGES_ARTISTE_ALBUM.md §2) — un simple `ON CONFLICT(name)`
// n'est donc plus valide (aucune contrainte à cibler, SQLite refuse
// l'instruction). Priorité à l'id Spotify (vraie identité) quand il est
// connu : deux artistes de même nom mais d'id Spotify différents restent
// deux lignes distinctes. Sans id Spotify (import 100% local, module 03),
// dedup par nom comme avant — c'est la seule identité disponible dans ce cas,
// même limite qu'avant ce module.
export function upsertArtist(db: Database.Database, name: string, spotifyArtistId: string | null = null): number {
  if (spotifyArtistId) {
    const byId = db.prepare('SELECT id FROM artists WHERE spotify_artist_id = ?').get(spotifyArtistId) as
      | { id: number }
      | undefined
    if (byId) return byId.id

    // Reprend une ligne existante du même nom SANS id Spotify (déjà créée
    // par un import antérieur à ce module, ou par une source locale) plutôt
    // que de dupliquer la même personne réelle en deux lignes.
    const byName = db.prepare('SELECT id FROM artists WHERE name = ? AND spotify_artist_id IS NULL').get(name) as
      | { id: number }
      | undefined
    if (byName) {
      db.prepare('UPDATE artists SET spotify_artist_id = ? WHERE id = ?').run(spotifyArtistId, byName.id)
      return byName.id
    }

    return Number(
      db.prepare('INSERT INTO artists (name, spotify_artist_id) VALUES (?, ?)').run(name, spotifyArtistId)
        .lastInsertRowid,
    )
  }

  const existing = db.prepare('SELECT id FROM artists WHERE name = ?').get(name) as { id: number } | undefined
  if (existing) return existing.id
  return Number(db.prepare('INSERT INTO artists (name) VALUES (?)').run(name).lastInsertRowid)
}

export function upsertAlbum(db: Database.Database, artistId: number, title: string): number {
  db.prepare(
    'INSERT INTO albums (artist_id, title) VALUES (?, ?) ON CONFLICT(artist_id, title) DO NOTHING',
  ).run(artistId, title)
  return (
    db.prepare('SELECT id FROM albums WHERE artist_id = ? AND title = ?').get(artistId, title) as {
      id: number
    }
  ).id
}

// Titre importé : file_path reste NULL jusqu'au téléchargement effectif par
// spotDL (étape 4). L'objet track renvoyé par les endpoints d'import est déjà
// complet (ISRC, jaquette, numéros de piste/disque...) — on le stocke tel
// quel dans spotify_metadata_json pour que le téléchargement n'ait plus
// jamais besoin de retaper l'API Spotify pour ce titre (cf. le commentaire de
// ExternalTrack dans spotify/api.ts et fetchFullTrackCached dans
// spotdlRunner.ts, qui lit cette colonne en priorité).
//
// ON CONFLICT met à jour spotify_metadata_json UNIQUEMENT s'il était NULL
// (COALESCE côté existant) : pour un titre déjà importé avant l'ajout de ce
// stockage, relancer "Importer playlists + titres likés" depuis Réglages le
// rattrape gratuitement, avec les MÊMES appels réseau que l'import fait déjà
// (aucune requête supplémentaire). C'est le remplacement du rattrapage en
// masse par lots (`/v1/tracks?ids=...`) retiré après coup : cet endpoint
// batch est marqué déprécié par Spotify et renvoie 403 en pratique — voir
// CLAUDE.md ("Points bloquants connus"). Les autres colonnes restent
// premier-écrit-gagne (jamais écrasées par un réimport).
// Ce spotify_id a-t-il été fusionné (absorbé) lors d'un dédoublonnage ? Si oui,
// l'import ne doit PAS le recréer, sinon le doublon que l'utilisateur a
// délibérément fusionné réapparaîtrait à chaque mise à jour Spotify (cf.
// merged_spotify_ids, schema.ts, alimentée par mergeTracks).
function isMergedAway(db: Database.Database, spotifyId: string): boolean {
  return db.prepare('SELECT 1 FROM merged_spotify_ids WHERE spotify_id = ?').get(spotifyId) !== undefined
}

// Renvoie l'id du titre, ou null si ce spotify_id a été fusionné (doublon
// absorbé) — dans ce cas l'appelant ne l'ajoute ni aux likés ni à une playlist.
// Exportée (module 04) : library/artistAlbum.ts la réutilise telle quelle
// pour créer la ligne tracks d'un titre fantôme mis en téléchargement — même
// garde merged-away, même remplissage de spotify_metadata_json, pas de code
// dupliqué.
export function upsertTrack(db: Database.Database, track: ExternalTrack, addedAt: string): number | null {
  if (isMergedAway(db, track.id)) return null

  const artistName = track.artists[0]?.name ?? 'Artiste inconnu'
  // spotify_artist_id passé ici (module 04) : c'est le point d'entrée réel de
  // TOUT import Spotify (playlists, titres likés, sync) — sans ça, la
  // migration v5 n'aurait de valeur que pour les données déjà là au moment
  // de la migration, et chaque import suivant recommencerait à fusionner des
  // homonymes par nom comme avant.
  const artistId = upsertArtist(db, artistName, track.artists[0]?.id ?? null)
  const albumId = upsertAlbum(db, artistId, track.album.name)

  db.prepare(
    `INSERT INTO tracks (album_id, artist_id, title, duration_seconds, spotify_id, added_at, spotify_metadata_json)
     VALUES (@albumId, @artistId, @title, @duration, @spotifyId, @addedAt, @metadataJson)
     ON CONFLICT(spotify_id) DO UPDATE
       SET spotify_metadata_json = COALESCE(tracks.spotify_metadata_json, excluded.spotify_metadata_json)`,
  ).run({
    albumId,
    artistId,
    title: track.name,
    duration: msToSeconds(track.duration_ms),
    spotifyId: track.id,
    addedAt,
    metadataJson: JSON.stringify(track),
  })

  return (db.prepare('SELECT id FROM tracks WHERE spotify_id = ?').get(track.id) as { id: number })
    .id
}

// Persiste aussi snapshot_id/last_synced_at (module 02) à CHAQUE upsert, y
// compris depuis l'import complet ci-dessous : sans ça, le premier
// syncIncremental() suivant un import complet verrait snapshot_id NULL pour
// tout le monde et referait un refetch complet une fois pour rien avant que
// le fast path ne devienne utile.
function upsertPlaylist(db: Database.Database, playlist: ExternalPlaylist): number {
  db.prepare(
    `INSERT INTO playlists (name, spotify_id, snapshot_id, last_synced_at) VALUES (@name, @spotifyId, @snapshotId, @syncedAt)
     ON CONFLICT(spotify_id) DO UPDATE
       SET name = excluded.name, snapshot_id = excluded.snapshot_id, last_synced_at = excluded.last_synced_at`,
  ).run({
    name: playlist.name,
    spotifyId: playlist.id,
    snapshotId: playlist.snapshot_id,
    syncedAt: new Date().toISOString(),
  })
  return (
    db.prepare('SELECT id FROM playlists WHERE spotify_id = ?').get(playlist.id) as { id: number }
  ).id
}

export async function importFromSpotify(): Promise<ImportSummary> {
  const db = getDb()

  // Toutes les requêtes réseau d'abord (async) : une transaction
  // better-sqlite3 doit être synchrone de bout en bout, donc l'écriture en
  // base se fait ensuite en un seul bloc, atomique et rapide (important pour
  // les grosses playlists / bibliothèques de titres likés, cf. test CLAUDE.md
  // sur les playlists 500+ titres).
  const playlists = await fetchAllPlaylists()
  const playlistsWithEntries: { playlist: ExternalPlaylist; entries: ImportedEntry[] }[] = []
  const playlistsSkipped: { name: string; reason: string }[] = []

  // Certaines playlists (éditoriales/algorithmiques ou de marque, suivies
  // mais pas possédées — ex. "Sleep lofi" de Lofi Girl) renvoient 403 sur
  // leurs items pour des raisons de licence côté Spotify, même si elles
  // apparaissent normalement dans /me/playlists. On les saute plutôt que
  // d'annuler tout l'import pour une seule playlist inaccessible.
  for (const playlist of playlists) {
    try {
      const entries = await fetchPlaylistItems(playlist.id)
      playlistsWithEntries.push({ playlist, entries })
    } catch (err) {
      playlistsSkipped.push({
        name: playlist.name,
        reason: err instanceof Error ? err.message : String(err),
      })
    }
  }
  const likedEntries = await fetchLikedTracks()

  const applyImport = db.transaction(() => {
    for (const entry of likedEntries) {
      const trackId = upsertTrack(db, entry.track, entry.addedAt)
      if (trackId === null) continue // doublon fusionné : ne pas recréer
      db.prepare(
        `INSERT INTO liked_tracks (track_id, added_at) VALUES (?, ?)
         ON CONFLICT(track_id) DO UPDATE SET added_at = excluded.added_at`,
      ).run(trackId, entry.addedAt)
    }

    for (const { playlist, entries } of playlistsWithEntries) {
      const playlistRowId = upsertPlaylist(db, playlist)
      entries.forEach((entry, index) => {
        const trackId = upsertTrack(db, entry.track, entry.addedAt)
        if (trackId === null) return // doublon fusionné : ne pas recréer
        db.prepare(
          `INSERT INTO playlist_tracks (playlist_id, track_id, position)
           VALUES (?, ?, ?)
           ON CONFLICT(playlist_id, track_id) DO UPDATE SET position = excluded.position`,
        ).run(playlistRowId, trackId, index)
      })
    }
  })

  applyImport()

  const totalTracksInLibrary = (
    db.prepare('SELECT count(*) AS count FROM tracks').get() as { count: number }
  ).count

  return {
    playlistsImported: playlistsWithEntries.length,
    playlistsSkipped,
    totalTracksInLibrary,
  }
}

export interface SyncSummary {
  playlistsFastPathSkipped: number
  playlistsRefetched: number
  playlistsSkipped: { name: string; reason: string }[]
  likedTracksAdded: number
  likedTracksRemoved: number
  totalTracksInLibrary: number
}

export interface ReconcileSummary {
  likedTracksAdded: number
  likedTracksRemoved: number
}

// Réconciliation complète des titres likés (module 02 §3) : seul recours
// pour détecter un RETRAIT (le curseur added_at ne voit que les ajouts).
// Ré-upsert tout le jeu distant (ajouts éventuels manqués inclus) puis
// retire localement ce qui n'existe plus côté Spotify — mode archive : la
// liaison "aimé" disparaît (liked_tracks), le TITRE reste dans la
// bibliothèque et son fichier déjà téléchargé n'est jamais touché,
// seulement marqué removed_from_source pour rester filtrable dans l'UI.
// Appelée automatiquement par syncIncremental() sur un mismatch de total,
// et exposée séparément pour l'action manuelle "Réconciliation complète".
export async function reconcileLikedTracks(): Promise<ReconcileSummary> {
  const db = getDb()
  const remoteEntries = await fetchLikedTracks()
  const remoteSpotifyIds = new Set(remoteEntries.map((e) => e.track.id))

  const apply = db.transaction(() => {
    let added = 0
    for (const entry of remoteEntries) {
      const trackId = upsertTrack(db, entry.track, entry.addedAt)
      if (trackId === null) continue
      const alreadyLiked = db.prepare('SELECT 1 FROM liked_tracks WHERE track_id = ?').get(trackId)
      db.prepare(
        `INSERT INTO liked_tracks (track_id, added_at) VALUES (?, ?)
         ON CONFLICT(track_id) DO UPDATE SET added_at = excluded.added_at`,
      ).run(trackId, entry.addedAt)
      if (!alreadyLiked) added++
    }

    const localLiked = db
      .prepare(
        `SELECT lt.track_id AS trackId, t.spotify_id AS spotifyId
         FROM liked_tracks lt JOIN tracks t ON t.id = lt.track_id
         WHERE t.spotify_id IS NOT NULL`,
      )
      .all() as { trackId: number; spotifyId: string }[]

    const unlike = db.prepare('DELETE FROM liked_tracks WHERE track_id = ?')
    const flagRemoved = db.prepare('UPDATE tracks SET removed_from_source = 1 WHERE id = ?')
    let removed = 0
    for (const { trackId, spotifyId } of localLiked) {
      if (!remoteSpotifyIds.has(spotifyId)) {
        unlike.run(trackId)
        flagRemoved.run(trackId)
        removed++
      }
    }
    return { added, removed }
  })

  const { added, removed } = apply()
  return { likedTracksAdded: added, likedTracksRemoved: removed }
}

// Sync incrémentale (module 02, étape 1) : re-synchronise sans tout
// refetch. Playlists — fast path par snapshot_id (§3) : identique au local
// → zéro appel /items ; différent (ou jamais synchronisée) → refetch de
// CETTE playlist seule, diff appliqué en UNE transaction par playlist (§5 —
// une interruption réseau en plein diff laisse l'ancienne ou la nouvelle
// version, jamais un mélange). Titres likés — curseur added_at pour les
// ajouts (rapide, toujours exécuté), réconciliation complète seulement si
// le total distant ne correspond plus après application des ajouts (signale
// un retrait, cf. reconcileLikedTracks ci-dessus).
export async function syncIncremental(): Promise<SyncSummary> {
  const db = getDb()

  const remotePlaylists = await fetchAllPlaylists()
  let playlistsFastPathSkipped = 0
  let playlistsRefetched = 0
  const playlistsSkipped: { name: string; reason: string }[] = []

  for (const playlist of remotePlaylists) {
    const local = db.prepare('SELECT id, snapshot_id FROM playlists WHERE spotify_id = ?').get(playlist.id) as
      | { id: number; snapshot_id: string | null }
      | undefined

    if (local && local.snapshot_id === playlist.snapshot_id) {
      playlistsFastPathSkipped++
      continue
    }

    let entries: ImportedEntry[]
    try {
      entries = await fetchPlaylistItems(playlist.id)
    } catch (err) {
      // Un rate-limit (429 prolongé) n'est PAS spécifique à cette playlist —
      // c'est une limite globale du token en cours. Le traiter comme "cette
      // playlist est inaccessible" enchaînerait le même échec sur TOUTES les
      // playlists restantes de la boucle, chacune mal étiquetée "ignorée"
      // (403) au lieu du vrai "attends et réessaie" — cf. le traitement
      // dédié déjà en place dans download/downloadManager.ts. On arrête la
      // sync entière et on laisse l'erreur remonter telle quelle.
      if (err instanceof ExternalRateLimitedError) throw err
      // Sinon : playlist suivie mais non possédée (403, cf. api.ts) — même
      // traitement que l'import complet, on saute et on continue.
      playlistsSkipped.push({ name: playlist.name, reason: err instanceof Error ? err.message : String(err) })
      continue
    }
    playlistsRefetched++

    const applyDiff = db.transaction(() => {
      const playlistRowId = upsertPlaylist(db, playlist)
      const remoteTrackIds = new Set<number>()

      entries.forEach((entry, index) => {
        const trackId = upsertTrack(db, entry.track, entry.addedAt)
        if (trackId === null) return // doublon fusionné : ne pas recréer
        remoteTrackIds.add(trackId)
        db.prepare(
          `INSERT INTO playlist_tracks (playlist_id, track_id, position)
           VALUES (?, ?, ?)
           ON CONFLICT(playlist_id, track_id) DO UPDATE SET position = excluded.position`,
        ).run(playlistRowId, trackId, index)
      })

      // Retraits : liaisons locales dont le titre n'est plus dans la
      // playlist côté Spotify. Mode archive — supprime la LIAISON
      // playlist/titre uniquement, jamais la ligne tracks ni le fichier.
      const localTrackIds = db
        .prepare('SELECT track_id FROM playlist_tracks WHERE playlist_id = ?')
        .all(playlistRowId) as { track_id: number }[]
      const unlink = db.prepare('DELETE FROM playlist_tracks WHERE playlist_id = ? AND track_id = ?')
      for (const { track_id } of localTrackIds) {
        if (!remoteTrackIds.has(track_id)) unlink.run(playlistRowId, track_id)
      }
    })
    applyDiff()
  }

  const newestLocalAddedAt = (
    db.prepare('SELECT MAX(added_at) AS m FROM liked_tracks').get() as { m: string | null }
  ).m
  const newLikes = await fetchLikedTracksIncremental(newestLocalAddedAt)
  const applyLikes = db.transaction(() => {
    for (const entry of newLikes) {
      const trackId = upsertTrack(db, entry.track, entry.addedAt)
      if (trackId === null) continue
      db.prepare(
        `INSERT INTO liked_tracks (track_id, added_at) VALUES (?, ?)
         ON CONFLICT(track_id) DO UPDATE SET added_at = excluded.added_at`,
      ).run(trackId, entry.addedAt)
    }
  })
  applyLikes()

  let likedTracksRemoved = 0
  const localLikedCountAfter = (db.prepare('SELECT COUNT(*) AS c FROM liked_tracks').get() as { c: number }).c
  const remoteLikedTotal = await fetchLikedTracksTotal()
  if (remoteLikedTotal !== localLikedCountAfter) {
    const reconciled = await reconcileLikedTracks()
    likedTracksRemoved = reconciled.likedTracksRemoved
  }

  const totalTracksInLibrary = (
    db.prepare('SELECT count(*) AS count FROM tracks').get() as { count: number }
  ).count

  return {
    playlistsFastPathSkipped,
    playlistsRefetched,
    playlistsSkipped,
    likedTracksAdded: newLikes.length,
    likedTracksRemoved,
    totalTracksInLibrary,
  }
}
