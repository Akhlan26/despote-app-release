import { randomBytes } from 'node:crypto'
import { getProfileKeyringEntry } from '../profiles/profileStore'
import { getActiveProfile } from '../profiles/activeProfile'
import { logError } from '../lib/errorLog'

// Distincte des autres échecs DB (SqliteError, clé au mauvais format...) :
// le renderer (electron/main.ts::profiles:activate) doit pouvoir proposer un
// "Réessayer" spécifique à CE cas précis (panne Credential Manager/DPAPI,
// potentiellement transitoire), sans jamais confondre ça avec un fichier
// .db corrompu ou un mauvais code. Le message ne traverse pas l'IPC tel
// quel (Electron ne sérialise que .message d'une Error, cf. le
// raisonnement déjà appliqué à profiles:activate/lockedForSeconds) — c'est
// un simple discriminant "instanceof" côté main process ; le texte affiché
// à l'utilisateur est écrit dans l'UI (ProfilePicker.tsx), pas dérivé de ce
// message.
export class EncryptionKeyUnavailableError extends Error {
  constructor(cause: unknown) {
    super(
      "Impossible d'accéder au trousseau Windows (Gestionnaire d'identifiants) pour lire ou créer la clé de chiffrement de la base.",
      { cause },
    )
    this.name = 'EncryptionKeyUnavailableError'
  }
}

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

  // "Pas encore de clé" (NoEntry) revient `null` sans lever — vérifié dans
  // node_modules/@napi-rs/keyring/index.d.ts:124 (`getPassword(): string |
  // null`) : une exception ici est donc toujours un vrai échec du trousseau
  // (Ambiguous, panne de plateforme...), jamais le premier lancement normal
  // d'un profil neuf. On journalise le détail natif (utile en diagnostic,
  // cf. "Voir les logs d'erreurs" dans Réglages) sans l'exposer tel quel à
  // l'utilisateur, et on relance un type distinct plutôt que l'erreur brute.
  let existing: string | null
  try {
    existing = entry.getPassword()
  } catch (err) {
    const wrapped = new EncryptionKeyUnavailableError(err)
    logError('handled', wrapped)
    throw wrapped
  }
  if (existing) return existing

  // Aucune clé existante : première exécution de ce profil, on en génère une
  // nouvelle. Si getPassword() ci-dessus avait levé, on ne serait jamais
  // arrivé jusqu'ici (l'exception interrompt la fonction avant ce point) —
  // donc aucun risque d'écraser une clé existante mais temporairement
  // inaccessible : soit on l'a lue avec succès (retournée plus haut), soit
  // on n'a jamais dépassé le catch.
  const key = randomBytes(32).toString('hex')
  try {
    entry.setPassword(key)
  } catch (err) {
    const wrapped = new EncryptionKeyUnavailableError(err)
    logError('handled', wrapped)
    throw wrapped
  }
  return key
}
