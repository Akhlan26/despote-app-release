import type Database from 'better-sqlite3-multiple-ciphers'

// Mécanisme de migrations (module 02, étape 0 — cf. 02_MODULE_SYNC_INCREMENTALE.md
// §2). PRAGMA user_version démarre à 0 par défaut sur TOUTE base SQLite qui
// ne l'a jamais posé explicitement — c'est le cas de toutes les bases
// existantes avant ce module. On traite donc 0 comme équivalent à 1 (le
// schéma actuel, déjà entièrement construit par schema.ts via ses propres
// CREATE TABLE IF NOT EXISTS + garde-fous ALTER historiques) : les
// migrations listées ici ne couvrent que ce qui vient APRÈS la version 1.
interface Migration {
  version: number
  up(db: Database.Database): void
}

function hasColumn(db: Database.Database, table: string, column: string): boolean {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]
  return columns.some((c) => c.name === column)
}

// Chaque up() est idempotent (garde table_info avant chaque ALTER) : elle
// doit rester sûre à rejouer aussi bien sur une base ANCIENNE qui manque
// réellement la colonne que sur une base TOUTE NEUVE dont schema.ts a créé
// la table sans cette colonne (schema.ts n'est pas modifié pour la version 2
// — cf. Journal des écarts — donc les deux cas passent par exactement le même
// chemin, ce qui élimine par construction tout risque de divergence entre
// "créer à neuf" et "migrer une base existante").
const MIGRATIONS: Migration[] = [
  {
    version: 2,
    up(db) {
      if (!hasColumn(db, 'playlists', 'snapshot_id')) db.exec('ALTER TABLE playlists ADD COLUMN snapshot_id TEXT')
      if (!hasColumn(db, 'playlists', 'last_synced_at')) db.exec('ALTER TABLE playlists ADD COLUMN last_synced_at TEXT')
      if (!hasColumn(db, 'tracks', 'removed_from_source'))
        db.exec('ALTER TABLE tracks ADD COLUMN removed_from_source INTEGER NOT NULL DEFAULT 0')
    },
  },
  {
    // Module 03 (sources légitimes, cf. 03_MODULE_SOURCES_LEGITIMES.md §2).
    // config_json ne contient JAMAIS de secret (chemin/host/port/username
    // seulement) — le mot de passe SFTP vit exclusivement dans le trousseau
    // Windows (cf. sources/sourceStore.ts). host_key_fingerprint : empreinte
    // TOFU épinglée à la première connexion SFTP, comparée à chaque
    // reconnexion (§3 du doc) ; NULL pour le type 'folder'.
    version: 3,
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS sources (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          type TEXT NOT NULL CHECK (type IN ('folder','sftp')),
          label TEXT NOT NULL,
          config_json TEXT NOT NULL,
          host_key_fingerprint TEXT,
          last_scan_at TEXT
        )
      `)
    },
  },
  {
    // Panneau "Échecs" (Réglages) : ignorer un titre en échec le retire de
    // download_queue tout de suite ET le consigne ici — même mécanisme
    // tombstone que merged_spotify_ids (schema.ts). Sans cette table, un
    // ré-import/sync Spotify (qui ne fait que ré-écrire les métadonnées du
    // titre, jamais la queue) suivi d'un nouveau "Mettre en file les titres
    // non téléchargés" (enqueuePendingTracks) réinsérerait le même titre
    // ignoré, puisque file_path reste NULL pour lui.
    version: 4,
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS ignored_downloads (
          spotify_id TEXT PRIMARY KEY,
          ignored_at TEXT NOT NULL DEFAULT (datetime('now'))
        )
      `)
    },
  },
  {
    // Module 04 (Pages Artiste/Album, cf. 04_MODULE_PAGES_ARTISTE_ALBUM.md
    // §2). Appelée "migration v4" dans ce doc — écrit avant que la version 4
    // réelle ne soit prise par ignored_downloads ci-dessus (module 07) ; le
    // numéro qui compte est celui-ci (5), pas celui du doc — cf. son Journal.
    //
    // artists(name UNIQUE) fusionnait silencieusement deux artistes réels
    // homonymes. L'unicité migre vers spotify_artist_id (index unique
    // PARTIEL : plusieurs NULL tolérés, pour les artistes locaux jamais vus
    // côté Spotify — sources 03 par ex.). SQLite ne sait pas retirer une
    // contrainte UNIQUE inline sans recréer la table (CREATE + INSERT SELECT
    // + DROP + RENAME, seule méthode disponible, déjà utilisée ailleurs dans
    // ce fichier en commentaire de tête).
    version: 5,
    up(db) {
      if (!hasColumn(db, 'artists', 'spotify_artist_id')) {
        db.exec(`
          CREATE TABLE artists_new (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            spotify_artist_id TEXT
          );
          INSERT INTO artists_new (id, name) SELECT id, name FROM artists;
          DROP TABLE artists;
          ALTER TABLE artists_new RENAME TO artists;
          CREATE UNIQUE INDEX idx_artists_spotify_id ON artists(spotify_artist_id)
            WHERE spotify_artist_id IS NOT NULL;
        `)
      }

      // Cache TTL 7 jours des réponses Spotify (discographie/tracklist) — une
      // seule table clé/valeur générique plutôt qu'une par endpoint, même
      // raisonnement que app_state (schema.ts).
      db.exec(`
        CREATE TABLE IF NOT EXISTS api_cache (
          cache_key TEXT PRIMARY KEY,
          payload_json TEXT NOT NULL,
          fetched_at TEXT NOT NULL
        )
      `)

      // Backfill best-effort, zéro appel réseau (cf. doc §2) : un artiste
      // homonyme déjà fusionné dans les données existantes ne se sépare pas
      // par magie, seul le premier titre trouvé avec ses métadonnées tranche
      // — noté honnêtement dans le doc plutôt que prétendu réparé. Un artiste
      // sans aucun titre avec spotify_metadata_json (jamais réimporté depuis
      // l'ajout de cette colonne, ou source 100% locale) reste NULL ici ; le
      // rattrapage paresseux au premier affichage de sa page artiste prend le
      // relais (hors périmètre de cette migration).
      const candidates = db
        .prepare(
          `SELECT a.id AS artistId, (
             SELECT t2.spotify_metadata_json FROM tracks t2
             WHERE t2.artist_id = a.id AND t2.spotify_metadata_json IS NOT NULL
             ORDER BY t2.id LIMIT 1
           ) AS json
           FROM artists a
           WHERE a.spotify_artist_id IS NULL`,
        )
        .all() as { artistId: number; json: string | null }[]

      const setSpotifyArtistId = db.prepare(
        'UPDATE artists SET spotify_artist_id = ? WHERE id = ? AND spotify_artist_id IS NULL',
      )
      for (const { artistId, json } of candidates) {
        if (!json) continue
        try {
          const parsed = JSON.parse(json) as { artists?: { id?: string }[] }
          const spotifyArtistId = parsed.artists?.[0]?.id
          if (!spotifyArtistId) continue
          // ON CONFLICT implicite : idx_artists_spotify_id est UNIQUE — si un
          // autre artiste local a déjà pris cet id (déjà backfillé plus haut
          // dans la même boucle), cette ligne échouerait sans le try/catch.
          // Un doublon d'id Spotify entre deux lignes artists ne devrait pas
          // arriver (upsertArtist regroupe par nom), mais si des données
          // existantes le contredisaient, on préfère sauter cet artiste
          // (NULL, rattrapage paresseux) plutôt que faire échouer toute la
          // migration pour une seule ligne.
          setSpotifyArtistId.run(spotifyArtistId, artistId)
        } catch {
          // JSON corrompu ou d'un format inattendu (ancienne version du
          // champ) : on saute, même rattrapage paresseux que ci-dessus.
        }
      }
    },
  },
]

export const LATEST_VERSION = MIGRATIONS.length > 0 ? MIGRATIONS[MIGRATIONS.length - 1].version : 1

// Distincte de DatabaseKeyOrCorruptionError (connection.ts) : la base s'est
// ouverte et déchiffrée correctement, c'est la mise à niveau du SCHÉMA après
// coup qui a échoué (ALTER TABLE refusé, disque plein en plein milieu...).
// Portée séparément jusqu'à profiles:activate (reason: 'migration-failed')
// plutôt que masquée derrière "base endommagée" — le diagnostic et le
// recours ne sont pas les mêmes.
export class MigrationFailedError extends Error {
  readonly version: number
  constructor(version: number, cause: unknown) {
    super(`La mise à niveau du schéma vers la version ${version} a échoué.`, { cause })
    this.name = 'MigrationFailedError'
    this.version = version
  }
}

// Appelée juste après applySchema() à chaque ouverture de connexion (cf.
// connection.ts::getDb()) — jamais séparément. Une migration qui échoue
// annule SA PROPRE transaction (rollback complet, jamais un ALTER à moitié
// appliqué) et lève : le profil reste sur son ancienne version, rien n'est
// perdu, "Réessayer" ré-exécute cette même fonction depuis le début.
export function runMigrations(db: Database.Database): void {
  const stored = db.pragma('user_version', { simple: true }) as number
  let current = stored === 0 ? 1 : stored

  // Trié explicitement plutôt que de faire confiance à l'ordre du tableau
  // MIGRATIONS : une future migration ajoutée par erreur hors séquence
  // (ex. v4 poussée avant v3) ne doit jamais s'exécuter avant une version
  // antérieure encore non appliquée.
  const ordered = [...MIGRATIONS].sort((a, b) => a.version - b.version)
  for (const migration of ordered) {
    if (migration.version <= current) continue
    try {
      // foreign_keys basculé ICI, AUTOUR de la transaction, jamais dedans :
      // SQLite traite ce PRAGMA comme un no-op au milieu d'une transaction
      // (documenté), donc un up() qui le désactive lui-même n'obtiendrait
      // rien — vérifié en pratique (module 04, migration v5) avant d'écrire
      // cette ligne : une désactivation tentée à l'intérieur de db.transaction
      // laissait le pragma actif, et un DROP TABLE sur une table référencée
      // (artists) cascadait silencieusement la suppression de tous les
      // tracks/albums dépendants. Nécessaire pour toute migration qui doit
      // recréer une table référencée (seul moyen SQLite de retirer une
      // contrainte UNIQUE inline) sans déclencher ON DELETE CASCADE pendant
      // le DROP. Repassé à ON après CHAQUE migration, y compris en cas
      // d'échec (catch), jamais laissé OFF entre deux migrations.
      db.pragma('foreign_keys = OFF')
      db.transaction(() => {
        migration.up(db)
        // PRAGMA n'accepte pas de paramètre lié — migration.version vient du
        // tableau MIGRATIONS ci-dessus (littéral de code), jamais d'une
        // entrée utilisateur, donc pas de risque d'injection ici.
        db.exec(`PRAGMA user_version = ${migration.version}`)
      })()
      db.pragma('foreign_keys = ON')
    } catch (err) {
      db.pragma('foreign_keys = ON')
      throw new MigrationFailedError(migration.version, err)
    }
    current = migration.version
  }
}
