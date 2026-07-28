// Moteur de dédoublonnage fuzzy-match — cf. 01_MODULE_DEDOUBLONNAGE.md §2.
//
// Module PUR : aucune dépendance, aucun import node/electron, aucun accès DB.
// Il ne fait que du calcul de score sur des enregistrements {titre, artiste,
// durée} déjà lus ailleurs. C'est ce qui le rend testable unitairement sans
// base ni Electron (self-check dans dedupEngine.test.ts).
//
// Principe non négociable rappelé ici : ce moteur ne fusionne RIEN. Il propose
// des paires candidates classées ; la décision reste humaine (cf. doc §1).

export interface DedupTrack {
  id: number
  title: string
  artist: string
  duration: number | null
}

export type DedupBand = 'likely' | 'review'

export interface DedupPair {
  a: number // min(id) — identité canonique de la paire (align sur dedup_dismissals.track_a < track_b)
  b: number // max(id)
  score: number
  band: DedupBand
  titleSim: number
  artistSim: number
  durationSim: number | null // null si une des deux durées manque
}

// Seuils — constantes nommées, ajustables après usage réel (doc §2).
//   ≥ LIKELY  → "doublon très probable"
//   ≥ REVIEW  → "à vérifier"
//   sinon     → ignoré (jamais proposé)
export const LIKELY_THRESHOLD = 0.92
export const REVIEW_THRESHOLD = 0.8

// Pondération du score : 0.5 titre / 0.3 artiste / 0.2 durée (doc §2).
const W_TITLE = 0.5
const W_ARTIST = 0.3
const W_DURATION = 0.2

// Au-delà de cet écart, la durée ne plaide plus (simDurée tombe à 0).
const DURATION_TOLERANCE_SECONDS = 6

// Blocking : largeur du bucket de durée (doc §2 : 5 s).
const BUCKET_SECONDS = 5

// Suffixes de "bruit" retirés du titre POUR LE MATCHING UNIQUEMENT (jamais pour
// l'affichage — l'UI montre les titres bruts, cf. doc §2/§4). Liste explicite
// et versionnée plutôt qu'une regex fourre-tout : on préfère rater un cas
// exotique que masquer un vrai doublon. Étendre au vu de faux négatifs réels,
// pas par anticipation.
const TITLE_NOISE_PATTERNS: RegExp[] = [
  /\s*[([][^)\]]*\bfeat\.?[^)\]]*[)\]]/gi, // (feat. X) / [feat X]
  /\s*[([][^)\]]*\bremaster(ed)?[^)\]]*[)\]]/gi, // (Remastered 2011)
  /\s*[([][^)\]]*\blive\b[^)\]]*[)\]]/gi, // (Live at Wembley)
  /\s*[([][^)\]]*\b(radio edit|single version|album version|extended|instrumental|acoustic|demo|mono|stereo|remix|re-?recorded|deluxe|bonus)[^)\]]*[)\]]/gi,
  /\s*-\s*(remaster(ed)?|radio edit|single version|album version|extended|instrumental|acoustic|mono|stereo|live|.*remix|.*version).*$/gi,
]

// Séparateurs d'artistes multiples — mots (feat./ft./featuring/&) entourés
// d'espaces pour ne pas découper à l'intérieur d'un mot, plus la ponctuation
// (`,`/`;`/`/`). Découpe + tri des tokens rend l'ordre indifférent : "A feat. B"
// et "B, A" normalisent pareil (doc §4).
const ARTIST_SPLIT = /\s+(?:feat\.?|ft\.?|featuring|&)\s+|\s*[,;/]\s*/gi

function stripDiacritics(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '')
}

// Ponctuation résiduelle → espace, espaces compactés. Unicode-aware (\p{L}\p{N})
// pour ne pas raboter les lettres accentuées avant que stripDiacritics passe.
function compact(s: string): string {
  return s.replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim()
}

export function normalizeTitle(raw: string): string {
  let s = raw.normalize('NFKC').toLowerCase()
  for (const p of TITLE_NOISE_PATTERNS) s = s.replace(p, '')
  return compact(stripDiacritics(s))
}

export function normalizeArtist(raw: string): string {
  const base = stripDiacritics(raw.normalize('NFKC').toLowerCase())
  const parts = base
    .split(ARTIST_SPLIT)
    .map(compact)
    .filter(Boolean)
  parts.sort()
  return parts.join(' ')
}

// Jaro-Winkler maison (zéro dépendance, doc §2). Renvoie 0..1.
export function jaroWinkler(s1: string, s2: string): number {
  if (s1 === s2) return 1
  if (s1.length === 0 || s2.length === 0) return 0

  const jaro = jaroSim(s1, s2)
  // Bonus de préfixe commun (jusqu'à 4 caractères, facteur 0.1 — valeurs
  // standard de l'algorithme de Winkler).
  let prefix = 0
  const maxPrefix = Math.min(4, s1.length, s2.length)
  for (let i = 0; i < maxPrefix; i++) {
    if (s1[i] === s2[i]) prefix++
    else break
  }
  return jaro + prefix * 0.1 * (1 - jaro)
}

function jaroSim(s1: string, s2: string): number {
  const matchDistance = Math.max(0, Math.floor(Math.max(s1.length, s2.length) / 2) - 1)
  const s1Matches = new Array<boolean>(s1.length).fill(false)
  const s2Matches = new Array<boolean>(s2.length).fill(false)

  let matches = 0
  for (let i = 0; i < s1.length; i++) {
    const start = Math.max(0, i - matchDistance)
    const end = Math.min(i + matchDistance + 1, s2.length)
    for (let j = start; j < end; j++) {
      if (s2Matches[j] || s1[i] !== s2[j]) continue
      s1Matches[i] = true
      s2Matches[j] = true
      matches++
      break
    }
  }
  if (matches === 0) return 0

  // Comptage des transpositions.
  let transpositions = 0
  let k = 0
  for (let i = 0; i < s1.length; i++) {
    if (!s1Matches[i]) continue
    while (!s2Matches[k]) k++
    if (s1[i] !== s2[k]) transpositions++
    k++
  }
  transpositions /= 2

  return (matches / s1.length + matches / s2.length + (matches - transpositions) / matches) / 3
}

function durationSim(a: number | null, b: number | null): number | null {
  if (a === null || b === null) return null
  return Math.max(0, 1 - Math.abs(a - b) / DURATION_TOLERANCE_SECONDS)
}

export interface PairScore {
  score: number
  titleSim: number
  artistSim: number
  durationSim: number | null
}

// Combine les 3 similarités déjà calculées en un score pondéré — partagé par
// scorePair (normalise à la volée, API publique testée telle quelle) et
// findDuplicateCandidates (normalise une seule fois par piste en amont, cf.
// son commentaire) pour ne jamais dupliquer la formule de pondération.
function weightedScore(titleSim: number, artistSim: number, durSim: number | null): number {
  let weighted = W_TITLE * titleSim + W_ARTIST * artistSim
  let weightSum = W_TITLE + W_ARTIST
  if (durSim !== null) {
    weighted += W_DURATION * durSim
    weightSum += W_DURATION
  }
  return weighted / weightSum
}

// Score pondéré. Si une durée manque (titre importé mais pas encore
// téléchargé), on retire simplement le terme de durée et on renormalise sur les
// signaux disponibles — plutôt que de pénaliser à tort deux titres identiques
// dont on ignore la durée.
export function scorePair(a: DedupTrack, b: DedupTrack): PairScore {
  const titleSim = jaroWinkler(normalizeTitle(a.title), normalizeTitle(b.title))
  const artistSim = jaroWinkler(normalizeArtist(a.artist), normalizeArtist(b.artist))
  const durSim = durationSim(a.duration, b.duration)
  return { score: weightedScore(titleSim, artistSim, durSim), titleSim, artistSim, durationSim: durSim }
}

function bandFor(score: number): DedupBand | null {
  if (score >= LIKELY_THRESHOLD) return 'likely'
  if (score >= REVIEW_THRESHOLD) return 'review'
  return null
}

// Durée inconnue = pas de bucket de durée exploitable : on la range dans un
// bucket dédié, comparé seulement à lui-même (deux titres sans durée peuvent se
// dupliquer entre eux ; les rapprocher d'un titre daté demanderait de tout
// comparer contre tout, ce que le blocking existe précisément pour éviter).
const NULL_BUCKET = Number.NEGATIVE_INFINITY

// Détecte les paires candidates. Blocking anti-O(n²) : chaque piste n'est
// comparée qu'à son bucket de durée et au bucket suivant. On regarde en avant
// [k, k+1] uniquement : la paire (k-1, k) est déjà couverte quand on traite le
// bucket k-1, donc chaque paire de buckets voisins est examinée exactement une
// fois (le Set `seen` neutralise les doublons du bucket propre a×a).
//
// ponytail: blocking bucket 5s / voisin +1 — deux vrais doublons dont les
// durées straddlent deux frontières de bucket (> ~5 s d'écart) peuvent être
// ratés. Acceptable : à cet écart le terme de durée vaut déjà ~0 et de tels
// doublons sont rares. Upgrade si la recall déçoit en usage réel : élargir le
// voisinage à ±1 d'un bucket de 6 s, ou retirer le blocking (mesurer d'abord).
export function findDuplicateCandidates(tracks: DedupTrack[]): DedupPair[] {
  const buckets = new Map<number, DedupTrack[]>()
  for (const t of tracks) {
    const key = t.duration === null ? NULL_BUCKET : Math.floor(t.duration / BUCKET_SECONDS)
    const arr = buckets.get(key)
    if (arr) arr.push(t)
    else buckets.set(key, [t])
  }

  // Normalisation une seule fois PAR PISTE plutôt qu'à chaque comparaison de
  // paire (ce que scorePair ferait si on l'appelait tel quel ici) : une piste
  // dans un bucket de k voisines se comparait k fois — sur une bibliothèque de
  // plusieurs milliers de titres, cette redondance à elle seule fait passer
  // l'analyse de quelques secondes à plus d'une minute (mesuré, test manuel
  // #6 de 01_MODULE_DEDOUBLONNAGE.md). Le résultat des comparaisons est
  // identique, seul le travail répété disparaît.
  const normalized = new Map<number, { title: string; artist: string }>()
  for (const t of tracks) normalized.set(t.id, { title: normalizeTitle(t.title), artist: normalizeArtist(t.artist) })

  const seen = new Set<string>()
  const out: DedupPair[] = []
  for (const [key, arr] of buckets) {
    const neighborKeys = key === NULL_BUCKET ? [key] : [key, key + 1]
    for (const nk of neighborKeys) {
      const other = buckets.get(nk)
      if (!other) continue
      for (const a of arr) {
        const na = normalized.get(a.id)!
        for (const b of other) {
          if (a.id === b.id) continue
          const lo = Math.min(a.id, b.id)
          const hi = Math.max(a.id, b.id)
          const pairKey = `${lo}:${hi}`
          if (seen.has(pairKey)) continue
          seen.add(pairKey)

          const nb = normalized.get(b.id)!
          const titleSim = jaroWinkler(na.title, nb.title)
          const artistSim = jaroWinkler(na.artist, nb.artist)
          const durSim = durationSim(a.duration, b.duration)
          const score = weightedScore(titleSim, artistSim, durSim)
          const band = bandFor(score)
          if (!band) continue
          out.push({ a: lo, b: hi, band, score, titleSim, artistSim, durationSim: durSim })
        }
      }
    }
  }

  // Les plus probables d'abord — l'ordre de revue dans l'UI.
  out.sort((x, y) => y.score - x.score)
  return out
}
