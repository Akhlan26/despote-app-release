import Database from 'better-sqlite3-multiple-ciphers'
import path from 'node:path'
import { app } from 'electron'
import { getOrCreateEncryptionKey } from './encryptionKey'
import { applySchema } from './schema'

let db: Database.Database | null = null

export function getDb(): Database.Database {
  if (db) return db

  const dbPath = path.join(app.getPath('userData'), 'despote.db')
  const key = getOrCreateEncryptionKey()

  const instance = new Database(dbPath)
  // Chiffrement au repos de tout le fichier (SQLCipher), pas seulement des
  // colonnes sensibles : la clé ne quitte jamais le main process et n'est
  // dérivée qu'à partir du Gestionnaire d'identifiants Windows, jamais codée
  // en dur ni stockée à côté du fichier .db.
  instance.pragma("cipher='sqlcipher'")
  instance.pragma(`key="x'${key}'"`)
  instance.pragma('journal_mode = WAL')
  instance.pragma('foreign_keys = ON')

  // Si la clé est incorrecte (ex. Credential Manager corrompu/vidé alors que
  // le fichier .db existe déjà), SQLCipher échoue ici plutôt que de renvoyer
  // silencieusement des données illisibles plus tard.
  instance.exec('SELECT count(*) FROM sqlite_master')

  applySchema(instance)

  db = instance
  return db
}
