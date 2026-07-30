import { normalizeArtist, normalizeTitle } from './dedupEngine'
import { fetchWithTimeout, EXTERNAL_API_USER_AGENT, proprietarySourcesEnabled } from './coreMetadata'

// Vérification croisée de la discographie affichée (module 12, extension) :
// pour chaque album montré à l'utilisateur (quelle que soit sa source réelle
// — noyau MusicBrainz ou plugin Spotify), recherche le même album sur iTunes
// puis, en repli, Deezer — mêmes sources propriétaires que les portraits
// (coreMetadata.ts), même réglage on/off (proprietarySourcesEnabled). Compare
// année de sortie et nombre de titres ; ne compare jamais l'audio lui-même.

const ITUNES_TIMEOUT_MS = 6000
const DEEZER_TIMEOUT_MS = 6000
// Pause entre deux albums vérifiés : bon citoyen de l'API, même raisonnement
// que syncAllArtistDiscographies (plugin) ou syncAllArtistImages (noyau).
const BETWEEN_ALBUMS_DELAY_MS = 300

async function fetchJson<T>(url: string, timeoutMs: number): Promise<T | null> {
  try {
    const res = await fetchWithTimeout(url, { headers: { 'User-Agent': EXTERNAL_API_USER_AGENT } }, timeoutMs)
    if (!res.ok) return null
    return (await res.json()) as T
  } catch {
    return null
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

interface CrossCheckMatch {
  year: string
  trackCount: number
}

interface ITunesAlbumResult {
  collectionName?: string
  artistName?: string
  releaseDate?: string
  trackCount?: number
}

async function searchITunesAlbum(artistName: string, albumName: string): Promise<CrossCheckMatch | null> {
  const data = await fetchJson<{ results?: ITunesAlbumResult[] }>(
    `https://itunes.apple.com/search?term=${encodeURIComponent(`${artistName} ${albumName}`)}&entity=album&limit=10`,
    ITUNES_TIMEOUT_MS,
  )
  const needleAlbum = normalizeTitle(albumName)
  const needleArtist = normalizeArtist(artistName)
  const hit = (data?.results ?? []).find(
    (r) =>
      r.collectionName &&
      normalizeTitle(r.collectionName) === needleAlbum &&
      r.artistName &&
      normalizeArtist(r.artistName) === needleArtist,
  )
  if (!hit) return null
  return { year: hit.releaseDate?.slice(0, 4) ?? '', trackCount: hit.trackCount ?? 0 }
}

interface DeezerAlbumResult {
  title?: string
  release_date?: string
  nb_tracks?: number
  artist?: { name?: string }
}

async function searchDeezerAlbum(artistName: string, albumName: string): Promise<CrossCheckMatch | null> {
  const query = `artist:"${artistName}" album:"${albumName}"`
  const data = await fetchJson<{ data?: DeezerAlbumResult[] }>(
    `https://api.deezer.com/search/album?q=${encodeURIComponent(query)}`,
    DEEZER_TIMEOUT_MS,
  )
  const needleAlbum = normalizeTitle(albumName)
  const needleArtist = normalizeArtist(artistName)
  const hit = (data?.data ?? []).find(
    (r) =>
      r.title &&
      normalizeTitle(r.title) === needleAlbum &&
      r.artist?.name &&
      normalizeArtist(r.artist.name) === needleArtist,
  )
  if (!hit) return null
  return { year: hit.release_date?.slice(0, 4) ?? '', trackCount: hit.nb_tracks ?? 0 }
}

export interface DiscographyAlbumToVerify {
  id: string
  name: string
  release_date: string
  total_tracks: number
}

export interface DiscographyVerificationEntry {
  albumId: string
  albumName: string
  status: 'match' | 'diff' | 'missing'
  source?: 'itunes' | 'deezer'
  details?: string
}

export interface DiscographyVerificationResult {
  checkedAt: string
  entries: DiscographyVerificationEntry[]
}

async function verifyOneAlbum(artistName: string, album: DiscographyAlbumToVerify): Promise<DiscographyVerificationEntry> {
  let match = await searchITunesAlbum(artistName, album.name)
  let source: 'itunes' | 'deezer' = 'itunes'
  if (!match) {
    match = await searchDeezerAlbum(artistName, album.name)
    source = 'deezer'
  }
  if (!match) return { albumId: album.id, albumName: album.name, status: 'missing' }

  const diffs: string[] = []
  const localYear = album.release_date.slice(0, 4)
  if (match.year && localYear && match.year !== localYear) {
    diffs.push(`année : nous ${localYear}, ${source} ${match.year}`)
  }
  // total_tracks = 0 est notre sentinelle "inconnu tant que l'album n'a pas
  // été ouvert" (coreDiscography.ts) — pas une vraie valeur à comparer.
  // Tolérance de 1 : bonus tracks/éditions différentes, cas fréquent, pas une
  // vraie divergence.
  if (album.total_tracks > 0 && match.trackCount > 0 && Math.abs(album.total_tracks - match.trackCount) > 1) {
    diffs.push(`nb de titres : nous ${album.total_tracks}, ${source} ${match.trackCount}`)
  }

  if (diffs.length === 0) return { albumId: album.id, albumName: album.name, status: 'match', source }
  return { albumId: album.id, albumName: album.name, status: 'diff', source, details: diffs.join(' ; ') }
}

export class ProprietarySourcesDisabledError extends Error {
  constructor() {
    super(
      'Vérification indisponible : les sources propriétaires (Deezer/iTunes) sont désactivées dans les Réglages.',
    )
    this.name = 'ProprietarySourcesDisabledError'
  }
}

export async function verifyArtistDiscography(
  artistName: string,
  albums: DiscographyAlbumToVerify[],
): Promise<DiscographyVerificationResult> {
  if (!proprietarySourcesEnabled()) throw new ProprietarySourcesDisabledError()

  const entries: DiscographyVerificationEntry[] = []
  for (const album of albums) {
    entries.push(await verifyOneAlbum(artistName, album))
    await sleep(BETWEEN_ALBUMS_DELAY_MS)
  }
  return { checkedAt: new Date().toISOString(), entries }
}
