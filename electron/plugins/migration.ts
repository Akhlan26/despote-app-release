// Runner de migration par plugin — réutilise le pattern transactionnel de
// electron/db/migrations.ts (PRAGMA foreign_keys basculé AUTOUR de la
// transaction, pas dedans ; tri explicite du tableau ; idempotence).
//
// Chaque plugin possède une ligne dans la table noyau plugin_schema_versions
// (plugin_id TEXT PK, version INTEGER). Son compteur de version est indépendant
// de PRAGMA user_version (propre au schéma noyau) et des autres plugins.
//
// Appelé par le chargeur de plugins au moment de l'activation d'un plugin,
// AVANT que le code du plugin ne commence à interagir avec ses tables.

import type Database from 'better-sqlite3-multiple-ciphers'
import type { PluginMigration } from './types'

export class PluginMigrationError extends Error {
  constructor(
    public readonly pluginId: string,
    public readonly version: number,
    cause: unknown,
  ) {
    const causeMsg = cause instanceof Error ? cause.message : String(cause)
    super(`[${pluginId}] La migration de schéma vers la version ${version} a échoué — ${causeMsg}`, { cause })
    this.name = 'PluginMigrationError'
  }
}

// Exécute les migrations d'un plugin dont le numéro de version est
// supérieur à la version déjà enregistrée dans plugin_schema_versions.
// Chaque migration s'exécute dans SA PROPRE transaction : un échec à la
// migration N+1 laisse la base exactement à la version N (rollback complet
// de la transaction fautive), jamais dans un état intermédiaire.
export function runPluginMigrations(
  pluginId: string,
  db: Database.Database,
  migrations: PluginMigration[],
): void {
  const row = db
    .prepare('SELECT version FROM plugin_schema_versions WHERE plugin_id = ?')
    .get(pluginId) as { version: number } | undefined
  let current = row?.version ?? 0

  const ordered = [...migrations].sort((a, b) => a.version - b.version)

  for (const migration of ordered) {
    if (migration.version <= current) continue
    try {
      db.pragma('foreign_keys = OFF')
      db.transaction(() => {
        migration.up(db)
        db.prepare(
          `INSERT INTO plugin_schema_versions (plugin_id, version) VALUES (?, ?)
           ON CONFLICT(plugin_id) DO UPDATE SET version = excluded.version`,
        ).run(pluginId, migration.version)
      })()
      db.pragma('foreign_keys = ON')
    } catch (err) {
      db.pragma('foreign_keys = ON')
      throw new PluginMigrationError(pluginId, migration.version, err)
    }
    current = migration.version
  }
}
