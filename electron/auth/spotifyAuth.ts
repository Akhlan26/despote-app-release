import { shell } from 'electron'
import { getSpotifyClientId, REDIRECT_URI, SPOTIFY_SCOPES } from './config'
import { generateCodeVerifier, generateCodeChallenge, generateState } from './pkce'
import { waitForOAuthCallback } from './callbackServer'
import { saveRefreshToken, getRefreshToken, clearRefreshToken } from './tokenStore'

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
      'SPOTIFY_CLIENT_ID manquant dans .env — voir .env.example pour configurer une app Spotify Developer.',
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

  const callbackPromise = waitForOAuthCallback()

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

// À utiliser par les futurs appels à l'API Spotify (étape 3+) : renvoie un
// access token valide, en le rafraîchissant si besoin via le refresh token
// stocké en base.
export async function getValidAccessToken(): Promise<string> {
  if (accessToken && Date.now() < accessTokenExpiresAt) {
    return accessToken
  }

  const refreshToken = getRefreshToken()
  if (!refreshToken) {
    throw new Error('Non connecté à Spotify.')
  }

  const tokens = await refreshAccessToken(refreshToken)
  applyTokenResponse(tokens)
  return accessToken as string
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

async function postToken(body: URLSearchParams): Promise<TokenResponse> {
  const response = await fetch(TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  })

  if (!response.ok) {
    throw new Error(`Échec de l'échange de token Spotify (HTTP ${response.status}).`)
  }

  return (await response.json()) as TokenResponse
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
