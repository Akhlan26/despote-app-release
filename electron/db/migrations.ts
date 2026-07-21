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
      db.transaction(() => {
        migration.up(db)
        // PRAGMA n'accepte pas de paramètre lié — migration.version vient du
        // tableau MIGRATIONS ci-dessus (littéral de code), jamais d'une
        // entrée utilisateur, donc pas de risque d'injection ici.
        db.exec(`PRAGMA user_version = ${migration.version}`)
      })()
    } catch (err) {
      throw new MigrationFailedError(migration.version, err)
    }
    current = migration.version
  }
}
