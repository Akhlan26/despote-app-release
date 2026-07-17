import { shell } from 'electron'
import { getSpotifyClientId, REDIRECT_URI, SPOTIFY_SCOPES } from './config'
import { generateCodeVerifier, generateCodeChallenge, generateState } from './pkce'
import { waitForOAuthCallback } from './callbackServer'
import { saveRefreshToken, getRefreshToken, clearRefreshToken } from './tokenStore'
import { SpotifyRateLimitedError, RATE_LIMIT_AUTO_RETRY_CEILING_SECONDS } from '../spotify/rateLimitError'

const TOKEN_ENDPOINT = 'https://accounts.spotify.com/api/token'
const AUTHORIZE_ENDPOINT = 'https://accounts.spotify.com/authorize'

interface TokenResponse {
  access_token: string
  token_type: string
  expires_in: number
  refresh_token?: string
  scope: string
}

// L'access token ne vit qu'en mémoire du main process, jamais persisté ni
// exposé au renderer : il expire de toute façon en ~1h, contrairement au
// refresh token qui est la seule valeur qu'on stocke durablement.
let accessToken: string | null = null
let accessTokenExpiresAt = 0

export function isConfigured(): boolean {
  return getSpotifyClientId().length > 0
}

export function isConnected(): boolean {
  return getRefreshToken() !== null
}

export async function login(): Promise<void> {
  if (!isConfigured()) {
    throw new Error(
      "Aucun Client ID Spotify configuré — passez par l'assistant de connexion (Réglages → Modifier ma clé Spotify).",
    )
  }

  const codeVerifier = generateCodeVerifier()
  const codeChallenge = generateCodeChallenge(codeVerifier)
  const state = generateState()

  const authUrl = new URL(AUTHORIZE_ENDPOINT)
  authUrl.searchParams.set('client_id', getSpotifyClientId())
  authUrl.searchParams.set('response_type', 'code')
  authUrl.searchParams.set('redirect_uri', REDIRECT_URI)
  authUrl.searchParams.set('code_challenge_method', 'S256')
  authUrl.searchParams.set('code_challenge', codeChallenge)
  authUrl.searchParams.set('state', state)
  authUrl.searchParams.set('scope', SPOTIFY_SCOPES)

  const callbackPromise = waitForOAuthCallback(state)

  // Navigateur système, pas une BrowserWindow embarquée : l'utilisateur saisit
  // ses identifiants Spotify sur la vraie page Spotify, jamais dans une
  // fenêtre contrôlée par notre app.
  await shell.openExternal(authUrl.toString())

  const { code, state: returnedState } = await callbackPromise

  if (returnedState !== state) {
    throw new Error('État OAuth invalide (possible tentative de CSRF) — connexion annulée.')
  }

  const tokens = await exchangeCodeForTokens(code, codeVerifier)
  applyTokenResponse(tokens)
}

export function logout(): void {
  accessToken = null
  accessTokenExpiresAt = 0
  clearRefreshToken()
}

// Distincte de logout() : lors d'un changement de profil (cf.
// profiles:switchProfile dans main.ts), on veut vider le cache d'access
// token EN MÉMOIRE (il appartient à l'ancien profil, jamais valable pour le
// suivant) SANS toucher au refresh token stocké en base — clearRefreshToken()
// le supprimerait purement et simplement, forçant l'ancien profil à se
// reconnecter à Spotify au prochain lancement, ce que logout() fait
// volontairement mais qu'un simple changement de profil ne doit jamais faire.
export function resetAuthCache(): void {
  accessToken = null
  accessTokenExpiresAt = 0
  refreshInFlight = null
}

// Partagée entre tous les appelants concurrents (3 workers de téléchargement
// en parallèle) : sans ça, si le token expire pendant que plusieurs
// téléchargements sont en cours, chacun détecte l'expiration au même instant
// et déclenche son propre refresh — 3 appels réseau redondants vers
// l'endpoint token au lieu d'un seul. Le premier appelant lance le refresh,
// les suivants attendent la même promesse au lieu d'en démarrer une autre.
let refreshInFlight: Promise<string> | null = null

// À utiliser par les futurs appels à l'API Spotify (étape 3+) : renvoie un
// access token valide, en le rafraîchissant si besoin via le refresh token
// stocké en base.
export async function getValidAccessToken(): Promise<string> {
  if (accessToken && Date.now() < accessTokenExpiresAt) {
    return accessToken
  }

  if (refreshInFlight) {
    return refreshInFlight
  }

  const refreshToken = getRefreshToken()
  if (!refreshToken) {
    throw new Error('Non connecté à Spotify.')
  }

  refreshInFlight = (async () => {
    try {
      const tokens = await refreshAccessToken(refreshToken)
      applyTokenResponse(tokens)
      return accessToken as string
    } finally {
      refreshInFlight = null
    }
  })()

  return refreshInFlight
}

async function exchangeCodeForTokens(code: string, codeVerifier: string): Promise<TokenResponse> {
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: REDIRECT_URI,
    client_id: getSpotifyClientId(),
    code_verifier: codeVerifier,
  })

  return postToken(body)
}

async function refreshAccessToken(refreshToken: string): Promise<TokenResponse> {
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
    client_id: getSpotifyClientId(),
  })

  return postToken(body)
}

// Même traitement que spotify/api.ts pour l'API Web : un 429 court est un
// throttling normal (on patiente et on retente), un 429 avec un Retry-After
// long est un blocage systémique — sans cette distinction, un refresh
// rate-limité consommait une tentative de téléchargement normale au lieu de
// déclencher la pause propre déjà câblée pour le reste de l'API Spotify.
async function postToken(body: URLSearchParams): Promise<TokenResponse> {
  for (;;) {
    const response = await fetch(TOKEN_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    })

    if (response.status === 429) {
      const retryAfterSeconds = Number(response.headers.get('Retry-After') ?? '1')
      if (retryAfterSeconds > RATE_LIMIT_AUTO_RETRY_CEILING_SECONDS) {
        throw new SpotifyRateLimitedError(retryAfterSeconds)
      }
      await new Promise((resolve) => setTimeout(resolve, (retryAfterSeconds + 1) * 1000))
      continue
    }

    if (!response.ok) {
      throw new Error(`Échec de l'échange de token Spotify (HTTP ${response.status}).`)
    }

    return (await response.json()) as TokenResponse
  }
}

function applyTokenResponse(tokens: TokenResponse): void {
  accessToken = tokens.access_token
  // Marge de 60s pour éviter d'utiliser un token qui expire pile pendant l'appel suivant.
  accessTokenExpiresAt = Date.now() + (tokens.expires_in - 60) * 1000

  // Spotify ne renvoie pas toujours un nouveau refresh_token (rotation
  // optionnelle) : dans ce cas on garde celui déjà stocké en base.
  if (tokens.refresh_token) {
    saveRefreshToken(tokens.refresh_token)
  }
}
