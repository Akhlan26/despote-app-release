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
    CREATE INDEX IF NOT EXISTS idx_liked_tracks_added_at ON liked_tracks(added_at);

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

    -- État d'UI à faire traverser les redémarrages de l'app (reprise de la
    -- dernière lecture) : clé/valeur générique plutôt que des colonnes dédiées,
    -- pour ne pas avoir à retoucher le schéma à chaque nouvel élément d'état
    -- persisté (position de lecture, file, contexte, aléatoire...).
    CREATE TABLE IF NOT EXISTS app_state (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    -- Paires de titres que l'utilisateur a explicitement marquées "pas un
    -- doublon" (module 01) : mémorisées pour ne jamais re-proposer la même
    -- paire à chaque analyse. Une paire fusionnée disparaît d'elle-même (le
    -- titre absorbé n'existe plus), mais un REFUS doit survivre — d'où cette
    -- table plutôt qu'un état volatile. CHECK (track_a < track_b) : paire
    -- ordonnée, une seule ligne par paire quel que soit le sens de détection.
    -- ON DELETE CASCADE : si l'un des deux titres est supprimé par ailleurs,
    -- le refus n'a plus d'objet et part avec lui.
    CREATE TABLE IF NOT EXISTS dedup_dismissals (
      track_a INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
      track_b INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
      dismissed_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (track_a, track_b),
      CHECK (track_a < track_b)
    );

    -- spotify_id d'un titre absorbé par une fusion de doublons (module 01). Le
    -- titre lui-même est supprimé de la table tracks, donc un ré-import Spotify
    -- le recréerait tel quel (upsertTrack l'insère par spotify_id) et ferait
    -- réapparaître le doublon. Cette table sert de pierre tombale : l'import
    -- saute tout spotify_id qui y figure. Pas de FK (le titre n'existe plus).
    CREATE TABLE IF NOT EXISTS merged_spotify_ids (
      spotify_id TEXT PRIMARY KEY,
      merged_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `)

  // Cache du détail complet Spotify (disc_number, ISRC, pochette, date de
  // sortie...) nécessaire à spotdlRunner.ts pour construire le fichier
  // .spotdl. Rempli au premier appel réussi à fetchFullTrack et jamais
  // invalidé ensuite : ces métadonnées ne changent pas pour un titre déjà
  // sorti, donc plus jamais besoin de rappeler l'API Spotify pour ce titre
  // après la première fois (y compris lors des tentatives suivantes en cas
  // d'échec du téléchargement audio lui-même).
  // Vérifié en JS plutôt que via `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` :
  // cette syntaxe (SQLite ≥ 3.35) n'est pas supportée par la build SQLite de
  // better-sqlite3-multiple-ciphers utilisée ici malgré `sqlite_version()`
  // annonçant 3.53.2 — vérifié en pratique (`SqliteError: near "EXISTS"`).
  const trackColumns = db.prepare('PRAGMA table_info(tracks)').all() as { name: string }[]
  if (!trackColumns.some((c) => c.name === 'spotify_metadata_json')) {
    db.exec('ALTER TABLE tracks ADD COLUMN spotify_metadata_json TEXT')
  }

  // Pochette personnalisée importée par l'utilisateur (PlaylistsGrid /
  // PlaylistView) : chemin vers un fichier copié dans userData/playlist-covers
  // (jamais le chemin d'origine choisi dans le sélecteur système, cf.
  // library/playlists.ts::setPlaylistCoverFromFile). NULL = pas de pochette
  // personnalisée, la mosaïque automatique (PlaylistCover.tsx) prend le relais.
  const playlistColumns = db.prepare('PRAGMA table_info(playlists)').all() as { name: string }[]
  if (!playlistColumns.some((c) => c.name === 'cover_path')) {
    db.exec('ALTER TABLE playlists ADD COLUMN cover_path TEXT')
  }
}
