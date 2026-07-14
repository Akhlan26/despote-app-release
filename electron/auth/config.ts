// Le Client ID Spotify n'est pas un secret au sens propre pour un flow PKCE
// public client (RFC 7636) : Spotify part du principe qu'une app desktop ne
// peut garder aucun secret confidentiel, d'où PKCE. Il vit quand même hors du
// code source (fichier .env non versionné) plutôt que codé en dur, par
// hygiène générale et pour ne pas avoir à changer le code si l'app Spotify
// est recréée.
//
// Fonction (pas une constante figée à l'import) : `.env` est chargé par
// main.ts via `process.loadEnvFile()` avant que ce module ne soit utilisé,
// mais après que les imports ES aient été résolus — lire `process.env`
// paresseusement évite toute dépendance à l'ordre d'exécution.
export function getSpotifyClientId(): string {
  return process.env.SPOTIFY_CLIENT_ID ?? ''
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
