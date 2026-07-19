import type Database from 'better-sqlite3-multiple-ciphers'
import { getDb } from '../db/connection'
import {
  fetchAllPlaylists,
  fetchPlaylistItems,
  fetchLikedTracks,
  type SpotifyTrack,
  type SpotifyPlaylist,
  type ImportedEntry,
} from '../spotify/api'

export interface ImportSummary {
  playlistsImported: number
  playlistsSkipped: { name: string; reason: string }[]
  totalTracksInLibrary: number
}

function msToSeconds(ms: number): number {
  return Math.round(ms / 1000)
}

function upsertArtist(db: Database.Database, name: string): number {
  db.prepare('INSERT INTO artists (name) VALUES (?) ON CONFLICT(name) DO NOTHING').run(name)
  return (db.prepare('SELECT id FROM artists WHERE name = ?').get(name) as { id: number }).id
}

function upsertAlbum(db: Database.Database, artistId: number, title: string): number {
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
// SpotifyTrack dans spotify/api.ts et fetchFullTrackCached dans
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
function upsertTrack(db: Database.Database, track: SpotifyTrack, addedAt: string): number | null {
  if (isMergedAway(db, track.id)) return null

  const artistName = track.artists[0]?.name ?? 'Artiste inconnu'
  const artistId = upsertArtist(db, artistName)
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

function upsertPlaylist(db: Database.Database, playlist: SpotifyPlaylist): number {
  db.prepare(
    `INSERT INTO playlists (name, spotify_id) VALUES (@name, @spotifyId)
     ON CONFLICT(spotify_id) DO UPDATE SET name = excluded.name`,
  ).run({ name: playlist.name, spotifyId: playlist.id })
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
  const playlistsWithEntries: { playlist: SpotifyPlaylist; entries: ImportedEntry[] }[] = []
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
