import { Entry } from '@napi-rs/keyring'
import { randomBytes } from 'node:crypto'

const SERVICE = 'DespoteHiFi'
const ACCOUNT = 'sqlcipher-db-key'

// La clé de chiffrement SQLCipher ne doit jamais être codée en dur ni écrite
// sur disque en clair : elle vit uniquement dans le Gestionnaire
// d'identifiants Windows (Credential Manager), via l'API DPAPI exposée par
// keyring-rs. Un attaquant qui copie juste le fichier .db (ou tout le
// dossier userData) sans accès à la session Windows de l'utilisateur ne
// peut donc rien en tirer.
export function getOrCreateEncryptionKey(): string {
  const entry = new Entry(SERVICE, ACCOUNT)

  const existing = entry.getPassword()
  if (existing) return existing

  // Aucune clé existante : première exécution, on en génère une nouvelle.
  const key = randomBytes(32).toString('hex')
  entry.setPassword(key)
  return key
}
