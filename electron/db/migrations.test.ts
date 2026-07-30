// Self-check du mécanisme de migrations noyau (module 02, étape 0).
// Teste UNIQUEMENT les migrations noyau listées dans migrations.ts.
// Les migrations spécifiques aux plugins (colonnes/tables des plugins) sont
// testées séparément via leur propre runner (electron/plugins/migration.ts).
//
// NE PAS lancer avec `node` nu : better-sqlite3-multiple-ciphers est
// reconstruit pour l'ABI d'Electron. Lancer via :
//   ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron electron/db/migrations.test.ts

import assert from 'node:assert/strict'
import Database from 'better-sqlite3-multiple-ciphers'
import { applySchema } from './schema.ts'
import { runMigrations, LATEST_VERSION } from './migrations.ts'

function columnNames(db: InstanceType<typeof Database>, table: string): string[] {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name).sort()
}

function tableExists(db: InstanceType<typeof Database>, name: string): boolean {
  return db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(name) !== undefined
}

// --- DB "neuve" : applySchema + runMigrations (noyau pur) ---
const fresh = new Database(':memory:')
fresh.pragma('foreign_keys = ON')
applySchema(fresh)
runMigrations(fresh)

assert.equal(fresh.pragma('user_version', { simple: true }), LATEST_VERSION, 'DB neuve → user_version = LATEST_VERSION')
assert.ok(tableExists(fresh, 'sources'), 'DB neuve → table sources présente')
assert.ok(tableExists(fresh, 'api_cache'), 'DB neuve → table api_cache présente')
assert.ok(tableExists(fresh, 'plugin_schema_versions'), 'DB neuve → table plugin_schema_versions présente')
assert.ok(columnNames(fresh, 'artists').includes('mbid'), 'DB neuve → artists.mbid présente')

// --- DB "existante" : applySchema PUIS données insérées AVANT migration ---
const existing = new Database(':memory:')
existing.pragma('foreign_keys = ON')
applySchema(existing)
assert.equal(existing.pragma('user_version', { simple: true }), 0, "DB existante avant migration → user_version SQLite par défaut (0)")

existing.exec(`
  INSERT INTO artists (id, name) VALUES (1, 'Old Artist');
  INSERT INTO tracks (id, artist_id, title) VALUES (1, 1, 'Old Track');
  INSERT INTO playlists (id, name) VALUES (1, 'Old Playlist');
`)

runMigrations(existing)

assert.equal(existing.pragma('user_version', { simple: true }), LATEST_VERSION, 'DB existante migrée → user_version = LATEST_VERSION')
assert.ok(tableExists(existing, 'sources'), 'DB migrée → table sources créée')
assert.ok(columnNames(existing, 'artists').includes('mbid'), 'DB migrée → artists.mbid ajouté')

const oldTrack = existing.prepare('SELECT id, title FROM tracks WHERE id = 1').get() as { id: number; title: string }
assert.equal(oldTrack.title, 'Old Track', 'ligne pré-existante conservée après migration')

// --- Idempotence : rejouer runMigrations ne doit rien casser ---
runMigrations(existing)
assert.equal(existing.pragma('user_version', { simple: true }), LATEST_VERSION, 'rejouer runMigrations → no-op, version inchangée')

// Convergence : schémas identiques entre DB neuve et migrée
assert.deepEqual(columnNames(existing, 'artists'), columnNames(fresh, 'artists'), 'convergence : mêmes colonnes artists')
assert.deepEqual(columnNames(existing, 'sources'), columnNames(fresh, 'sources'), 'convergence : mêmes colonnes sources')

fresh.close()
existing.close()

console.log('migrations self-check: OK')
