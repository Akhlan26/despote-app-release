import { randomBytes } from 'node:crypto'
import { getProfileKeyringEntry } from '../profiles/profileStore'
import { getActiveProfile } from '../profiles/activeProfile'

// La clé de chiffrement SQLCipher ne doit jamais être codée en dur ni écrite
// sur disque en clair : elle vit uniquement dans le Gestionnaire
// d'identifiants Windows (Credential Manager), via l'API DPAPI exposée par
// keyring-rs. Un attaquant qui copie juste le fichier .db (ou tout le
// dossier userData) sans accès à la session Windows de l'utilisateur ne
// peut donc rien en tirer.
//
// Une entrée Credential Manager PAR PROFIL (cf. profileStore.ts::
// getProfileKeyringEntry) : la base d'un profil reste illisible même par un
// autre profil actif dans la même session Windows, pas seulement par un
// attaquant externe — c'est exactement l'isolation demandée pour un usage
// multi-personnes sur une même session.
export function getOrCreateEncryptionKey(): string {
  const entry = getProfileKeyringEntry(getActiveProfile().id)

  const existing = entry.getPassword()
  if (existing) return existing

  // Aucune clé existante : première exécution de ce profil, on en génère une nouvelle.
  const key = randomBytes(32).toString('hex')
  entry.setPassword(key)
  return key
}
