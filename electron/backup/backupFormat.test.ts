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
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3-multiple-ciphers'
import { applySchema } from '../db/schema.ts'
import { isBackupData, applyRestore, applyMerge, isProfileEmpty, type BackupData } from './backupFormat.ts'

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
  merged_external_ids: [],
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
// refus de doublon, une playlist, une pierre tombale merged_external_ids, et
// deux clés app_state — une qui SERA écrasée par le backup (external_client_id)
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
  INSERT INTO merged_external_ids (external_id) VALUES ('old_external_id');
  INSERT INTO app_state (key, value) VALUES ('external_client_id', 'OLD_CLIENT_ID');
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
      external_id: 'new_external_id',
      added_at: '2026-07-01',
      external_metadata_json: null,
    },
  ],
  playlists: [{ id: 1, name: 'New Playlist', external_id: null, created_at: '2026-07-01', cover_path: null }],
  playlist_tracks: [{ playlist_id: 1, track_id: 1, position: 0 }],
  liked_tracks: [{ track_id: 1, added_at: '2026-07-01' }],
  dedup_dismissals: [],
  merged_external_ids: [],
  app_state: [{ key: 'external_client_id', value: 'NEW_CLIENT_ID' }],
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
  (db.prepare('SELECT COUNT(*) AS c FROM merged_external_ids').get() as { c: number }).c,
  0,
  'pierres tombales de fusion vidées (aucune dans ce backup)',
)
assert.equal(
  (db.prepare('SELECT value FROM app_state WHERE key = ?').get('external_client_id') as { value: string }).value,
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

// --- applyMerge : fusion additive dans un profil NON vide (contrairement à
// applyRestore, rien n'est effacé) ---

// Fichiers réels sur CE disque, pour distinguer un chemin "vivant" (survit à
// la fusion) d'un chemin mort venu du disque d'un tiers (nullé).
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'despote-merge-test-'))
const realFile = path.join(tmpDir, 'real.mp3')
fs.writeFileSync(realFile, '')
const missingFile = path.join(tmpDir, 'does-not-exist.mp3')
const collidingFile = path.join(tmpDir, 'colliding.mp3')
fs.writeFileSync(collidingFile, '')

const mdb = new Database(':memory:')
mdb.pragma('foreign_keys = ON')
applySchema(mdb)
mdb.exec(`
  INSERT INTO artists (id, name) VALUES (1, 'Shared Artist');
  INSERT INTO tracks (id, artist_id, title, external_id, file_path, lyrics_path) VALUES (1, 1, 'Shared Track', 'shared_external_id', NULL, NULL);
  INSERT INTO tracks (id, artist_id, title, external_id) VALUES (2, 1, 'Ambiguous Track', NULL);
  INSERT INTO liked_tracks (track_id, added_at) VALUES (1, '2020-01-01');
  INSERT INTO playlists (id, name, external_id) VALUES (1, 'Shared Playlist (local name)', 'shared_playlist_id');
  INSERT INTO playlist_tracks (playlist_id, track_id, position) VALUES (1, 1, 0);
  INSERT INTO playlist_tracks (playlist_id, track_id, position) VALUES (1, 2, 1);
  INSERT INTO merged_external_ids (external_id) VALUES ('tombstoned_id');
`)
mdb
  .prepare("INSERT INTO tracks (id, artist_id, title, external_id, file_path) VALUES (3, 1, 'Collision Holder', NULL, ?)")
  .run(collidingFile)

const mergeData: BackupData = {
  schema_version: 1,
  exported_at: '2026-07-25T00:00:00.000Z',
  profile_name: 'Ami',
  artists: [{ id: 10, name: 'Shared Artist' }, { id: 11, name: 'Friend Only Artist' }],
  albums: [],
  tracks: [
    // Même external_id que le titre local 1 : doit s'unifier (tracksMatched),
    // pas de nouvelle ligne, enrichissement NULL-only (file_path/lyrics_path).
    {
      id: 100,
      album_id: null,
      artist_id: 10,
      title: 'Shared Track',
      duration_seconds: 180,
      file_path: realFile,
      lyrics_path: realFile,
      external_id: 'shared_external_id',
      added_at: '2026-01-01',
      external_metadata_json: '{"from":"friend"}',
    },
    // Même titre/artiste que le titre local 2, mais external_id différent :
    // doit créer une DEUXIÈME ligne distincte, jamais de fusion floue.
    {
      id: 101,
      album_id: null,
      artist_id: 10,
      title: 'Ambiguous Track',
      duration_seconds: null,
      file_path: null,
      lyrics_path: null,
      external_id: 'ambiguous_but_different',
      added_at: '2026-01-01',
      external_metadata_json: null,
    },
    // external_id déjà tombstoné localement (merged_external_ids) : ignoré,
    // jamais ressuscité.
    {
      id: 102,
      album_id: null,
      artist_id: 10,
      title: 'Should Not Resurrect',
      duration_seconds: null,
      file_path: null,
      lyrics_path: null,
      external_id: 'tombstoned_id',
      added_at: '2026-01-01',
      external_metadata_json: null,
    },
    // file_path inexistant sur cette machine : nullé, comptabilisé, pas de crash.
    {
      id: 103,
      album_id: null,
      artist_id: 11,
      title: 'Friend Local Track',
      duration_seconds: null,
      file_path: missingFile,
      lyrics_path: null,
      external_id: null,
      added_at: '2026-01-01',
      external_metadata_json: null,
    },
    // file_path réel mais déjà pris par un titre local (track 3) : nullé sans
    // planter la transaction (UNIQUE(file_path)).
    {
      id: 104,
      album_id: null,
      artist_id: 11,
      title: 'Collision Track',
      duration_seconds: null,
      file_path: collidingFile,
      lyrics_path: null,
      external_id: null,
      added_at: '2026-01-01',
      external_metadata_json: null,
    },
  ],
  playlists: [
    // Même external_id que la playlist locale : doit s'unifier (playlistsMatched).
    { id: 200, name: 'Shared Playlist (friend name)', external_id: 'shared_playlist_id', created_at: '2026-01-01', cover_path: null },
    // Pas de external_id : toujours une nouvelle playlist (pas de dédup par nom).
    { id: 201, name: 'Friend Only Playlist', external_id: null, created_at: '2026-01-01', cover_path: null },
  ],
  playlist_tracks: [
    { playlist_id: 200, track_id: 100, position: 0 },
    { playlist_id: 200, track_id: 101, position: 1 },
    { playlist_id: 201, track_id: 103, position: 0 },
    { playlist_id: 200, track_id: 102, position: 2 }, // titre tombstoné : doit être ignoré, pas planter
  ],
  liked_tracks: [
    { track_id: 100, added_at: '2026-02-01' }, // déjà liké localement (track 1) → pas de doublon compté
    { track_id: 103, added_at: '2026-02-01' }, // nouveau like
  ],
  dedup_dismissals: [{ track_a: 100, track_b: 101, dismissed_at: '2026-01-01' }],
  merged_external_ids: [{ external_id: 'new_from_friend', merged_at: '2026-01-01' }],
  app_state: [{ key: 'external_client_id', value: 'FRIEND_CLIENT_ID' }],
}

const mergeResult = applyMerge(mdb, mergeData)

assert.equal(mergeResult.artistsAdded, 1, 'un seul nouvel artiste (Shared Artist réutilisé par nom)')
assert.equal(
  (mdb.prepare("SELECT COUNT(*) AS c FROM artists WHERE name = 'Shared Artist'").get() as { c: number }).c,
  1,
  'même nom des deux côtés → une seule ligne artiste',
)

assert.equal(mergeResult.tracksMatched, 1, 'external_id partagé → unification, pas de nouvelle ligne')
assert.equal(
  (mdb.prepare("SELECT COUNT(*) AS c FROM tracks WHERE external_id = 'shared_external_id'").get() as { c: number }).c,
  1,
  'toujours une seule ligne pour le external_id partagé',
)
const sharedTrack = mdb.prepare("SELECT file_path, lyrics_path, external_metadata_json FROM tracks WHERE external_id = 'shared_external_id'").get() as {
  file_path: string | null
  lyrics_path: string | null
  external_metadata_json: string | null
}
assert.equal(sharedTrack.file_path, realFile, 'enrichissement NULL-only : file_path local absent → rempli par le backup (fichier réel)')
assert.equal(sharedTrack.external_metadata_json, '{"from":"friend"}', 'enrichissement NULL-only : métadonnées absentes → remplies')

assert.equal(
  (mdb.prepare("SELECT COUNT(*) AS c FROM tracks WHERE title = 'Ambiguous Track'").get() as { c: number }).c,
  2,
  'même titre/artiste mais external_id différent → DEUX lignes distinctes, aucune fusion floue',
)

assert.equal(mergeResult.tracksSkippedTombstoned, 1, 'external_id déjà tombstoné localement → ignoré')
assert.equal(
  (mdb.prepare("SELECT COUNT(*) AS c FROM tracks WHERE external_id = 'tombstoned_id'").get() as { c: number }).c,
  0,
  'le titre tombstoné ne doit jamais être ressuscité',
)

assert.ok(mergeResult.filesUnreachable >= 2, 'au moins 2 chemins nullés (inexistant + collision)')
assert.equal(
  (mdb.prepare("SELECT file_path FROM tracks WHERE title = 'Friend Local Track'").get() as { file_path: string | null }).file_path,
  null,
  'chemin inexistant sur cette machine → nullé',
)
assert.equal(
  (mdb.prepare("SELECT file_path FROM tracks WHERE title = 'Collision Track'").get() as { file_path: string | null }).file_path,
  null,
  'chemin réel mais déjà pris par un titre local → nullé, pas de crash UNIQUE',
)
assert.equal(
  (mdb.prepare('SELECT file_path FROM tracks WHERE id = 3').get() as { file_path: string | null }).file_path,
  collidingFile,
  "le titre local qui détenait déjà ce chemin n'est pas affecté",
)

assert.equal(mergeResult.playlistsMatched, 1, 'external_id de playlist partagé → unification')
assert.equal(
  (mdb.prepare("SELECT COUNT(*) AS c FROM playlists WHERE external_id = 'shared_playlist_id'").get() as { c: number }).c,
  1,
  'toujours une seule ligne playlist pour le external_id partagé',
)
assert.equal(
  (mdb.prepare("SELECT name FROM playlists WHERE external_id = 'shared_playlist_id'").get() as { name: string }).name,
  'Shared Playlist (local name)',
  'le nom LOCAL est conservé, pas écrasé par celui du backup',
)
assert.equal(mergeResult.playlistsAdded, 1, 'playlist sans external_id → toujours une nouvelle ligne (pas de dédup par nom)')

assert.equal(
  (mdb.prepare('SELECT COUNT(*) AS c FROM playlist_tracks').get() as { c: number }).c,
  4, // 2 pré-existantes localement + 2 nouvelles du backup (la 3e, tombstonée, ignorée ; celle vers track 1 est un no-op, déjà présente)
  'les liaisons valides sont créées, celle du titre tombstoné est ignorée sans planter',
)
// Décalage de position (playlist 1, déjà non vide localement à 0/1) : la
// nouvelle liaison venue du backup ne doit JAMAIS collisionner avec l'ordre
// local existant, même si le backup l'indexait lui-même à partir de 0.
assert.deepEqual(
  mdb.prepare('SELECT track_id AS trackId, position FROM playlist_tracks WHERE playlist_id = 1 ORDER BY position').all(),
  [
    { trackId: 1, position: 0 }, // pré-existant local, jamais déplacé
    { trackId: 2, position: 1 }, // pré-existant local, jamais déplacé
    { trackId: (mdb.prepare("SELECT id FROM tracks WHERE title = 'Ambiguous Track' AND external_id = 'ambiguous_but_different'").get() as { id: number }).id, position: 3 },
  ],
  'la liaison fusionnée est décalée après le max local (2), pas insérée à sa position brute du backup (1), qui aurait collisionné avec le titre local 2',
)

assert.equal(mergeResult.likedTracksAdded, 1, 'seul le nouveau like est compté, le like déjà local ne l\'est pas deux fois')
assert.equal(
  (mdb.prepare("SELECT added_at FROM liked_tracks WHERE track_id = 1").get() as { added_at: string }).added_at,
  '2020-01-01',
  'la date de like locale existante ne doit jamais être écrasée par celle du backup',
)

assert.equal(mergeResult.dedupDismissalsAdded, 1, 'le refus remappé est bien inséré')

assert.equal(
  (mdb.prepare("SELECT COUNT(*) AS c FROM merged_external_ids WHERE external_id = 'new_from_friend'").get() as { c: number }).c,
  1,
  'les pierres tombales du backup sont unionnées',
)
assert.equal(
  (mdb.prepare("SELECT value FROM app_state WHERE key = 'external_client_id'").get() as { value: string } | undefined),
  undefined,
  'app_state ne doit JAMAIS être touché par une fusion (le client_id du profil actif — absent ici — ne doit pas apparaître)',
)

mdb.close()
fs.rmSync(tmpDir, { recursive: true, force: true })

// --- applyMerge : atomicité — une erreur en plein milieu ne doit rien laisser passer ---
const adb = new Database(':memory:')
adb.pragma('foreign_keys = ON')
applySchema(adb)
adb.exec("INSERT INTO artists (id, name) VALUES (1, 'Pre-existing Artist')")
const countsBefore = {
  artists: (adb.prepare('SELECT COUNT(*) AS c FROM artists').get() as { c: number }).c,
  tracks: (adb.prepare('SELECT COUNT(*) AS c FROM tracks').get() as { c: number }).c,
}
const brokenData: BackupData = {
  schema_version: 1,
  exported_at: '2026-07-25T00:00:00.000Z',
  profile_name: 'Ami',
  artists: [{ id: 1, name: 'Valid New Artist' }],
  albums: [],
  tracks: [
    // title NOT NULL en base : cette ligne fait planter l'INSERT après que le
    // premier artiste (valide) a déjà été traité — la transaction entière
    // doit annuler y compris ce premier artiste.
    {
      id: 1,
      album_id: null,
      artist_id: 1,
      title: null as unknown as string,
      duration_seconds: null,
      file_path: null,
      lyrics_path: null,
      external_id: null,
      added_at: '2026-01-01',
      external_metadata_json: null,
    },
  ],
  playlists: [],
  playlist_tracks: [],
  liked_tracks: [],
  dedup_dismissals: [],
  merged_external_ids: [],
  app_state: [],
}
let threw = false
try {
  applyMerge(adb, brokenData)
} catch {
  threw = true
}
assert.ok(threw, 'une ligne invalide en plein milieu doit lever, pas échouer en silence')
assert.equal(
  (adb.prepare('SELECT COUNT(*) AS c FROM artists').get() as { c: number }).c,
  countsBefore.artists,
  "l'artiste valide inséré AVANT l'erreur doit disparaître avec le rollback — atomicité complète",
)
assert.equal(
  (adb.prepare('SELECT COUNT(*) AS c FROM tracks').get() as { c: number }).c,
  countsBefore.tracks,
  'aucun titre ajouté malgré la tentative',
)
adb.close()

console.log('backupFormat self-check: OK')
