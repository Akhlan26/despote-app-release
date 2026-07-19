// Traduit les erreurs techniques de téléchargement (stderr spotDL/yt-dlp,
// codes HTTP, erreurs réseau) en messages clairs pour l'utilisateur, avec un
// code catégorisant la cause — au lieu de dumps de stack trace en anglais
// technique dans le panneau "Échecs" (Réglages) et le détail par piste. Les
// messages déjà clairs (translateSpawnError, "Playlist introuvable.",
// SpotifyRateLimitedError...) ne matchent aucun pattern ci-dessous et
// ressortent donc inchangés (code 'other') — ce module ne fait qu'intercepter
// les cas où le message brut serait incompréhensible pour un non-développeur.
export type DownloadErrorCode =
  | 'youtube-not-found'
  | 'youtube-blocked'
  | 'spotify-rate-limited'
  | 'spotify-api'
  | 'network'
  | 'other'

export interface ClassifiedDownloadError {
  code: DownloadErrorCode
  message: string
}

const PATTERNS: [RegExp, DownloadErrorCode, string][] = [
  [
    /no results found for song|lookuperror/i,
    'youtube-not-found',
    'Introuvable sur YouTube — aucune correspondance fiable pour ce titre (probablement absent du catalogue, ou mal identifié).',
  ],
  [
    /sign in to confirm|http error 429|http error 403|too many requests/i,
    'youtube-blocked',
    "YouTube bloque temporairement les téléchargements (détection anti-robot) — réessaie plus tard, ou active un navigateur dans Réglages pour réduire les blocages.",
  ],
  [
    /erreur api spotify \(http/i,
    'spotify-api',
    "Erreur de l'API Spotify — réessaie plus tard.",
  ],
  [
    /econnreset|etimedout|enetunreach|enotfound|fetch failed/i,
    'network',
    'Connexion réseau interrompue pendant le téléchargement.',
  ],
]

export function classifyDownloadError(raw: string): ClassifiedDownloadError {
  if (raw.includes('Limite de débit Spotify')) return { code: 'spotify-rate-limited', message: raw }
  for (const [pattern, code, message] of PATTERNS) {
    if (pattern.test(raw)) return { code, message }
  }
  return { code: 'other', message: raw }
}
