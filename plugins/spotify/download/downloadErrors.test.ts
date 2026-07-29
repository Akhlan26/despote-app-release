// Self-check de la classification des erreurs de téléchargement — zéro
// framework, même modèle que dedupEngine.test.ts. Lance directement :
// `node electron/download/downloadErrors.test.ts` (Node ≥ 23 strippe les
// types TS nativement). Échoue bruyamment si une invariante casse ;
// silencieux et exit 0 si tout passe.
//
// Les scénarios reprennent des cas RÉELS constatés en manuel :
// - "Slipknot - Duality" (61mWefnWQOLf90gepjOCb3) : matching réussi puis 403
//   yt-dlp au téléchargement — l'UI disait "introuvable", mensonge ;
// - "The Algorithm - dynamic recompilation" (5imIIivQiyz0LzysOwOU2O) :
//   LookupError alors que --dont-filter-results télécharge très bien ;
// - timeouts Megalobiz noyant la vraie cause audio dans certains lots.

import assert from 'node:assert/strict'
import {
  classifyDownloadError,
  dropLyricsNoise,
  DownloadFailureError,
  nextRetryPass,
  COOKIES_DB_BROKEN_RE,
} from './downloadErrors.ts'

const MEGALOBIZ = 'An error occurred while searching for an LRC on Megalobiz'
const YTDLP_403 =
  'YT-DLP download error - https://music.youtube.com/watch?v=B2lmOei7qfk\nERROR: unable to download video data: HTTP Error 403: Forbidden'
const LOOKUP = 'LookupError: No results found for song: The Algorithm - dynamic recompilation'

// --- Priorité : refus de téléchargement > introuvable > paroles ---
assert.equal(classifyDownloadError(`${LOOKUP}\n${YTDLP_403}`).code, 'youtube-blocked', '403 prime sur LookupError')
assert.equal(classifyDownloadError(`${MEGALOBIZ}\n${YTDLP_403}`).code, 'youtube-blocked', '403 prime sur Megalobiz')
assert.equal(classifyDownloadError(`${MEGALOBIZ}\n${LOOKUP}`).code, 'youtube-not-found', 'LookupError prime sur Megalobiz')

// --- Chaque catégorie seule ---
assert.equal(classifyDownloadError(YTDLP_403).code, 'youtube-blocked')
assert.equal(classifyDownloadError('YT-DLP download error - vidéo retirée').code, 'youtube-download-failed')
assert.equal(classifyDownloadError(LOOKUP).code, 'youtube-not-found')
assert.equal(classifyDownloadError(MEGALOBIZ).code, 'lyrics-failed', 'paroles = cause principale seulement si rien d\'autre')
assert.equal(
  classifyDownloadError('Got status code 401 for Fuck Sum - Glokk40Spaz [Musixmatch]').code,
  'lyrics-failed',
  'jeton fournisseur de paroles expiré (Musixmatch/Genius) = paroles, pas audio',
)
assert.equal(classifyDownloadError('traceback inédit jamais vu').code, 'other')
assert.equal(classifyDownloadError('traceback inédit jamais vu').message, 'traceback inédit jamais vu', "'other' rend le texte intact")

// --- dropLyricsNoise : le bruit paroles tombe, la vraie cause survit ---
const mixed = dropLyricsNoise(`${MEGALOBIZ}\n${YTDLP_403}\n${MEGALOBIZ}`)
assert.ok(mixed.includes('403'), 'la cause audio survit au filtrage')
assert.ok(!mixed.includes('Megalobiz'), 'le bruit paroles est écarté')
assert.equal(dropLyricsNoise(MEGALOBIZ), MEGALOBIZ, 'tout-bruit → rendu intact (seule info disponible)')

// --- Erreur structurée : code + message utilisateur + détail technique ---
const structured = new DownloadFailureError(`[essai normal] ${YTDLP_403} || [youtube seul] ${LOOKUP}`)
assert.equal(structured.code, 'youtube-blocked', 'la cause de la 1re passe (403) prime sur celle du retry')
assert.ok(structured.userMessage.includes('refusé le téléchargement audio'), 'message utilisateur = cause audio')
assert.ok(structured.technicalDetails.includes('LookupError'), 'détail technique complet conservé pour les journaux')
assert.equal(structured.message, structured.userMessage, 'Error.message lisible pour un appelant non averti')
const unknown = new DownloadFailureError('')
assert.equal(unknown.code, 'other')
assert.ok(unknown.userMessage.includes('raison inconnue'))

// --- Base de cookies cassée (ligne réelle d'error-log.json, 19/07/2026) ---
const COOKIE_BROKEN_LINE =
  'AudioProviderError: ERROR: ERROR: could not find opera cookies database in     \r\n"C:\\Users\\Akhlan\\AppData\\Roaming\\Opera Software\\Opera Stable"'
assert.ok(COOKIES_DB_BROKEN_RE.test(COOKIE_BROKEN_LINE), 'signature Opera GX détectée')
assert.ok(COOKIES_DB_BROKEN_RE.test('Could not copy Chrome cookie database'), 'variante Chrome détectée')
assert.ok(!COOKIES_DB_BROKEN_RE.test(YTDLP_403), 'un 403 ordinaire ne déclenche pas le kill-switch')

// --- Table de décision des retries (cœur de la stratégie) ---
assert.deepEqual(
  nextRetryPass('youtube-not-found', { withLyrics: true }, false),
  { withLyrics: true, dontFilter: true },
  'introuvable → sans filtre',
)
assert.deepEqual(
  nextRetryPass('youtube-blocked', { withLyrics: true }, true),
  { withLyrics: true, noCookies: true },
  'refus provider + cookies actifs → d\'abord la même passe sans cookies',
)
assert.deepEqual(
  nextRetryPass('youtube-download-failed', { withLyrics: true, noCookies: true }, true),
  { withLyrics: true, youtubeOnly: true, noCookies: true },
  'déjà sans cookies → youtube seul',
)
assert.deepEqual(
  nextRetryPass('youtube-blocked', { withLyrics: true }, false),
  { withLyrics: true, youtubeOnly: true },
  'pas de cookies configurés → youtube seul direct',
)
assert.deepEqual(nextRetryPass('lyrics-failed', { withLyrics: true }, false), { withLyrics: false }, 'paroles en panne → sans paroles')
assert.deepEqual(nextRetryPass('other', { withLyrics: true }, false), { withLyrics: false }, 'cause inconnue → sans paroles')
assert.deepEqual(
  nextRetryPass('youtube-not-found', { withLyrics: true, noCookies: true }, true),
  { withLyrics: true, dontFilter: true, noCookies: true },
  'noCookies collant : aucun retry ne remet les cookies',
)
assert.deepEqual(
  nextRetryPass('youtube-not-found', { withLyrics: true, dontFilter: true }, false),
  { withLyrics: true, dontFilter: true },
  'toujours introuvable sans filtre → même passe proposée, l\'appelant s\'arrête (dédoublonnage)',
)

console.log('downloadErrors self-check: OK')
