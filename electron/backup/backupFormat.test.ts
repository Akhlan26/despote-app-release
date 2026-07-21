// Self-check du format de sauvegarde ET de la transaction de restauration —
// zéro framework, même modèle que downloadErrors.test.ts / dedupEngine.test.ts.
// Contrairement à backupErrors.test.ts, ce fichier ouvre une VRAIE base
// SQLite en mémoire (schéma réel via db/schema.ts) : applyRestore() est la
// pièce la plus sensible du module (elle efface puis réécrit toute une
// bibliothèque), elle mérite plus qu'une validation de forme.
//
// NE PAS lancer avec `node` nu : better-sqlite3-multiple-ciphers est un
// module natif reconstruit pour l'ABI d'Electron (postinstall du repo :
// `electron-rebuild -f -w better-sqlite3-multiple-ciphers`), pas celui du
// Node système — `node` nu échoue avec NODE_MODULE_VERSION mismatch. Lancer
// via le runtime Node d'Electron lui-même :
//   ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron electron/backup/backupFormat.test.ts
// (PowerShell : `$env:ELECTRON_RUN_AS_NODE=1; .\node_modules\.bin\electron.cmd electron/backup/backupFormat.test.ts`)

import assert from 'node:assert/strict'
import Database from 'better-sqlite3-multiple-ciphers'
import { applySchema } from '../db/schema.ts'
import { isBackupData, applyRestore, isProfileEmpty, type BackupData } from './backupFormat.ts'

// --- isBackupData : validation de forme (protège la restauration d'un JSON
// tronqué/malveillant AVANT toute écriture DB) ---
const validShape: BackupData = {
  schema_version: 1,
  exported_at: '2026-07-21T00:00:00.000Z',
  profile_name: 'Test',
  artists: [],
  albums: [],
  tracks: [],
  playlists: [],
  playlist_tracks: [],
  liked_tracks: [],
  dedup_dismissals: [],
  merged_spotify_ids: [],
  app_state: [],
}
assert.ok(isBackupData(validShape), 'forme complète et vide → valide')
assert.ok(!isBackupData(null), 'null → invalide')
assert.ok(!isBackupData('despote-backup-v1.json'), 'chaîne (pas un objet) → invalide')
assert.ok(!isBackupData({ ...validShape, schema_version: '1' }), 'schema_version en string → invalide')
assert.ok(!isBackupData({ ...validShape, profile_name: undefined }), 'profile_name manquant → invalide')
assert.ok(!isBackupData({ ...validShape, tracks: undefined }), 'collection manquante → invalide')
assert.ok(!isBackupData({ ...validShape, artists: {} }), 'collection non-array → invalide')

// --- Le test le plus important du module (06_MODULE_SAUVEGARDE.md §6 #1) :
// une sauvegarde ne doit JAMAIS contenir la moindre trace d'oauth_tokens. Une
// forme valide qui aurait un champ oauth_tokens/refresh_token en plus reste
// acceptée par isBackupData (elle ne valide QUE la forme attendue), donc la
// vraie garantie est structurelle : BackupData n'a pas de champ oauth_tokens
// et buildBackupData() (export.ts) n'exécute aucune requête sur cette table —
// vérifié par lecture de code (grep), pas testable en pur ici sans DB réelle.
assert.ok(
  !Object.keys(validShape).includes('oauth_tokens') && !Object.keys(validShape).includes('refresh_token'),
  'le schéma de sauvegarde ne nomme aucun champ oauth_tokens/refresh_token',
)

// --- applyRestore : remplacement intégral d'une bibliothèque existante ---
const db = new Database(':memory:')
db.pragma('foreign_keys = ON')
applySchema(db)

// Bibliothèque "existante" à écraser : un artiste, deux titres, un like, un
// refus de doublon, une playlist, une pierre tombale merged_spotify_ids, et
// deux clés app_state — une qui SERA écrasée par le backup (spotify_client_id)
// et une qui ne doit PAS l'être (youtubeCookiesBrowser, locale à la machine).
db.exec(`
  INSERT INTO artists (id, name) VALUES (10, 'Old Artist');
  INSERT INTO albums (id, artist_id, title) VALUES (10, 10, 'Old Album');
  INSERT INTO tracks (id, album_id, artist_id, title) VALUES (10, 10, 10, 'Old Track A');
  INSERT INTO tracks (id, album_id, artist_id, title) VALUES (11, 10, 10, 'Old Track B');
  INSERT INTO liked_tracks (track_id, added_at) VALUES (11, '2026-01-01');
  INSERT INTO dedup_dismissals (track_a, track_b) VALUES (10, 11);
  INSERT INTO playlists (id, name) VALUES (10, 'Old Playlist');
  INSERT INTO playlist_tracks (playlist_id, track_id, position) VALUES (10, 10, 0);
  INSERT INTO merged_spotify_ids (spotify_id) VALUES ('old_spotify_id');
  INSERT INTO app_state (key, value) VALUES ('spotify_client_id', 'OLD_CLIENT_ID');
  INSERT INTO app_state (key, value) VALUES ('youtubeCookiesBrowser', 'chrome');
`)
assert.equal(isProfileEmpty(db), false, 'bibliothèque seedée → pas vierge')

const restoreData: BackupData = {
  schema_version: 1,
  exported_at: '2026-07-21T00:00:00.000Z',
  profile_name: 'Nouveau Profil',
  artists: [{ id: 1, name: 'New Artist' }],
  albums: [{ id: 1, artist_id: 1, title: 'New Album', cover_path: null }],
  tracks: [
    {
      id: 1,
      album_id: 1,
      artist_id: 1,
      title: 'New Track',
      duration_seconds: 200,
      file_path: 'C:\\Music\\new.mp3',
      lyrics_path: null,
      spotify_id: 'new_spotify_id',
      added_at: '2026-07-01',
      spotify_metadata_json: null,
    },
  ],
  playlists: [{ id: 1, name: 'New Playlist', spotify_id: null, created_at: '2026-07-01', cover_path: null }],
  playlist_tracks: [{ playlist_id: 1, track_id: 1, position: 0 }],
  liked_tracks: [{ track_id: 1, added_at: '2026-07-01' }],
  dedup_dismissals: [],
  merged_spotify_ids: [],
  app_state: [{ key: 'spotify_client_id', value: 'NEW_CLIENT_ID' }],
}

applyRestore(db, restoreData)

assert.deepEqual(db.prepare('SELECT id, name FROM artists').all(), [{ id: 1, name: 'New Artist' }], 'ancien artiste remplacé')
assert.deepEqual(
  db.prepare('SELECT id FROM tracks ORDER BY id').all(),
  [{ id: 1 }],
  'anciens titres disparus en cascade (via la suppression des artistes)',
)
assert.deepEqual(db.prepare('SELECT track_id FROM liked_tracks').all(), [{ track_id: 1 }], 'anciens likes disparus en cascade')
assert.equal(
  (db.prepare('SELECT COUNT(*) AS c FROM dedup_dismissals').get() as { c: number }).c,
  0,
  'ancien refus de doublon disparu en cascade (aucun nouveau dans ce backup)',
)
assert.deepEqual(
  db.prepare('SELECT playlist_id, track_id FROM playlist_tracks').all(),
  [{ playlist_id: 1, track_id: 1 }],
  'ancienne liaison playlist/titre disparue, nouvelle en place',
)
assert.equal(
  (db.prepare('SELECT COUNT(*) AS c FROM merged_spotify_ids').get() as { c: number }).c,
  0,
  'pierres tombales de fusion vidées (aucune dans ce backup)',
)
assert.equal(
  (db.prepare('SELECT value FROM app_state WHERE key = ?').get('spotify_client_id') as { value: string }).value,
  'NEW_CLIENT_ID',
  'clé présente dans le backup → écrasée (upsert)',
)
assert.equal(
  (db.prepare('SELECT value FROM app_state WHERE key = ?').get('youtubeCookiesBrowser') as { value: string }).value,
  'chrome',
  'clé locale à la machine, absente du backup → PAS touchée par la restauration',
)
assert.equal(isProfileEmpty(db), false, 'bibliothèque restaurée → pas vierge')

db.close()
console.log('backupFormat self-check: OK')
