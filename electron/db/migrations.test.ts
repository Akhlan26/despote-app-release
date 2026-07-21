// Self-check du mécanisme de migrations (module 02, étape 0) — test de
// convergence explicitement demandé par 02_MODULE_SYNC_INCREMENTALE.md §2 :
// "créer à neuf vs migrer une vieille DB, comparer les schémas". Même modèle
// que backup/backupFormat.test.ts (vraie DB SQLite en mémoire).
//
// NE PAS lancer avec `node` nu : better-sqlite3-multiple-ciphers est
// reconstruit pour l'ABI d'Electron (voir l'en-tête de backupFormat.test.ts
// pour le détail). Lancer via :
//   ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron electron/db/migrations.test.ts

import assert from 'node:assert/strict'
import Database from 'better-sqlite3-multiple-ciphers'
import { applySchema } from './schema.ts'
import { runMigrations, LATEST_VERSION } from './migrations.ts'

function columnNames(db: InstanceType<typeof Database>, table: string): string[] {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name).sort()
}

// --- DB "neuve" : applySchema (jamais modifié pour la v2, cf. Journal des
// écarts) + runMigrations, comme à la toute première ouverture d'un profil ---
const fresh = new Database(':memory:')
fresh.pragma('foreign_keys = ON')
applySchema(fresh)
runMigrations(fresh)

assert.equal(fresh.pragma('user_version', { simple: true }), LATEST_VERSION, 'DB neuve → user_version = LATEST_VERSION')
assert.ok(columnNames(fresh, 'playlists').includes('snapshot_id'), 'DB neuve → playlists.snapshot_id présente')
assert.ok(columnNames(fresh, 'playlists').includes('last_synced_at'), 'DB neuve → playlists.last_synced_at présente')
assert.ok(columnNames(fresh, 'tracks').includes('removed_from_source'), 'DB neuve → tracks.removed_from_source présente')

// --- DB "existante" : applySchema PUIS des données insérées AVANT toute
// migration (simule une vraie despote.db d'avant ce module, jamais ouverte
// depuis la mise à jour) — le vrai risque à couvrir n'est pas "les tables
// existent" mais "les lignes déjà là survivent avec les bons défauts" ---
const existing = new Database(':memory:')
existing.pragma('foreign_keys = ON')
applySchema(existing)
assert.equal(existing.pragma('user_version', { simple: true }), 0, "DB existante avant migration → user_version SQLite par défaut (0, jamais posé)")

existing.exec(`
  INSERT INTO artists (id, name) VALUES (1, 'Old Artist');
  INSERT INTO tracks (id, artist_id, title) VALUES (1, 1, 'Old Track');
  INSERT INTO playlists (id, name) VALUES (1, 'Old Playlist');
`)

runMigrations(existing)

assert.equal(existing.pragma('user_version', { simple: true }), LATEST_VERSION, 'DB existante migrée → user_version = LATEST_VERSION')
assert.deepEqual(columnNames(existing, 'playlists'), columnNames(fresh, 'playlists'), 'convergence : mêmes colonnes playlists (neuve vs migrée)')
assert.deepEqual(columnNames(existing, 'tracks'), columnNames(fresh, 'tracks'), 'convergence : mêmes colonnes tracks (neuve vs migrée)')

const oldTrack = existing.prepare('SELECT removed_from_source FROM tracks WHERE id = 1').get() as {
  removed_from_source: number
}
assert.equal(oldTrack.removed_from_source, 0, 'ligne pré-existante → removed_from_source défaut 0, pas NULL ni perdue')
const oldPlaylist = existing.prepare('SELECT snapshot_id, last_synced_at FROM playlists WHERE id = 1').get() as {
  snapshot_id: string | null
  last_synced_at: string | null
}
assert.equal(oldPlaylist.snapshot_id, null, 'ligne pré-existante → snapshot_id NULL (jamais synchronisée)')
assert.equal(oldPlaylist.last_synced_at, null, 'ligne pré-existante → last_synced_at NULL')

// --- Idempotence : rejouer runMigrations ne doit ni planter (ALTER en
// double) ni changer quoi que ce soit ---
runMigrations(existing)
assert.equal(existing.pragma('user_version', { simple: true }), LATEST_VERSION, 'rejouer runMigrations → no-op, version inchangée')

fresh.close()
existing.close()
console.log('migrations self-check: OK')
