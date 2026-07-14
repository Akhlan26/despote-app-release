import type Database from 'better-sqlite3-multiple-ciphers'

export function applySchema(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS artists (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE
    );

    CREATE TABLE IF NOT EXISTS albums (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      artist_id INTEGER NOT NULL REFERENCES artists(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      cover_path TEXT,
      UNIQUE(artist_id, title)
    );

    CREATE TABLE IF NOT EXISTS tracks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      album_id INTEGER REFERENCES albums(id) ON DELETE SET NULL,
      artist_id INTEGER NOT NULL REFERENCES artists(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      duration_seconds INTEGER,
      -- NULL tant que le titre n'est qu'importé (métadonnées Spotify) et pas
      -- encore téléchargé par spotDL (étape 4). UNIQUE tolère plusieurs NULL
      -- en SQLite, donc pas de conflit entre titres en attente.
      file_path TEXT UNIQUE,
      lyrics_path TEXT,
      spotify_id TEXT UNIQUE,
      added_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_tracks_album ON tracks(album_id);
    CREATE INDEX IF NOT EXISTS idx_tracks_artist ON tracks(artist_id);
    CREATE INDEX IF NOT EXISTS idx_tracks_added_at ON tracks(added_at);

    CREATE TABLE IF NOT EXISTS playlists (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      spotify_id TEXT UNIQUE,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS playlist_tracks (
      playlist_id INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
      track_id INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
      position INTEGER NOT NULL,
      PRIMARY KEY (playlist_id, track_id)
    );
    CREATE INDEX IF NOT EXISTS idx_playlist_tracks_playlist ON playlist_tracks(playlist_id);

    -- Distingue les titres likés des titres qui ne viennent que d'une
    -- playlist : sans cette table, impossible de proposer "Titres likés"
    -- comme collection téléchargeable à part (comme une playlist), les deux
    -- étaient auparavant mélangés indistinctement dans tracks.
    CREATE TABLE IF NOT EXISTS liked_tracks (
      track_id INTEGER PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
      added_at TEXT NOT NULL
    );

    -- Le refresh token est déjà protégé par le chiffrement SQLCipher de
    -- l'ensemble du fichier .db (au repos) : pas besoin d'un second chiffrement
    -- par colonne, qui n'ajouterait qu'une clé supplémentaire à gérer pour une
    -- surface d'attaque identique (compromission de la session Windows).
    CREATE TABLE IF NOT EXISTS oauth_tokens (
      provider TEXT PRIMARY KEY,
      refresh_token TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- spotify_track_id UNIQUE : un seul job de téléchargement par titre, même
    -- si enqueueAll() est appelé plusieurs fois (idempotent).
    CREATE TABLE IF NOT EXISTS download_queue (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      spotify_track_id TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL DEFAULT 'pending',
      attempts INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `)
}
