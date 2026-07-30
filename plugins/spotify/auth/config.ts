import { getDb } from '../../../electron/db/connection'

// Le Client ID Spotify n'est pas un secret au sens propre pour un flow PKCE
// public client (RFC 7636) : Spotify part du principe qu'une app desktop ne
// peut garder aucun secret confidentiel, d'où PKCE. Ce qui protège le flow,
// ce n'est pas la confidentialité du Client ID mais le code_verifier PKCE
// (généré aléatoirement à chaque connexion), le serveur de callback qui
// n'écoute que sur 127.0.0.1, et le contrôle du `state` anti-CSRF — voir
// CLAUDE.md ("Assistant premier lancement — Bring Your Own Client ID") pour
// le raisonnement complet. Il peut donc être stocké en clair, sans
// safeStorage.
//
// Stocké dans app_state (table clé/valeur générique existante, cf.
// db/schema.ts et library/appState.ts) plutôt qu'une nouvelle table : chaque
// ami qui reçoit une copie de l'app crée sa propre app Spotify Developer et
// colle son propre Client ID via le wizard (OnboardingWizard.tsx), au lieu
// de dépendre d'un fichier .env qu'un utilisateur non technique ne peut pas
// éditer.
const CLIENT_ID_STATE_KEY = 'plugin_config:spotify:clientId'

export function getStoredSpotifyClientId(): string | null {
  const row = getDb().prepare('SELECT value FROM app_state WHERE key = ?').get(CLIENT_ID_STATE_KEY) as
    | { value: string }
    | undefined
  return row?.value || null
}

export function setStoredSpotifyClientId(clientId: string): void {
  getDb()
    .prepare(
      `INSERT INTO app_state (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    )
    .run(CLIENT_ID_STATE_KEY, clientId.trim())
}

// Fonction (pas une constante figée à l'import) : la DB n'est ouverte qu'à la
// première utilisation (getDb() est paresseux), donc lire à la demande plutôt
// qu'une fois au chargement du module évite toute dépendance à l'ordre
// d'initialisation. Repli sur `.env` (chargé par main.ts via
// `process.loadEnvFile()`) : garde la config de développement actuelle
// fonctionnelle sans régression, pour un usage sans passer par le wizard.
export function getSpotifyClientId(): string {
  return getStoredSpotifyClientId() ?? process.env.SPOTIFY_CLIENT_ID ?? ''
}

// Un vrai Client ID Spotify est une chaîne hexadécimale de 32 caractères.
// Vérification de format uniquement (pas d'appel réseau) : sert à détecter
// une faute de copier-coller (espace en trop, ID tronqué, mauvaise valeur
// collée) avant de lancer le vrai flow OAuth, pas à authentifier quoi que ce
// soit — voir CLAUDE.md pour pourquoi un Client ID qui n'appartient pas à
// l'utilisateur ne pose de toute façon aucun risque de sécurité au-delà d'un
// message d'erreur Spotify.
const CLIENT_ID_FORMAT = /^[0-9a-f]{32}$/i

export interface ClientIdValidation {
  valid: boolean
  message?: string
}

export function validateClientIdFormat(raw: string): ClientIdValidation {
  const trimmed = raw.trim()
  if (trimmed.length === 0) {
    return { valid: false, message: 'Le champ est vide.' }
  }
  if (!CLIENT_ID_FORMAT.test(trimmed)) {
    return {
      valid: false,
      message: "Ça ne ressemble pas à un Client ID Spotify valide — vérifiez que vous avez bien tout copié.",
    }
  }
  return { valid: true }
}

// Port fixe obligatoire : Spotify exige une correspondance exacte avec l'URI
// de redirection enregistrée dans le dashboard développeur, port inclus — pas
// de port dynamique possible.
export const REDIRECT_PORT = 42813
export const REDIRECT_URI = `http://127.0.0.1:${REDIRECT_PORT}/callback`

// Scopes minimaux pour la Phase 1 : lecture des playlists (y compris
// collaboratives) et des titres likés. Rien en écriture.
export const SPOTIFY_SCOPES = [
  'playlist-read-private',
  'playlist-read-collaborative',
  'user-library-read',
].join(' ')
