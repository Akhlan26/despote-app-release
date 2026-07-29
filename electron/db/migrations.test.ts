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
assert.ok(columnNames(fresh, 'plugin_external_ignored_downloads').includes('external_id'), 'DB neuve → table plugin_external_ignored_downloads présente')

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
assert.ok(columnNames(existing, 'plugin_external_ignored_downloads').includes('external_id'), 'DB migrée → table plugin_external_ignored_downloads présente')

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

assert.ok(columnNames(fresh, 'artists').includes('external_artist_id'), 'DB neuve → artists.external_artist_id présente')
assert.ok(columnNames(existing, 'artists').includes('external_artist_id'), 'DB migrée → artists.external_artist_id présente')
assert.deepEqual(columnNames(existing, 'artists'), columnNames(fresh, 'artists'), 'convergence : mêmes colonnes artists (neuve vs migrée)')
assert.ok(columnNames(fresh, 'api_cache').includes('cache_key'), 'DB neuve → table api_cache présente')

fresh.close()
existing.close()

// --- Migration 5 (module 04) : le vrai risque n'est pas "la colonne existe"
// mais "les tracks/albums dépendants d'artists survivent à sa recréation"
// (bug réel trouvé avant d'écrire cette migration — cf. Journal de
// 04_MODULE_PAGES_ARTISTE_ALBUM.md : PRAGMA foreign_keys mal basculé DANS la
// transaction laissait un DROP TABLE cascader silencieusement) ---
const m5 = new Database(':memory:')
m5.pragma('foreign_keys = ON')
applySchema(m5)
m5.exec(`
  INSERT INTO artists (id, name) VALUES (1, 'Pitbull'), (2, 'Artiste Local Sans Métadonnées');
  INSERT INTO albums (id, artist_id, title) VALUES (1, 1, 'Global Warming');
  INSERT INTO tracks (id, album_id, artist_id, title, external_metadata_json)
    VALUES (1, 1, 1, 'Global Warming', '${JSON.stringify({ artists: [{ id: '0TnOYISbd1XYRBk9myaseg', name: 'Pitbull' }] })}');
  INSERT INTO tracks (id, artist_id, title) VALUES (2, 2, 'Titre local sans JSON');
`)
runMigrations(m5)

assert.equal(m5.pragma('user_version', { simple: true }), LATEST_VERSION, 'DB migration 5 → user_version = LATEST_VERSION')
assert.equal(m5.pragma('foreign_keys', { simple: true }), 1, 'foreign_keys repasse à ON après la migration')

const survivingTracks = (m5.prepare('SELECT count(*) AS c FROM tracks').get() as { c: number }).c
const survivingAlbums = (m5.prepare('SELECT count(*) AS c FROM albums').get() as { c: number }).c
assert.equal(survivingTracks, 2, 'les 2 tracks survivent à la recréation de artists (pas de cascade DELETE)')
assert.equal(survivingAlbums, 1, 'l\'album survit à la recréation de artists (pas de cascade DELETE)')

const backfilled = m5.prepare('SELECT external_artist_id AS id FROM artists WHERE id = 1').get() as { id: string | null }
assert.equal(backfilled.id, '0TnOYISbd1XYRBk9myaseg', 'backfill depuis external_metadata_json → external_artist_id renseigné')
const notBackfilled = m5.prepare('SELECT external_artist_id AS id FROM artists WHERE id = 2').get() as { id: string | null }
assert.equal(notBackfilled.id, null, 'artiste sans track avec métadonnées → reste NULL (rattrapage paresseux, pas une erreur)')

// FK toujours appliquée après le passage OFF/ON : un artist_id inexistant
// doit être rejeté (le correctif ne doit pas laisser la contrainte éteinte).
assert.throws(
  () => m5.prepare('INSERT INTO tracks (id, artist_id, title) VALUES (99, 999, \'orphelin\')').run(),
  'FK toujours active après la migration (artist_id inexistant rejeté)',
)

// Index unique partiel : deux NULL tolérés (artistes locaux jamais vus côté
// externe), mais un vrai doublon de external_artist_id rejeté.
m5.prepare('INSERT INTO artists (id, name) VALUES (3, \'Autre Artiste Local\')').run()
assert.throws(
  () => m5.prepare('UPDATE artists SET external_artist_id = ? WHERE id = 3').run('0TnOYISbd1XYRBk9myaseg'),
  'idx_artists_external_id rejette un doublon de external_artist_id',
)

m5.close()
console.log('migrations self-check: OK')
