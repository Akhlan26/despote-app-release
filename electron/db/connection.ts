import Database from 'better-sqlite3-multiple-ciphers'
import path from 'node:path'
import fs from 'node:fs'
import { getOrCreateEncryptionKey } from './encryptionKey'
import { applySchema } from './schema'
import { runMigrations, MigrationFailedError } from './migrations'
import { getProfileDbPath } from '../profiles/profileStore'
import { getActiveProfile } from '../profiles/activeProfile'
import { logError } from '../lib/errorLog'

// Ouverture de la base rejetée par SQLite avec SQLITE_NOTADB. Deux causes
// possibles, INDISTINGUABLES au niveau better-sqlite3 (vérifié
// empiriquement : clé fausse ET fichier réellement corrompu produisent le
// même `SqliteError { code: 'SQLITE_NOTADB', message: 'file is not a
// database' }`) :
//   1. la clé lue avec succès dans le trousseau ne correspond pas à CETTE
//      base (entrée Credential Manager corrompue, désync entre profils) —
//      SQLCipher déchiffre en octets illisibles qui échouent le contrôle
//      d'en-tête, exactement comme un fichier non-SQLite ;
//   2. le fichier .db est réellement endommagé.
// On ne peut donc PAS affirmer laquelle — le message utilisateur
// (ProfilePicker.tsx) reste honnête sur l'ambiguïté plutôt que de pointer une
// seule cause. Distinct d'EncryptionKeyUnavailableError, qui couvre l'échec
// d'ACCÈS au trousseau (getPassword/setPassword lève), pas une clé lue avec
// succès mais fausse.
export class DatabaseKeyOrCorruptionError extends Error {
  constructor(cause: unknown) {
    super(
      "Impossible d'ouvrir la base de ce profil : la clé du trousseau ne correspond pas à cette base, ou le fichier est endommagé.",
      { cause },
    )
    this.name = 'DatabaseKeyOrCorruptionError'
  }
}

// Une seule instance ouverte à la fois — mais PAS forcément une seule par
// process : changer de profil (cf. profiles:switchProfile dans main.ts) ferme
// cette instance (closeDb) et laisse getDb() en rouvrir une nouvelle sur la
// base du profil suivant, sans jamais redémarrer le process. D'où le besoin
// de closeDb() ci-dessous, absent tant que le seul moyen de changer de
// profil était de relancer toute l'app.
let db: Database.Database | null = null

// La clé est interpolée directement dans un PRAGMA (SQLite n'accepte pas de
// paramètre lié pour un PRAGMA) : on valide donc son format en amont plutôt
// que de faire confiance aveuglément à ce que renvoie le Credential Manager.
// Ça ferme le seul scénario où un attaquant ayant déjà compromis le
// Credential Manager de la session Windows (donc déjà un accès très
// privilégié) pourrait injecter autre chose qu'une clé hex dans le PRAGMA.
const HEX_KEY_PATTERN = /^[0-9a-f]{64}$/

function assertValidKey(key: string): string {
  if (!HEX_KEY_PATTERN.test(key)) {
    throw new Error('Clé de chiffrement SQLCipher invalide (format hex 64 caractères attendu).')
  }
  return key
}

export function getDb(): Database.Database {
  if (db) return db

  const dbPath = getProfileDbPath(getActiveProfile().id)
  fs.mkdirSync(path.dirname(dbPath), { recursive: true })
  const key = assertValidKey(getOrCreateEncryptionKey())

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
  // silencieusement des données illisibles plus tard. On ferme l'instance
  // avant de relancer : sans ça, un handle SQLite ouvert (donc un verrou
  // fichier sous Windows) fuiterait à chaque échec, et le "Réessayer" de
  // l'UI rouvrirait une nouvelle connexion par-dessus le verrou orphelin.
  try {
    instance.exec('SELECT count(*) FROM sqlite_master')
  } catch (err) {
    instance.close()
    if (err instanceof Error && (err as { code?: string }).code === 'SQLITE_NOTADB') {
      const wrapped = new DatabaseKeyOrCorruptionError(err)
      logError('handled', wrapped)
      throw wrapped
    }
    throw err
  }

  applySchema(instance)

  // Même raisonnement que le catch SQLITE_NOTADB ci-dessus : fermer
  // l'instance avant de relancer, sinon un handle ouvert (verrou fichier
  // Windows) fuiterait à chaque échec et le "Réessayer" de l'UI
  // (ActivationErrorScreen, reason 'migration-failed') rouvrirait par-dessus
  // un verrou orphelin.
  try {
    runMigrations(instance)
  } catch (err) {
    instance.close()
    if (err instanceof MigrationFailedError) logError('handled', err)
    throw err
  }

  db = instance
  return db
}

// Ferme proprement la base du profil actif avant de basculer vers un autre
// profil (cf. profiles:switchProfile dans main.ts) — sans ça, le prochain
// getDb() renverrait encore l'ancienne connexion (SQLite pointant vers la
// base du MAUVAIS profil) au lieu d'en ouvrir une nouvelle sur la bonne.
// Ne fait rien si aucune base n'est ouverte (ex. juste après le lancement,
// avant qu'un premier profil n'ait été activé).
export function closeDb(): void {
  if (db) {
    db.close()
    db = null
  }
}
