// Forme du fichier despote-backup-v1.json + validation + transaction de
// restauration — module PUR (zéro dépendance getDb()/Electron, seulement le
// driver SQLite lui-même), volontairement séparé d'export.ts/restore.ts pour
// rester testable directement avec `node` (cf. backupErrors.test.ts), comme
// dedupEngine.ts/downloadErrors.ts.

import type Database from 'better-sqlite3-multiple-ciphers'

// Incrémenté manuellement le jour où une migration change la FORME des
// données (pas juste en ajoute) — cf. 06_MODULE_SAUVEGARDE.md §3. Le module
// 02 (sync incrémentale, pas encore construit) introduira PRAGMA
// user_version pour de vraies migrations ; en attendant, cette constante est
// la seule source de vérité du schéma de backup.
export const SCHEMA_VERSION = 1

export interface BackupData {
  schema_version: number
  exported_at: string
  // Nom du profil source au moment de l'export — sert uniquement à avertir
  // si une restauration est sur le point d'écraser un profil DIFFÉRENT de
  // celui d'origine (cf. Journal des écarts, finding #3 du rituel des 5
  // failles) ; ne bloque rien à lui seul, juste le contenu du message de
  // confirmation d'écrasement.
  profile_name: string
  artists: { id: number; name: string }[]
  albums: { id: number; artist_id: number; title: string; cover_path: string | null }[]
  tracks: {
    id: number
    album_id: number | null
    artist_id: number
    title: string
    duration_seconds: number | null
    file_path: string | null
    lyrics_path: string | null
    spotify_id: string | null
    added_at: string
    spotify_metadata_json: string | null
  }[]
  playlists: { id: number; name: string; spotify_id: string | null; created_at: string; cover_path: string | null }[]
  playlist_tracks: { playlist_id: number; track_id: number; position: number }[]
  liked_tracks: { track_id: number; added_at: string }[]
  dedup_dismissals: { track_a: number; track_b: number; dismissed_at: string }[]
  merged_spotify_ids: { spotify_id: string; merged_at: string }[]
  app_state: { key: string; value: string }[]
}

export function isBackupData(value: unknown): value is BackupData {
  if (!value || typeof value !== 'object') return false
  const v = value as Record<string, unknown>
  return (
    typeof v.schema_version === 'number' &&
    typeof v.exported_at === 'string' &&
    typeof v.profile_name === 'string' &&
    Array.isArray(v.artists) &&
    Array.isArray(v.albums) &&
    Array.isArray(v.tracks) &&
    Array.isArray(v.playlists) &&
    Array.isArray(v.playlist_tracks) &&
    Array.isArray(v.liked_tracks) &&
    Array.isArray(v.dedup_dismissals) &&
    Array.isArray(v.merged_spotify_ids) &&
    Array.isArray(v.app_state)
  )
}

// Remplace intégralement la bibliothèque du profil actif par celle du
// backup. Les DELETE s'appuient sur ON DELETE CASCADE (db/schema.ts) : vider
// playlists puis artists suffit à vider en cascade playlist_tracks, albums,
// tracks, liked_tracks et dedup_dismissals — merged_spotify_ids n'a pas de
// FK donc se vide à part. app_state n'est PAS vidée : ses clés hors export
// (youtubeCookiesBrowser, spotdl_ffmpeg_ready, backup_destination,
// last_backup_*) sont locales à cette machine et doivent survivre à la
// restauration ; seules les clés présentes dans le backup sont réécrites
// (upsert), le reste est laissé tel quel.
export function applyRestore(db: Database.Database, data: BackupData): void {
  const tx = db.transaction(() => {
    db.exec('DELETE FROM playlists')
    db.exec('DELETE FROM artists')
    db.exec('DELETE FROM merged_spotify_ids')

    const insertArtist = db.prepare('INSERT INTO artists (id, name) VALUES (?, ?)')
    for (const a of data.artists) insertArtist.run(a.id, a.name)

    const insertAlbum = db.prepare('INSERT INTO albums (id, artist_id, title, cover_path) VALUES (?, ?, ?, ?)')
    for (const a of data.albums) insertAlbum.run(a.id, a.artist_id, a.title, a.cover_path)

    const insertTrack = db.prepare(
      `INSERT INTO tracks (id, album_id, artist_id, title, duration_seconds, file_path, lyrics_path, spotify_id,
                            added_at, spotify_metadata_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    for (const t of data.tracks)
      insertTrack.run(
        t.id,
        t.album_id,
        t.artist_id,
        t.title,
        t.duration_seconds,
        t.file_path,
        t.lyrics_path,
        t.spotify_id,
        t.added_at,
        t.spotify_metadata_json,
      )

    const insertPlaylist = db.prepare(
      'INSERT INTO playlists (id, name, spotify_id, created_at, cover_path) VALUES (?, ?, ?, ?, ?)',
    )
    for (const p of data.playlists) insertPlaylist.run(p.id, p.name, p.spotify_id, p.created_at, p.cover_path)

    const insertPlaylistTrack = db.prepare(
      'INSERT INTO playlist_tracks (playlist_id, track_id, position) VALUES (?, ?, ?)',
    )
    for (const pt of data.playlist_tracks) insertPlaylistTrack.run(pt.playlist_id, pt.track_id, pt.position)

    const insertLiked = db.prepare('INSERT INTO liked_tracks (track_id, added_at) VALUES (?, ?)')
    for (const l of data.liked_tracks) insertLiked.run(l.track_id, l.added_at)

    const insertDismissal = db.prepare(
      'INSERT INTO dedup_dismissals (track_a, track_b, dismissed_at) VALUES (?, ?, ?)',
    )
    for (const d of data.dedup_dismissals) insertDismissal.run(d.track_a, d.track_b, d.dismissed_at)

    const insertMerged = db.prepare('INSERT INTO merged_spotify_ids (spotify_id, merged_at) VALUES (?, ?)')
    for (const m of data.merged_spotify_ids) insertMerged.run(m.spotify_id, m.merged_at)

    const upsertAppState = db.prepare(
      `INSERT INTO app_state (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    )
    for (const s of data.app_state) upsertAppState.run(s.key, s.value)
  })
  tx()
}

// "Profil vierge" = aucune bibliothèque à écraser (artists ET playlists
// vides — les deux racines de la hiérarchie FK). Détermine si une
// confirmation explicite d'écrasement est nécessaire.
export function isProfileEmpty(db: Database.Database): boolean {
  const artists = db.prepare('SELECT COUNT(*) AS c FROM artists').get() as { c: number }
  const playlists = db.prepare('SELECT COUNT(*) AS c FROM playlists').get() as { c: number }
  return artists.c === 0 && playlists.c === 0
}
