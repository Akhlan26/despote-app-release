// Traduit les erreurs techniques de téléchargement (stderr spotDL/yt-dlp,
// codes HTTP, erreurs réseau) en messages clairs pour l'utilisateur, avec un
// code catégorisant la cause — au lieu de dumps de stack trace en anglais
// technique dans le panneau "Échecs" (Réglages) et le détail par piste. Les
// messages déjà clairs (translateSpawnError, "Playlist introuvable.",
// ExternalRateLimitedError...) ne matchent aucun pattern ci-dessous et
// ressortent donc inchangés (code 'other') — ce module ne fait qu'intercepter
// les cas où le message brut serait incompréhensible pour un non-développeur.
export type DownloadErrorCode =
  | 'youtube-not-found'
  | 'youtube-blocked'
  | 'youtube-download-failed'
  | 'lyrics-failed'
  | 'external-rate-limited'
  | 'external-api'
  | 'network'
  | 'other'

export interface ClassifiedDownloadError {
  code: DownloadErrorCode
  message: string
}

// L'ordre des patterns EST la priorité (premier match gagne) : un même stderr
// peut contenir plusieurs erreurs à la fois (ex. un 403 yt-dlp sur une passe
// ET un LookupError sur la passe de retry suivante) — la cause affichée doit
// être la plus significative : refus de téléchargement YouTube d'abord (le
// titre a été TROUVÉ, dire "introuvable" serait un mensonge), matching
// introuvable ensuite, et les erreurs de paroles en tout dernier (bonus,
// jamais la cause principale s'il existe une erreur audio — cf. le bruit
// Megalobiz constaté en pratique qui masquait de vrais échecs yt-dlp).
const PATTERNS: [RegExp, DownloadErrorCode, string][] = [
  [
    /sign in to confirm|http error 429|http error 403|too many requests/i,
    'youtube-blocked',
    "Le titre a été trouvé, mais YouTube a refusé le téléchargement audio (blocage anti-robot) — réessaie plus tard. Si un navigateur est activé dans Réglages, essaie de le désactiver : ses cookies peuvent eux-mêmes provoquer ce refus.",
  ],
  [
    /yt-?dlp download error|unable to download video data/i,
    'youtube-download-failed',
    'Le titre a été trouvé sur YouTube, mais le téléchargement audio a échoué (vidéo indisponible ou accès refusé) — réessaie plus tard.',
  ],
  [
    /no results found for song|lookuperror/i,
    'youtube-not-found',
    'Introuvable sur YouTube — aucune correspondance fiable pour ce titre (probablement absent du catalogue, ou mal identifié).',
  ],
  [
    /erreur api externe \(http/i,
    'external-api',
    "Erreur de l'API externe — réessaie plus tard.",
  ],
  [
    /econnreset|etimedout|enetunreach|enotfound|fetch failed/i,
    'network',
    'Connexion réseau interrompue pendant le téléchargement.',
  ],
  // Dernier recours volontaire : ne fire que si AUCUNE erreur audio n'a
  // matché au-dessus. Ce code n'apparaît que quand l'audio a échoué et que
  // seules des erreurs de paroles sont visibles — d'où un message qui ne
  // prétend pas que l'audio a réussi.
  [
    // "Got status code 401 for <titre> [Musixmatch]" (jeton fournisseur de
    // paroles expiré/invalide côté spotDL) : constaté en pratique noyant le
    // panneau "Échecs" du même message brut répété pour chaque titre, sans
    // rapport avec l'audio lui-même.
    /megalobiz|searching for an lrc|failed to find lyrics|\[(musixmatch|genius)\]/i,
    'lyrics-failed',
    "La recherche de paroles a échoué et aucun fichier audio n'a été produit — réessaie ce titre.",
  ],
]

export function classifyDownloadError(raw: string): ClassifiedDownloadError {
  if (raw.includes('Limite de débit externe')) return { code: 'external-rate-limited', message: raw }
  for (const [pattern, code, message] of PATTERNS) {
    if (pattern.test(raw)) return { code, message }
  }
  return { code: 'other', message: raw }
}

// Retire les lignes de bruit "paroles" (timeouts Megalobiz, LRC introuvable…)
// d'une sortie spotDL avant d'en extraire un résumé pour l'utilisateur : les
// paroles sont un bonus, leur échec ne doit jamais masquer la vraie cause d'un
// échec AUDIO (constaté en pratique : des timeouts Megalobiz en fin de stderr
// éclipsaient un vrai "YT-DLP download error" plus haut). Si tout le texte est
// du bruit paroles, il est rendu intact — c'est alors la seule information
// disponible, et le pattern 'lyrics-failed' ci-dessus prend le relais.
export function dropLyricsNoise(output: string): string {
  const kept = output.split('\n').filter((line) => !/megalobiz|lyrics|lrc/i.test(line))
  return kept.join('\n').trim() ? kept.join('\n') : output
}

// Signature yt-dlp d'une base de cookies navigateur introuvable/illisible.
// Constatée en pratique le 19/07/2026 (visible dans error-log.json) : réglage
// « opera » avec Opera GX installé → yt-dlp cherche le profil Opera CLASSIQUE
// (%APPDATA%\Opera Software\Opera Stable, inexistant) et plante AVANT chaque
// téléchargement — 100 % de la queue tuée par un réglage censé aider.
// Détectée par regex directe et PAS via la classification par priorité : la
// même sortie contient aussi des "YT-DLP download error" (le symptôme) qui
// masqueraient cette cause dans classifyDownloadError. Déclenche le
// kill-switch de session côté runner (spotdlRunner.ts).
export const COOKIES_DB_BROKEN_RE = /could not (?:find|copy) [\w ]*cookies? database/i

// Une « passe » spotDL et ses options de rattrapage (cf. spawnSpotdl).
export interface SpotdlRetryPass {
  withLyrics: boolean
  dontFilter?: true
  youtubeOnly?: true
  noCookies?: true
}

// Table de décision des retries — pure et exportée pour être vérifiée par le
// self-check (downloadErrors.test.ts) : c'est elle qui choisit la passe
// suivante selon la cause de l'échec courant.
// - introuvable → --dont-filter-results (le filtre interne de spotDL rejette
//   parfois un résultat pourtant correct) ;
// - refus provider (403, YT-DLP error) avec cookies actifs → d'abord la même
//   passe SANS cookies (un réglage navigateur cassé tue tout, incident du
//   19/07/2026), puis youtube seul (autre vidéo que l'URL YT Music bloquée) ;
// - tout le reste (paroles qui font planter spotDL avant l'audio, inconnu) →
//   sans paroles.
// noCookies est « collant » : une fois retirés, aucun retry ne les remet.
// L'appelant s'arrête quand la passe proposée a déjà été tentée.
export function nextRetryPass(
  code: DownloadErrorCode,
  current: SpotdlRetryPass,
  cookiesActive: boolean,
): SpotdlRetryPass {
  const provider = code === 'youtube-blocked' || code === 'youtube-download-failed'
  const noCookies = current.noCookies || (provider && cookiesActive) ? true : undefined
  const sticky = noCookies ? { noCookies: true as const } : {}
  if (code === 'youtube-not-found') return { withLyrics: true, dontFilter: true, ...sticky }
  if (provider) {
    return noCookies && !current.noCookies
      ? { withLyrics: true, noCookies: true }
      : { withLyrics: true, youtubeOnly: true, ...sticky }
  }
  return { withLyrics: false, ...sticky }
}

// Erreur structurée levée quand spotDL n'a produit aucun fichier audio malgré
// toutes les passes (spotdlRunner.ts) : code + message utilisateur dérivés UNE
// SEULE fois ici (même classification que partout ailleurs), détail technique
// (résumés étiquetés par passe) attaché pour les journaux. Les appelants qui
// la reçoivent n'ont plus à re-deviner la cause depuis un message tronqué —
// c'est ce re-parsing en aval qui faisait dire "introuvable" à l'UI pour un
// 403 yt-dlp (cas "Slipknot - Duality").
export class DownloadFailureError extends Error {
  readonly code: DownloadErrorCode
  readonly userMessage: string
  readonly technicalDetails: string

  constructor(technicalDetails: string) {
    const { code, message } = classifyDownloadError(technicalDetails)
    const userMessage =
      code === 'other'
        ? `spotDL n'a produit aucun fichier audio : ${technicalDetails || 'raison inconnue'}`
        : message
    super(userMessage)
    this.code = code
    this.userMessage = userMessage
    this.technicalDetails = technicalDetails
  }
}
