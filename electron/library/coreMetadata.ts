import fs from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import type Database from 'better-sqlite3-multiple-ciphers'
import { getDb } from '../db/connection'
import { normalizeArtist, jaroWinkler } from './dedupEngine'
import { getTrackCoverFile, COVER_EXT_CONTENT_TYPE } from './tracks'
import { getActiveProfile } from '../profiles/activeProfile'
import { getProfileDataDir } from '../profiles/profileStore'
import { getAppState } from './appState'

const CACHE_TTL_MS = 5 * 365 * 24 * 60 * 60 * 1000
const CACHE_TTL_NULL_MS = 24 * 60 * 60 * 1000
const FETCH_TIMEOUT_MS = 10_000
const DEEZER_TIMEOUT_MS = 6000
const ITUNES_TIMEOUT_MS = 6000

export interface ArtistImageAttribution {
  author?: string
  license?: string
  licenseUrl?: string
  sourceUrl?: string
}

export type ArtistImageSource =
  | 'theaudiodb'
  | 'musicbrainz-commons'
  | 'wikipedia'
  | 'discogs'
  | 'deezer'
  | 'itunes'

interface ArtistImageCandidate {
  url: string
  source: ArtistImageSource
  attribution?: ArtistImageAttribution
}

interface CacheEntry<T> {
  payload: T
  fetchedAt: string
  isFresh: boolean
}

function readCache<T>(db: Database.Database, cacheKey: string): CacheEntry<T> | null {
  const row = db
    .prepare('SELECT payload_json AS json, fetched_at AS fetchedAt FROM api_cache WHERE cache_key = ?')
    .get(cacheKey) as { json: string; fetchedAt: string } | undefined
  if (!row) return null
  let payload: T
  try {
    payload = JSON.parse(row.json) as T
  } catch {
    db.prepare('DELETE FROM api_cache WHERE cache_key = ?').run(cacheKey)
    return null
  }
  const ttl = payload === null ? CACHE_TTL_NULL_MS : CACHE_TTL_MS
  const isFresh = Date.now() - new Date(row.fetchedAt).getTime() < ttl
  return { payload, fetchedAt: row.fetchedAt, isFresh }
}

function writeCache(db: Database.Database, cacheKey: string, payload: unknown): string {
  const fetchedAt = new Date().toISOString()
  db.prepare(
    `INSERT INTO api_cache (cache_key, payload_json, fetched_at) VALUES (@key, @json, @fetchedAt)
     ON CONFLICT(cache_key) DO UPDATE SET payload_json = excluded.payload_json, fetched_at = excluded.fetchedAt`,
  ).run({ key: cacheKey, json: JSON.stringify(payload), fetchedAt })
  return fetchedAt
}

export function fetchWithTimeout(url: string, init?: RequestInit, timeoutMs: number = FETCH_TIMEOUT_MS): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  return fetch(url, { ...init, signal: controller.signal }).finally(() => clearTimeout(timer))
}

async function externalJson<T>(url: string, timeoutMs: number = FETCH_TIMEOUT_MS): Promise<T | null> {
  try {
    const res = await fetchWithTimeout(url, { headers: { 'User-Agent': EXTERNAL_API_USER_AGENT } }, timeoutMs)
    if (!res.ok) return null
    return (await res.json()) as T
  } catch {
    return null
  }
}

function stripHtml(value: string): string {
  return value
    .replace(/<[^>]*>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

async function fetchCommonsAttribution(fileName: string): Promise<ArtistImageAttribution> {
  const title = `File:${fileName.replace(/ /g, '_')}`
  const data = await externalJson<{
    query?: {
      pages?: Record<
        string,
        { imageinfo?: { extmetadata?: Record<string, { value?: string }>; descriptionurl?: string }[] }
      >
    }
  }>(
    `https://commons.wikimedia.org/w/api.php?action=query&format=json&prop=imageinfo` +
      `&iiprop=extmetadata|url&titles=${encodeURIComponent(title)}`,
  )
  const page = Object.values(data?.query?.pages ?? {})[0]
  const info = page?.imageinfo?.[0]
  const meta = info?.extmetadata ?? {}
  const attribution: ArtistImageAttribution = {
    sourceUrl: info?.descriptionurl ?? `https://commons.wikimedia.org/wiki/${encodeURIComponent(title)}`,
  }
  if (meta.Artist?.value) attribution.author = stripHtml(meta.Artist.value)
  if (meta.LicenseShortName?.value) attribution.license = stripHtml(meta.LicenseShortName.value)
  if (meta.LicenseUrl?.value) attribution.licenseUrl = stripHtml(meta.LicenseUrl.value)
  return attribution
}

// --- TheAudioDB ---

const THEAUDIODB_API_KEY = process.env.THEAUDIODB_API_KEY || ''
const THEAUDIODB_ENABLED = THEAUDIODB_API_KEY.length > 0

let theAudioDbDead = false
let theAudioDbFailStreak = 0
const THEAUDIODB_FAIL_STREAK_THRESHOLD = 3
const THEAUDIODB_TIMEOUT_MS = 3000

interface TheAudioDbSearchResult {
  artists: { strArtistThumb?: string | null }[] | null
}

async function fetchFromTheAudioDb(artistName: string): Promise<string | null> {
  if (!THEAUDIODB_ENABLED || theAudioDbDead) return null
  try {
    const res = await fetchWithTimeout(
      `https://www.theaudiodb.com/api/v1/json/${THEAUDIODB_API_KEY}/search.php?s=${encodeURIComponent(artistName)}`,
      { headers: { 'User-Agent': EXTERNAL_API_USER_AGENT } },
      THEAUDIODB_TIMEOUT_MS,
    )
    if (!res.ok) {
      theAudioDbFailStreak++
      if (theAudioDbFailStreak >= THEAUDIODB_FAIL_STREAK_THRESHOLD) {
        theAudioDbDead = true
        console.warn('[artist-image] TheAudioDB désactivé (3 échecs consécutifs)')
      }
      return null
    }
    const body = (await res.json()) as TheAudioDbSearchResult
    const url = body.artists?.[0]?.strArtistThumb ?? null
    if (url && /^https?:\/\//.test(url)) {
      theAudioDbFailStreak = 0
      return url
    }
    return null
  } catch {
    theAudioDbFailStreak++
    if (theAudioDbFailStreak >= THEAUDIODB_FAIL_STREAK_THRESHOLD) {
      theAudioDbDead = true
      console.warn('[artist-image] TheAudioDB désactivé (3 timeouts/erreurs consécutifs)')
    }
    return null
  }
}

// --- Discogs ---

const DISCOGS_API_TOKEN = process.env.DISCOGS_API_TOKEN || ''
const DISCOGS_ENABLED = DISCOGS_API_TOKEN.length > 0

let discogsDead = false
let discogsFailStreak = 0
const DISCOGS_FAIL_STREAK_THRESHOLD = 3
const DISCOGS_TIMEOUT_MS = 5000

interface DiscogsSearchResult {
  results?: { id: number; type: string; title: string }[]
}

interface DiscogsArtist {
  id: number
  name: string
  images?: { uri: string; type: string }[]
}

async function fetchFromDiscogs(artistName: string): Promise<string | null> {
  if (!DISCOGS_ENABLED || discogsDead) return null
  try {
    const searchUrl = `https://api.discogs.com/database/search?q=${encodeURIComponent(artistName)}&type=artist&per_page=1&token=${DISCOGS_API_TOKEN}`
    const searchRes = await fetchWithTimeout(searchUrl, { headers: { 'User-Agent': EXTERNAL_API_USER_AGENT } }, DISCOGS_TIMEOUT_MS)
    if (!searchRes.ok) {
      discogsFailStreak++
      if (discogsFailStreak >= DISCOGS_FAIL_STREAK_THRESHOLD) {
        discogsDead = true
        console.warn('[artist-image] Discogs désactivé (3 échecs consécutifs)')
      }
      return null
    }
    const searchData = (await searchRes.json()) as DiscogsSearchResult
    const artistId = searchData.results?.[0]?.id
    if (!artistId) return null

    const artistUrl = `https://api.discogs.com/artists/${artistId}?token=${DISCOGS_API_TOKEN}`
    const artistRes = await fetchWithTimeout(artistUrl, { headers: { 'User-Agent': EXTERNAL_API_USER_AGENT } }, DISCOGS_TIMEOUT_MS)
    if (!artistRes.ok) return null
    const artist = (await artistRes.json()) as DiscogsArtist
    const imageUrl = artist.images?.[0]?.uri ?? null
    if (!imageUrl) return null

    discogsFailStreak = 0
    return imageUrl
  } catch {
    discogsFailStreak++
    if (discogsFailStreak >= DISCOGS_FAIL_STREAK_THRESHOLD) {
      discogsDead = true
      console.warn('[artist-image] Discogs désactivé (3 timeouts/erreurs consécutifs)')
    }
    return null
  }
}

// --- MusicBrainz ---

export const EXTERNAL_API_USER_AGENT = 'DespoteHiFi/0.2 ( https://github.com/Akhlan26/despote-app )'

const MUSICBRAINZ_MIN_INTERVAL_MS = 1100

let musicBrainzGate: Promise<unknown> = Promise.resolve()

export function throttleMusicBrainz<T>(task: () => Promise<T>): Promise<T> {
  const prevGate = musicBrainzGate
  let resolveGate: () => void
  const newGate = new Promise<void>((r) => { resolveGate = r })
  musicBrainzGate = newGate
  const run = prevGate.then(async () => {
    try {
      return await task()
    } finally {
      setTimeout(resolveGate!, MUSICBRAINZ_MIN_INTERVAL_MS)
    }
  })
  return run
}

// Exportée pour coreDiscography.ts : même throttle global MusicBrainz (1
// req/s pour TOUT le processus, pas par appelant) — deux gates indépendants
// dépasseraient la politique de MusicBrainz dès que les deux modules
// appellent l'API la même seconde.
export async function musicBrainzJson<T>(url: string): Promise<T | null> {
  return throttleMusicBrainz(async () => {
    const res = await fetchWithTimeout(url, { headers: { 'User-Agent': EXTERNAL_API_USER_AGENT } })
    if (!res.ok) return null
    return (await res.json()) as T
  })
}

function extractWikipediaTitle(wikipediaUrl: string): string | null {
  try {
    const parsed = new URL(wikipediaUrl)
    const match = parsed.pathname.match(/^\/wiki\/(.+)$/)
    return match ? decodeURIComponent(match[1]) : null
  } catch {
    return null
  }
}

async function fetchWikipediaImage(wikipediaUrl: string): Promise<string | null> {
  let domain: string
  let title: string | null
  try {
    domain = new URL(wikipediaUrl).hostname
    title = extractWikipediaTitle(wikipediaUrl)
  } catch {
    return null
  }
  if (!title) return null
  try {
    const summary = await externalJson<{
      thumbnail?: { source: string }
      originalimage?: { source: string }
    }>(`https://${domain}/api/rest_v1/page/summary/${encodeURIComponent(title)}`)
    return summary?.thumbnail?.source ?? summary?.originalimage?.source ?? null
  } catch {
    return null
  }
}

interface MusicBrainzCandidate {
  id: string
  name: string
  score?: number
  'sort-name'?: string
  aliases?: { name?: string }[]
}

function musicBrainzNameVariants(candidate: MusicBrainzCandidate): string[] {
  const variants = [candidate.name, candidate['sort-name']]
  for (const alias of candidate.aliases ?? []) variants.push(alias.name)
  return variants.filter((v): v is string => Boolean(v))
}

// Recherche simple : retourne le MBID et le nom pour un nom d'artiste,
// sans descendre dans l'arbre Wikidata/Commons. Utilisé par le backfill
// paresseux (on ne veut QUE le MBID, pas un portrait).
async function resolveMusicBrainzMbid(artistName: string): Promise<{ mbid: string; name: string } | null> {
  try {
    const search = await musicBrainzJson<{ artists?: MusicBrainzCandidate[] }>(
      `https://musicbrainz.org/ws/2/artist/?query=artist:${encodeURIComponent(artistName)}&fmt=json&limit=10`,
    )
    if (!search?.artists?.length) return null

    const rawLower = artistName.trim().toLowerCase()
    const needle = normalizeArtist(artistName)

    let best: MusicBrainzCandidate | null = null
    for (const c of search.artists) {
      if (musicBrainzNameVariants(c).some((v) => v.trim().toLowerCase() === rawLower)) {
        best = c
        break
      }
    }
    if (!best) {
      for (const c of search.artists) {
        if (musicBrainzNameVariants(c).some((v) => normalizeArtist(v) === needle)) {
          best = c
          break
        }
      }
    }
    if (!best) {
      for (const c of search.artists) {
        if (musicBrainzNameVariants(c).some((v) => jaroWinkler(needle, normalizeArtist(v)) >= 0.92)) {
          best = c
          break
        }
      }
    }
    if (!best) return null
    return { mbid: best.id, name: best.name }
  } catch {
    return null
  }
}

// Résolution complète : MBID → portrait (Wikidata P18 / Wikipedia thumbnail).
// Retourne un ArtistImageCandidate (URL + source + attribution) ou null.
async function fetchFromMusicBrainz(artistName: string): Promise<ArtistImageCandidate | null> {
  try {
    const search = await musicBrainzJson<{ artists?: MusicBrainzCandidate[] }>(
      `https://musicbrainz.org/ws/2/artist/?query=artist:${encodeURIComponent(artistName)}&fmt=json&limit=10`,
    )
    if (!search?.artists?.length) return null

    const rawLower = artistName.trim().toLowerCase()
    const needle = normalizeArtist(artistName)

    let mbid: string | null = null
    for (const c of search.artists) {
      if (musicBrainzNameVariants(c).some((v) => v.trim().toLowerCase() === rawLower)) {
        mbid = c.id
        break
      }
    }
    if (!mbid) {
      for (const c of search.artists) {
        if (musicBrainzNameVariants(c).some((v) => normalizeArtist(v) === needle)) {
          mbid = c.id
          break
        }
      }
    }
    if (!mbid) {
      for (const c of search.artists) {
        if (musicBrainzNameVariants(c).some((v) => jaroWinkler(needle, normalizeArtist(v)) >= 0.92)) {
          mbid = c.id
          break
        }
      }
    }
    if (!mbid) return null

    const artist = await musicBrainzJson<{ relations?: { type: string; url?: { resource?: string } }[] }>(
      `https://musicbrainz.org/ws/2/artist/${mbid}?inc=url-rels&fmt=json`,
    )

    const wikidataUrl = artist?.relations?.find((r) => r.type === 'wikidata')?.url?.resource
    const qid = wikidataUrl?.split('/').pop()
    if (qid && /^Q\d+$/.test(qid)) {
      const entity = await externalJson<{
        entities?: Record<string, { claims?: { P18?: { mainsnak?: { datavalue?: { value?: string } } }[] } }>
      }>(`https://www.wikidata.org/wiki/Special:EntityData/${qid}.json`)
      const fileName = entity?.entities?.[qid]?.claims?.P18?.[0]?.mainsnak?.datavalue?.value
      if (fileName) {
        return {
          url: `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(fileName.replace(/ /g, '_'))}?width=640`,
          source: 'musicbrainz-commons',
          attribution: await fetchCommonsAttribution(fileName),
        }
      }
    }

    const wikipediaUrl = artist?.relations?.find((r) => r.type === 'wikipedia')?.url?.resource
    if (wikipediaUrl) {
      const thumb = await fetchWikipediaImage(wikipediaUrl)
      if (thumb) return { url: thumb, source: 'wikipedia', attribution: { sourceUrl: wikipediaUrl } }
    }

    return null
  } catch {
    return null
  }
}

// --- Sources propriétaires ---

// Exportée : même gate réutilisé par la vérification croisée de discographie
// (discographyVerification.ts) — Deezer/iTunes sont les mêmes sources
// propriétaires (CGU limitant l'usage commercial, cf. 00_PHASE3_INDEX.md §F)
// que pour les portraits, un seul réglage pour les deux usages.
export function proprietarySourcesEnabled(): boolean {
  try {
    return getAppState('artistImageProprietarySources') !== 'off'
  } catch {
    return true
  }
}

const DEEZER_BLANK_IMAGE_HASH = 'd41d8cd98f00b204e9800998ecf8427e'

async function fetchFromDeezer(artistName: string): Promise<ArtistImageCandidate | null> {
  const data = await externalJson<{
    data?: { name?: string; picture_xl?: string; picture_big?: string }[]
  }>(`https://api.deezer.com/search/artist?q=${encodeURIComponent(artistName)}&limit=5`, DEEZER_TIMEOUT_MS)
  const needle = normalizeArtist(artistName)
  for (const candidate of data?.data ?? []) {
    if (!candidate.name || normalizeArtist(candidate.name) !== needle) continue
    const url = candidate.picture_xl || candidate.picture_big
    if (url && !url.includes(DEEZER_BLANK_IMAGE_HASH)) return { url, source: 'deezer' }
  }
  return null
}

async function fetchFromITunes(artistName: string): Promise<ArtistImageCandidate | null> {
  const search = await externalJson<{ results?: { artistName?: string; artistId?: number }[] }>(
    `https://itunes.apple.com/search?term=${encodeURIComponent(artistName)}&entity=musicArtist&limit=5`,
    ITUNES_TIMEOUT_MS,
  )
  const needle = normalizeArtist(artistName)
  const hit = (search?.results ?? []).find((r) => r.artistName && normalizeArtist(r.artistName) === needle)
  if (!hit?.artistId) return null

  const albums = await externalJson<{ results?: { artworkUrl100?: string }[] }>(
    `https://itunes.apple.com/lookup?id=${hit.artistId}&entity=album&limit=1`,
    ITUNES_TIMEOUT_MS,
  )
  const artwork = (albums?.results ?? []).find((r) => r.artworkUrl100)?.artworkUrl100
  if (!artwork) return null
  return { url: artwork.replace(/\/\d+x\d+bb\.jpg$/, '/600x600bb.jpg'), source: 'itunes' }
}

// --- Pipeline de résolution de portrait ---

async function fetchArtistImageUrl(artistName: string): Promise<ArtistImageCandidate | null> {
  if (THEAUDIODB_ENABLED) {
    const audioDb = await fetchFromTheAudioDb(artistName)
    if (audioDb && /^https?:\/\//.test(audioDb)) return { url: audioDb, source: 'theaudiodb' }
  }

  const mb = await fetchFromMusicBrainz(artistName)
  if (mb) return mb

  if (DISCOGS_ENABLED) {
    const dg = await fetchFromDiscogs(artistName)
    if (dg) return { url: dg, source: 'discogs' }
  }

  if (proprietarySourcesEnabled()) {
    const dz = await fetchFromDeezer(artistName)
    if (dz) return dz

    const it = await fetchFromITunes(artistName)
    if (it) return it
  }

  return null
}

// --- Cache disque ---

function artistImageCacheDir(): string {
  return path.join(getProfileDataDir(getActiveProfile().id), 'artist-image-cache')
}

// Cache disque pour les pochettes d'album issues de Cover Art Archive.
// Même schéma que les portraits : dossier dédié, {id}_{hash}.img + .meta.
function albumCoverCacheDir(): string {
  return path.join(getProfileDataDir(getActiveProfile().id), 'album-cover-cache')
}

let diskCacheIndex: Map<number, string> | null = null

function invalidateDiskCacheIndex(): void {
  diskCacheIndex = null
}

async function getDiskCacheIndex(): Promise<Map<number, string>> {
  if (diskCacheIndex) return diskCacheIndex
  const index = new Map<number, string>()
  try {
    for (const name of await fs.readdir(artistImageCacheDir())) {
      if (!name.endsWith('.img')) continue
      const id = Number(name.slice(0, name.indexOf('_')))
      if (Number.isInteger(id) && id > 0) index.set(id, name)
    }
  } catch {
    // Dossier pas encore créé
  }
  diskCacheIndex = index
  return index
}

async function diskCachedImage(artistId: number): Promise<{ path: string; contentType: string } | null> {
  const name = (await getDiskCacheIndex()).get(artistId)
  if (!name) return null
  const filePath = path.join(artistImageCacheDir(), name)
  const meta = await cacheMetaRead(filePath)
  return meta ? { path: filePath, contentType: meta.contentType } : null
}

function cacheFilePath(dir: string, subjectId: number, imageUrl: string): string {
  const hash = crypto.createHash('sha256').update(imageUrl).digest('hex').slice(0, 8)
  return path.join(dir, `${subjectId}_${hash}.img`)
}

interface ArtistImageMeta {
  contentType: string
  source?: ArtistImageSource
  attribution?: ArtistImageAttribution
}

async function cacheMetaWrite(cachePath: string, meta: ArtistImageMeta): Promise<void> {
  await fs.writeFile(`${cachePath}.meta`, JSON.stringify(meta), 'utf-8')
}

async function cacheMetaRead(cachePath: string): Promise<ArtistImageMeta | null> {
  try {
    const raw = await fs.readFile(`${cachePath}.meta`, 'utf-8')
    const parsed = JSON.parse(raw) as ArtistImageMeta
    return typeof parsed?.contentType === 'string' ? parsed : null
  } catch {
    return null
  }
}

// --- Repli local (pochette de titre déjà téléchargé) ---

const localCoverMemo = new Map<number, { path: string; contentType: string } | null>()

async function localCoverForArtist(
  db: Database.Database,
  artistId: number,
): Promise<{ path: string; contentType: string } | null> {
  if (localCoverMemo.has(artistId)) return localCoverMemo.get(artistId)!

  const rows = db
    .prepare(
      `SELECT id FROM tracks
       WHERE artist_id = ? AND file_path IS NOT NULL
       ORDER BY id LIMIT 20`,
    )
    .all(artistId) as { id: number }[]

  for (const { id } of rows) {
    const cover = await getTrackCoverFile(id)
    if (cover) {
      localCoverMemo.set(artistId, cover)
      return cover
    }
  }
  localCoverMemo.set(artistId, null)
  return null
}

// --- Cover Art Archive (pochettes d'album) ---

export async function fetchCoverArtArchive(mbidReleaseGroup: string): Promise<{ path: string; contentType: string } | null> {
  const url = `https://coverartarchive.org/release-group/${mbidReleaseGroup}/front-500`
  const hash = crypto.createHash('sha256').update(url).digest('hex').slice(0, 8)
  const dir = albumCoverCacheDir()
  const filePath = path.join(dir, `ca_${mbidReleaseGroup.slice(0, 12)}_${hash}.img`)

  try {
    await fs.access(filePath)
    const meta = await cacheMetaRead(filePath)
    if (meta) return { path: filePath, contentType: meta.contentType }
  } catch {
    // pas encore en cache
  }

  let res: Response
  try {
    res = await fetchWithTimeout(url, { headers: { 'User-Agent': EXTERNAL_API_USER_AGENT } })
  } catch {
    return null
  }
  if (!res.ok) return null

  const buffer = Buffer.from(await res.arrayBuffer())
  const contentType = res.headers.get('content-type') ?? 'image/jpeg'
  if (!contentType.startsWith('image/')) return null

  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(filePath, buffer)
  await cacheMetaWrite(filePath, { contentType })
  return { path: filePath, contentType }
}

// --- Repli croisé portrait ↔ pochette ---

// Récupère la pochette d'un album de l'artiste comme repli pour le portrait.
async function albumCoverFallbackForArtist(artistId: number): Promise<{ path: string; contentType: string } | null> {
  const db = getDb()
  // Priorité aux albums les plus récents (par id décroissant = derniers ajoutés).
  const albums = db
    .prepare(
      `SELECT a.id AS albumId
       FROM albums a
       JOIN tracks t ON t.album_id = a.id
       WHERE a.artist_id = ? AND t.file_path IS NOT NULL
       GROUP BY a.id
       ORDER BY a.id DESC
       LIMIT 10`,
    )
    .all(artistId) as { albumId: number }[]

  for (const { albumId } of albums) {
    // Cherche d'abord un cover art archivé pour cet album via son release-group MBID.
    const mbidKey = `core:album-release-group-mbid:${albumId}`
    const rgCache = db.prepare('SELECT payload_json AS json FROM api_cache WHERE cache_key = ?').get(mbidKey) as { json: string } | undefined
    if (rgCache) {
      try {
        const { mbid } = JSON.parse(rgCache.json) as { mbid: string }
        const cover = await fetchCoverArtArchive(mbid)
        if (cover) return cover
      } catch {
        // JSON corrompu, on passe au suivant
      }
    }

    // Repli : pochette embarquée dans les fichiers de l'album.
    const tracks = db
      .prepare('SELECT id FROM tracks WHERE album_id = ? AND file_path IS NOT NULL ORDER BY id LIMIT 5')
      .all(albumId) as { id: number }[]
    for (const { id } of tracks) {
      const cover = await getTrackCoverFile(id)
      if (cover) return cover
    }
  }
  return null
}

// Récupère le portrait de l'artiste comme repli pour une pochette d'album manquante.
export async function artistPortraitFallbackForAlbum(artistId: number): Promise<{ path: string; contentType: string } | null> {
  const override = await getUserArtistOverride(artistId)
  if (override) return override

  const cached = await diskCachedImage(artistId)
  if (cached) return cached

  return localCoverForArtist(getDb(), artistId)
}

// --- Migration vieux cache ---

let oldCacheCleanedUp = false

async function cleanupOldArtistImageCache(): Promise<void> {
  if (oldCacheCleanedUp) return
  oldCacheCleanedUp = true
  const dir = artistImageCacheDir()
  invalidateDiskCacheIndex()
  try {
    const files = await fs.readdir(dir)
    const imgFiles = new Set(files.filter((f) => f.endsWith('.img')))
    for (const name of files) {
      if (/^\d+\.\w+$/.test(name) && !name.includes('_')) {
        await fs.rm(path.join(dir, name), { force: true })
        continue
      }
      if (name.endsWith('.img.meta')) {
        const imgName = name.replace(/\.meta$/, '')
        if (!imgFiles.has(imgName)) {
          await fs.rm(path.join(dir, name), { force: true })
        }
      }
    }
  } catch {
    // rien à nettoyer
  }
}

// --- Conversion de l'ancien format de cache ---

function asCandidate(payload: ArtistImageCandidate | string | null): ArtistImageCandidate | null {
  if (!payload) return null
  if (typeof payload === 'string') return { url: payload, source: 'musicbrainz-commons' }
  return typeof payload.url === 'string' ? payload : null
}

async function downloadArtistImage(
  artistId: number,
  candidate: ArtistImageCandidate,
): Promise<{ file: { path: string; contentType: string } | null; permanentFailure: boolean }> {
  const dir = artistImageCacheDir()
  const filePath = cacheFilePath(dir, artistId, candidate.url)

  try {
    await fs.access(filePath)
    const meta = await cacheMetaRead(filePath)
    if (meta) return { file: { path: filePath, contentType: meta.contentType }, permanentFailure: false }
  } catch {
    // pas encore en cache
  }

  let res: Response
  try {
    res = await fetchWithTimeout(candidate.url)
  } catch {
    return { file: null, permanentFailure: false }
  }
  if (!res.ok) return { file: null, permanentFailure: true }

  const buffer = Buffer.from(await res.arrayBuffer())
  const contentType = res.headers.get('content-type') ?? 'image/jpeg'
  if (!contentType.startsWith('image/')) return { file: null, permanentFailure: true }

  await fs.mkdir(dir, { recursive: true })
  try {
    const oldFiles = await fs.readdir(dir)
    for (const name of oldFiles) {
      if (name.startsWith(`${artistId}_`) || name.startsWith(`${artistId}.`)) {
        await fs.rm(path.join(dir, name), { force: true })
      }
    }
  } catch {
    // best-effort
  }

  await fs.writeFile(filePath, buffer)
  await cacheMetaWrite(filePath, {
    contentType,
    source: candidate.source,
    ...(candidate.attribution ? { attribution: candidate.attribution } : {}),
  })
  invalidateDiskCacheIndex()
  return { file: { path: filePath, contentType }, permanentFailure: false }
}

// --- API publique de portraits ---

// VOIE RAPIDE : disque uniquement, aucun accès réseau.
// Ordre : override utilisateur > portrait dédié en cache > repli pochette d'album > localCoverForArtist > null
export async function getArtistImageFileFast(
  artistId: number,
): Promise<{ path: string; contentType: string } | null> {
  const override = await getUserArtistOverride(artistId)
  if (override) return override

  const cached = await diskCachedImage(artistId)
  if (cached) return cached

  const albumCover = await albumCoverFallbackForArtist(artistId)
  if (albumCover) return albumCover

  return localCoverForArtist(getDb(), artistId)
}

// VOIE COMPLÈTE : réseau autorisé (résolution complète du portrait).
export async function getArtistImageFile(artistId: number): Promise<{ path: string; contentType: string } | null> {
  await cleanupOldArtistImageCache()

  const override = await getUserArtistOverride(artistId)
  if (override) return override

  const db = getDb()
  const row = db.prepare('SELECT name FROM artists WHERE id = ?').get(artistId) as { name: string } | undefined
  if (!row) return null

  // Backfill MBID paresseux si l'artiste n'en a pas encore.
  await ensureArtistMbid(db, artistId, row.name)

  const cacheKey = `core:artist-image-url:${artistId}`
  const cached = readCache<ArtistImageCandidate | string | null>(db, cacheKey)
  let candidate: ArtistImageCandidate | null
  if (cached?.isFresh) {
    candidate = asCandidate(cached.payload)
  } else {
    try {
      candidate = await fetchArtistImageUrl(row.name)
    } catch {
      candidate = asCandidate(cached?.payload ?? null)
    }
    try {
      writeCache(db, cacheKey, candidate)
    } catch {
      // non bloquant
    }
  }

  if (candidate) {
    const { file, permanentFailure } = await downloadArtistImage(artistId, candidate)
    if (file) return file
    if (permanentFailure) {
      try {
        writeCache(db, cacheKey, null)
      } catch {
        // non bloquant
      }
    }
  }

  // Repli : pochette d'un album de l'artiste.
  const albumCover = await albumCoverFallbackForArtist(artistId)
  if (albumCover) return albumCover

  return await localCoverForArtist(db, artistId)
}

// --- Backfill paresseux MBID ---

export async function ensureArtistMbid(
  db: Database.Database,
  artistId: number,
  artistName: string,
): Promise<string | null> {
  const existing = db.prepare('SELECT mbid FROM artists WHERE id = ?').get(artistId) as { mbid: string | null } | undefined
  if (existing?.mbid) return existing.mbid

  const cacheKey = `core:artist-mbid:${artistId}`
  const cached = readCache<string | null>(db, cacheKey)
  if (cached?.isFresh) return cached.payload

  try {
    const result = await resolveMusicBrainzMbid(artistName)
    const mbid = result?.mbid ?? null
    try {
      writeCache(db, cacheKey, mbid)
    } catch {
      // non bloquant
    }
    if (mbid) {
      db.prepare('UPDATE artists SET mbid = ? WHERE id = ?').run(mbid, artistId)
    }
    return mbid
  } catch {
    try {
      writeCache(db, cacheKey, null)
    } catch {
      // non bloquant
    }
    return null
  }
}

// --- Overrides utilisateur ---

function userOverridesDir(): string {
  return path.join(getProfileDataDir(getActiveProfile().id), 'user-overrides')
}

// Migration one-shot des anciens portraits custom (artist-custom/*)
// vers le nouveau dossier user-overrides/artists/. À exécuter une seule
// fois au premier accès get/set.
let customMigrationDone = false

async function migrateOldCustomArtists(): Promise<void> {
  if (customMigrationDone) return
  customMigrationDone = true
  const oldDir = path.join(getProfileDataDir(getActiveProfile().id), 'artist-custom')
  const newDir = path.join(userOverridesDir(), 'artists')
  try {
    const files = await fs.readdir(oldDir)
    if (files.length === 0) return
    await fs.mkdir(newDir, { recursive: true })
    for (const name of files) {
      const match = name.match(/^(\d+)(\.\w+)$/)
      if (!match) continue
      const artistId = match[1]
      const oldPath = path.join(oldDir, name)
      const dest = path.join(newDir, `${artistId}.img`)
      // Ne pas écraser un override déjà existant dans le nouveau dossier.
      try {
        await fs.access(dest)
        // L'override existe déjà, on nettoie juste l'ancien fichier.
        await fs.rm(oldPath, { force: true })
      } catch {
        // Pas encore de fichier dans user-overrides, on migre.
        const ext = match[2].toLowerCase()
        const contentType = COVER_EXT_CONTENT_TYPE[ext] ?? 'image/jpeg'
        await fs.copyFile(oldPath, dest)
        await cacheMetaWrite(dest, { contentType })
        await fs.rm(oldPath, { force: true })
      }
    }
    // Nettoie le dossier artist-custom s'il est vide.
    const remaining = await fs.readdir(oldDir)
    if (remaining.length === 0) await fs.rmdir(oldDir)
  } catch {
    // Le dossier artist-custom n'existe pas ou plus — rien à migrer.
  }
}

export async function getUserArtistOverride(
  artistId: number,
): Promise<{ path: string; contentType: string } | null> {
  await migrateOldCustomArtists()
  const dir = path.join(userOverridesDir(), 'artists')
  const imgPath = path.join(dir, `${artistId}.img`)
  try {
    await fs.access(imgPath)
    const meta = await cacheMetaRead(imgPath)
    return { path: imgPath, contentType: meta?.contentType ?? 'image/jpeg' }
  } catch {
    return null
  }
}

export async function setUserArtistOverride(artistId: number, sourceFilePath: string): Promise<void> {
  await migrateOldCustomArtists()
  const dir = path.join(userOverridesDir(), 'artists')
  await fs.mkdir(dir, { recursive: true })
  const dest = path.join(dir, `${artistId}.img`)
  const ext = path.extname(sourceFilePath).toLowerCase()
  const contentType = COVER_EXT_CONTENT_TYPE[ext] ?? 'image/jpeg'

  // Supprime l'ancien override + .meta
  await fs.rm(dest, { force: true })
  await fs.rm(`${dest}.meta`, { force: true })

  await fs.copyFile(sourceFilePath, dest)
  await cacheMetaWrite(dest, { contentType, source: undefined })
}

export async function removeUserArtistOverride(artistId: number): Promise<void> {
  const dir = path.join(userOverridesDir(), 'artists')
  const imgPath = path.join(dir, `${artistId}.img`)
  await fs.rm(imgPath, { force: true })
  await fs.rm(`${imgPath}.meta`, { force: true })
}

export async function getUserAlbumOverride(
  albumId: number,
): Promise<{ path: string; contentType: string } | null> {
  const dir = path.join(userOverridesDir(), 'albums')
  const imgPath = path.join(dir, `${albumId}.img`)
  try {
    await fs.access(imgPath)
    const meta = await cacheMetaRead(imgPath)
    return { path: imgPath, contentType: meta?.contentType ?? 'image/jpeg' }
  } catch {
    return null
  }
}

export async function setUserAlbumOverride(albumId: number, sourceFilePath: string): Promise<void> {
  const dir = path.join(userOverridesDir(), 'albums')
  await fs.mkdir(dir, { recursive: true })
  const dest = path.join(dir, `${albumId}.img`)
  const ext = path.extname(sourceFilePath).toLowerCase()
  const contentType = COVER_EXT_CONTENT_TYPE[ext] ?? 'image/jpeg'

  await fs.rm(dest, { force: true })
  await fs.rm(`${dest}.meta`, { force: true })

  await fs.copyFile(sourceFilePath, dest)
  await cacheMetaWrite(dest, { contentType })
}

export async function removeUserAlbumOverride(albumId: number): Promise<void> {
  const dir = path.join(userOverridesDir(), 'albums')
  const imgPath = path.join(dir, `${albumId}.img`)
  await fs.rm(imgPath, { force: true })
  await fs.rm(`${imgPath}.meta`, { force: true })
}

// --- Rétrocompatibilité avec l'ancienne API de portraits custom ---

export async function getArtistCustomImage(
  artistId: number,
): Promise<{ path: string; contentType: string } | null> {
  return getUserArtistOverride(artistId)
}

export async function setArtistCustomImage(artistId: number, sourcePath: string): Promise<void> {
  await setUserArtistOverride(artistId, sourcePath)
}

export async function removeArtistCustomImage(artistId: number): Promise<void> {
  await removeUserArtistOverride(artistId)
}

// --- Rafraîchissement ---

export async function refreshArtistImage(artistId: number): Promise<boolean> {
  const db = getDb()
  db.prepare('DELETE FROM api_cache WHERE cache_key = ?').run(`core:artist-image-url:${artistId}`)
  localCoverMemo.delete(artistId)
  const cacheDir = artistImageCacheDir()
  invalidateDiskCacheIndex()
  try {
    const files = await fs.readdir(cacheDir)
    for (const name of files) {
      if (name.startsWith(`${artistId}_`) || name.startsWith(`${artistId}.`)) {
        await fs.rm(path.join(cacheDir, name), { force: true })
      }
    }
  } catch {
    // best-effort
  }
  const result = await getArtistImageFile(artistId)
  return result !== null
}

// --- Sync groupée ---

let imageSyncInFlight = false
let imageSyncStopRequested = false

export function isArtistImageSyncing(): boolean {
  return imageSyncInFlight
}

export function requestArtistImageSyncStop(): void {
  imageSyncStopRequested = true
}

export interface ArtistImageSyncProgress {
  done: number
  total: number
  found: number
  currentArtist: string
}

export interface ArtistImageSyncResult {
  reason: 'done' | 'stopped'
  total: number
  found: number
  missing: number
}

export async function syncAllArtistImages(
  onProgress?: (progress: ArtistImageSyncProgress) => void,
): Promise<ArtistImageSyncResult> {
  imageSyncInFlight = true
  imageSyncStopRequested = false
  try {
    const db = getDb()
    const artists = db.prepare('SELECT id, name FROM artists ORDER BY name').all() as {
      id: number
      name: string
    }[]
    const index = await getDiskCacheIndex()

    const pending = artists.filter((a) => !index.has(a.id))

    let done = 0
    let found = 0
    for (const artist of pending) {
      if (imageSyncStopRequested) {
        return { reason: 'stopped', total: pending.length, found, missing: pending.length - done }
      }
      onProgress?.({ done, total: pending.length, found, currentArtist: artist.name })
      try {
        const image = await getArtistImageFile(artist.id)
        if (image && (await getDiskCacheIndex()).has(artist.id)) found++
      } catch {
        // continue
      }
      done++
    }

    onProgress?.({ done, total: pending.length, found, currentArtist: '' })
    return { reason: 'done', total: pending.length, found, missing: pending.length - found }
  } finally {
    imageSyncInFlight = false
    imageSyncStopRequested = false
  }
}

// --- Crédits ---

export async function getArtistImageCredit(
  artistId: number,
): Promise<{ source: ArtistImageSource; attribution?: ArtistImageAttribution } | null> {
  const match = (await getDiskCacheIndex()).get(artistId)
  if (!match) return null
  const meta = await cacheMetaRead(path.join(artistImageCacheDir(), match))
  if (!meta?.source) return null
  return { source: meta.source, ...(meta.attribution ? { attribution: meta.attribution } : {}) }
}
