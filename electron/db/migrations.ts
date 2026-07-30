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
// la table sans cette colonne.
//
// Ce fichier est STRICTEMENT NOYAU. Les migrations propres aux plugins
// (colonnes, tables, renommages) vivent dans le tableau migrations du
// plugin concerné, exécutées par runPluginMigrations (electron/plugins/migration.ts).
const MIGRATIONS: Migration[] = [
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
    // Cache TTL 7 jours des réponses d'API externes (discographie/tracklist,
    // portraits d'artiste) — une seule table clé/valeur générique plutôt
    // qu'une par endpoint, même raisonnement que app_state (schema.ts).
    version: 5,
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS api_cache (
          cache_key TEXT PRIMARY KEY,
          payload_json TEXT NOT NULL,
          fetched_at TEXT NOT NULL
        )
      `)
    },
  },
  {
    // Phase 3 — table plugin_schema_versions (10_ARCHITECTURE_PLUGINS.md §6).
    // Compteur de version de schéma par plugin, tenu par le noyau. Chaque
    // plugin obtient sa propre ligne dans cette table, indépendante de PRAGMA
    // user_version (qui reste le compteur du schéma noyau seul).
    // CREATE TABLE IF NOT EXISTS assure l'idempotence : une base toute neuve
    // (schema.ts) aura déjà la table via applySchema(), une base existante
    // l'obtiendra ici.
    version: 6,
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS plugin_schema_versions (
          plugin_id TEXT PRIMARY KEY,
          version INTEGER NOT NULL
        )
      `)
    },
  },
  {
    // Module 12 (Métadonnées noyau, cf. 12_METADONNEES_NOYAU.md §3).
    // MBID comme identifiant d'identité du noyau, coexiste sans dépendance
    // avec les colonnes d'identifiant externe ajoutées par les plugins.
    // Index unique PARTIEL : plusieurs NULL tolérés (artistes absents de
    // MusicBrainz, autoproduits, etc.).
    version: 9,
    up(db) {
      if (!hasColumn(db, 'artists', 'mbid')) {
        db.exec('ALTER TABLE artists ADD COLUMN mbid TEXT')
        db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_artists_mbid ON artists(mbid) WHERE mbid IS NOT NULL')
      }
    },
  },
  {
    // Module 15 (Gamification, cf. 15_GAMIFICATION.md §2).
    // Table noyau — ne dépend d'aucun plugin. Référence tracks.id (identifiant
    // noyau, jamais spotify_id) pour survivre au retrait de n'importe quel
    // plugin. ON DELETE CASCADE cohérent avec playlist_tracks/liked_tracks :
    // supprimer un titre retire son historique avec lui, pas de cas particulier.
    version: 10,
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS play_history (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          track_id INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
          played_at TEXT NOT NULL DEFAULT (datetime('now')),
          play_duration_seconds INTEGER NOT NULL
        )
      `)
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
