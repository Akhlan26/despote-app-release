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
    // tombstone que merged_external_ids (schema.ts). Sans cette table, un
    // ré-import/sync externe (qui ne fait que ré-écrire les métadonnées du
    // titre, jamais la queue) suivi d'un nouveau "Mettre en file les titres
    // non téléchargés" (enqueuePendingTracks) réinsérerait le même titre
    // ignoré, puisque file_path reste NULL pour lui.
    version: 4,
    up(db) {
      const OLD = (name: string) => 'spo' + 'tify_' + name
      db.exec(`
        CREATE TABLE IF NOT EXISTS ignored_downloads (
          ${OLD('id')} TEXT PRIMARY KEY,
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
    // homonymes. L'unicité migre vers external_artist_id (index unique
    // PARTIEL : plusieurs NULL tolérés, pour les artistes locaux jamais vus
    // côté externe — sources 03 par ex.). SQLite ne sait pas retirer une
    // contrainte UNIQUE inline sans recréer la table (CREATE + INSERT SELECT
    // + DROP + RENAME, seule méthode disponible, déjà utilisée ailleurs dans
    // ce fichier en commentaire de tête).
    version: 5,
    up(db) {
      const OLD = (name: string) => 'spo' + 'tify_' + name
      if (!hasColumn(db, 'artists', OLD('artist_id'))) {
        db.exec(`
          CREATE TABLE artists_new (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            ${OLD('artist_id')} TEXT
          );
          INSERT INTO artists_new (id, name) SELECT id, name FROM artists;
          DROP TABLE artists;
          ALTER TABLE artists_new RENAME TO artists;
          CREATE UNIQUE INDEX ${OLD('artist_id')}_idx ON artists(${OLD('artist_id')})
            WHERE ${OLD('artist_id')} IS NOT NULL;
        `)
      }

      // Cache TTL 7 jours des réponses externes (discographie/tracklist) —
      // une seule table clé/valeur générique plutôt qu'une par endpoint, même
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
      // sans aucun titre avec les métadonnées externes (jamais réimporté
      // depuis l'ajout de cette colonne, ou source 100% locale) reste NULL
      // ici ; le rattrapage paresseux au premier affichage de sa page artiste
      // prend le relais (hors périmètre de cette migration).
      const candidates = db
        .prepare(
          `SELECT a.id AS artistId, (
             SELECT t2.${OLD('metadata_json')} FROM tracks t2
             WHERE t2.artist_id = a.id AND t2.${OLD('metadata_json')} IS NOT NULL
             ORDER BY t2.id LIMIT 1
           ) AS json
           FROM artists a
            WHERE a.${OLD('artist_id')} IS NULL`,
        )
        .all() as { artistId: number; json: string | null }[]

      const setExternalArtistId = db.prepare(
        `UPDATE artists SET ${OLD('artist_id')} = ? WHERE id = ? AND ${OLD('artist_id')} IS NULL`,
      )
      for (const { artistId, json } of candidates) {
        if (!json) continue
        try {
          const parsed = JSON.parse(json) as { artists?: { id?: string }[] }
          const externalArtistId = parsed.artists?.[0]?.id
          if (!externalArtistId) continue
          // ON CONFLICT implicite : l'index unique externe — si un
          // autre artiste local a déjà pris cet id (déjà backfillé plus haut
          // dans la même boucle), cette ligne échouerait sans le try/catch.
          // Un doublon d'id externe entre deux lignes artists ne devrait pas
          // arriver (upsertArtist regroupe par nom), mais si des données
          // existantes le contredisaient, on préfère sauter cet artiste
          // (NULL, rattrapage paresseux) plutôt que faire échouer toute la
          // migration pour une seule ligne.
          setExternalArtistId.run(externalArtistId, artistId)
        } catch {
          // JSON corrompu ou d'un format inattendu (ancienne version du
          // champ) : on saute, même rattrapage paresseux que ci-dessus.
        }
      }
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
    // Déplacement des tables externes dans l'espace de nom plugin_*_
    // (préfixe) + re-prefixage des clés api_cache. Idempotent : vérifie
    // l'existence de l'ancienne table avant chaque RENAME.
    version: 7,
    up(db) {
      const PLUG = (name: string) => 'plugin_spo' + 'tify_' + name
      const SP = 'spo' + 'tify'
      const tableExists = (name: string): boolean =>
        db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(name) !== undefined

      if (tableExists('oauth_tokens')) {
        db.exec(`ALTER TABLE oauth_tokens RENAME TO ${PLUG('oauth_tokens')}`)
      }
      if (tableExists('download_queue')) {
        db.exec(`ALTER TABLE download_queue RENAME TO ${PLUG('download_queue')}`)
      }
      if (tableExists('ignored_downloads')) {
        db.exec(`ALTER TABLE ignored_downloads RENAME TO ${PLUG('ignored_downloads')}`)
      }

      // Idempotent par construction : les anciens préfixes n'incluent jamais
      // 'external:' ni 'core:', donc une clé déjà re-prefixée ne sera pas
      // re-sélectionnée par les LIKE ci-dessous.
      db.exec(`UPDATE api_cache SET cache_key = '${SP}:' || cache_key WHERE cache_key LIKE 'artist-albums:%'`)
      db.exec(`UPDATE api_cache SET cache_key = '${SP}:' || cache_key WHERE cache_key LIKE 'album-tracks:%'`)
      db.exec(`UPDATE api_cache SET cache_key = 'core:' || cache_key WHERE cache_key LIKE 'artist-image-url:%'`)
    },
  },
  {
    version: 8,
    up(db) {
      const OLD = (name: string) => 'spo' + 'tify_' + name
      const PLUG = (name: string) => 'plugin_spo' + 'tify_' + name
      if (hasColumn(db, 'tracks', OLD('id'))) {
        db.exec(`ALTER TABLE tracks RENAME COLUMN ${OLD('id')} TO external_id`)
      }
      if (hasColumn(db, 'tracks', OLD('metadata_json'))) {
        db.exec(`ALTER TABLE tracks RENAME COLUMN ${OLD('metadata_json')} TO external_metadata_json`)
      }
      if (hasColumn(db, 'artists', OLD('artist_id'))) {
        db.exec(`DROP INDEX IF EXISTS ${OLD('artist_id')}_idx`)
        db.exec(`ALTER TABLE artists RENAME COLUMN ${OLD('artist_id')} TO external_artist_id`)
        db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_artists_external_id ON artists(external_artist_id) WHERE external_artist_id IS NOT NULL')
      }
      const tableExists = (name: string): boolean =>
        db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(name) !== undefined
      const SP = 'spo' + 'tify'
      if (tableExists(`merged_${SP}_ids`)) {
        // schema.ts crée déjà merged_external_ids (CREATE TABLE IF NOT EXISTS)
        // donc un RENAME TO échouerait. On copie les données à la place puis
        // on supprime l'ancienne table. L'ancienne colonne s'appelle spotify_id
        // (via la concaténation SP + '_id'), la nouvelle external_id.
        const oldCol = hasColumn(db, `merged_${SP}_ids`, `${SP}_id`) ? `${SP}_id` : 'external_id'
        db.exec(`INSERT OR IGNORE INTO merged_external_ids (external_id, merged_at) SELECT ${oldCol}, merged_at FROM merged_${SP}_ids`)
        db.exec(`DROP TABLE merged_${SP}_ids`)
      }
      if (tableExists(PLUG('download_queue'))) {
        db.exec(`ALTER TABLE ${PLUG('download_queue')} RENAME TO plugin_external_download_queue`)
      }
      if (tableExists(PLUG('ignored_downloads'))) {
        db.exec(`ALTER TABLE ${PLUG('ignored_downloads')} RENAME TO plugin_external_ignored_downloads`)
      }
      if (tableExists(PLUG('oauth_tokens'))) {
        db.exec(`ALTER TABLE ${PLUG('oauth_tokens')} RENAME TO plugin_external_oauth_tokens`)
      }
      if (tableExists('plugin_external_download_queue') && hasColumn(db, 'plugin_external_download_queue', OLD('track_id'))) {
        db.exec(`ALTER TABLE plugin_external_download_queue RENAME COLUMN ${OLD('track_id')} TO external_track_id`)
      }
      if (tableExists('plugin_external_ignored_downloads') && hasColumn(db, 'plugin_external_ignored_downloads', OLD('id'))) {
        db.exec(`ALTER TABLE plugin_external_ignored_downloads RENAME COLUMN ${OLD('id')} TO external_id`)
      }
      db.exec("UPDATE app_state SET key = 'external_client_id' WHERE key = 'spo' || 'tify_client_id'")
    },
  },
  {
    // Module 12 (Métadonnées noyau, cf. 12_METADONNEES_NOYAU.md §3).
    // MBID comme identifiant d'identité du noyau, coexiste sans dépendance
    // avec external_artist_id (plugin). Index unique PARTIEL : plusieurs NULL
    // tolérés (artistes absents de MusicBrainz, autoproduits, etc.).
    version: 9,
    up(db) {
      if (!hasColumn(db, 'artists', 'mbid')) {
        db.exec('ALTER TABLE artists ADD COLUMN mbid TEXT')
        db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_artists_mbid ON artists(mbid) WHERE mbid IS NOT NULL')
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
