// Partagé entre spotify/api.ts (endpoints Web API) et auth/spotifyAuth.ts
// (endpoint token) plutôt que dupliqué ou importé en croisé (ce qui créerait
// un cycle api.ts <-> spotifyAuth.ts) : les deux ont besoin du même seuil et
// de la même erreur typée pour distinguer "throttling normal, on patiente"
// de "blocage prolongé, on arrête tout proprement" (cf. leur usage respectif).
export const RATE_LIMIT_AUTO_RETRY_CEILING_SECONDS = 30

export class ExternalRateLimitedError extends Error {
  constructor(public readonly retryAfterSeconds: number) {
    super(`Limite de débit Spotify atteinte (réessaie dans ${Math.ceil(retryAfterSeconds / 60)} min).`)
    this.name = 'ExternalRateLimitedError'
  }
}
