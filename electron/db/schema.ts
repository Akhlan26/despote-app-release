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
      -- NULL tant que le titre n'est qu'importé (métadonnées externes) et pas
      -- encore téléchargé par spotDL (étape 4). UNIQUE tolère plusieurs NULL
      -- en SQLite, donc pas de conflit entre titres en attente.
      file_path TEXT UNIQUE,
      lyrics_path TEXT,
      added_at TEXT NOT NULL DEFAULT (datetime('now')),
      -- Phase 3 — colonne noyau générique, anciennement spotify_id :
      -- identifiant de catalogue externe, indépendant du plugin qui l'a fourni.
      -- UNIQUE sur la colonne (pas un index partiel) : un external_id NULL
      -- tolère les doublons (titre local sans id externe), un external_id
      -- renseigné garantit l'absence de doublon d'import (même rôle que
      -- spotify_id UNIQUE avant la Phase 3).
      external_id TEXT UNIQUE,
      -- Métadonnées brutes du catalogue externe (JSON). NULL pour un titre
      -- importé depuis un dossier local (pas de source catalogue).
      external_metadata_json TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_tracks_album ON tracks(album_id);
    CREATE INDEX IF NOT EXISTS idx_tracks_artist ON tracks(artist_id);
    CREATE INDEX IF NOT EXISTS idx_tracks_added_at ON tracks(added_at);

    CREATE TABLE IF NOT EXISTS playlists (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      -- Phase 3 — identifiant externe générique (anciennement spotify_id).
      -- Sert de clé d'unification pour applyMerge (même playlist importée
      -- depuis un catalogue externe).
      external_id TEXT UNIQUE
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

    -- external_id d'un titre absorbé par une fusion de doublons (module 01). Le
    -- titre lui-même est supprimé de la table tracks, donc un ré-import externe
    -- le recréerait tel quel (upsertTrack l'insère par external_id) et ferait
    -- réapparaître le doublon. Cette table sert de pierre tombale : l'import
    -- saute tout external_id qui y figure. Pas de FK (le titre n'existe plus).
    CREATE TABLE IF NOT EXISTS merged_external_ids (
      external_id TEXT PRIMARY KEY,
      merged_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- Compteur de version de schéma PAR PLUGIN, tenu par le noyau (jamais par
    -- un plugin lui-même). Indépendant de PRAGMA user_version (propre au schéma
    -- noyau) — chaque plugin obtient sa propre ligne ici, jamais un second
    -- PRAGMA concurrent (SQLite n'en expose qu'un par fichier de toute façon).
    -- Cf. 10_ARCHITECTURE_PLUGINS.md §6 et electron/plugins/migration.ts.
    CREATE TABLE IF NOT EXISTS plugin_schema_versions (
      plugin_id TEXT PRIMARY KEY,
      version INTEGER NOT NULL
    );
  `)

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
