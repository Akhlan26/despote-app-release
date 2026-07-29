import fs from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import type Database from 'better-sqlite3-multiple-ciphers'
import { getDb } from '../db/connection'
import {
  fetchArtistAlbums,
  fetchAlbumTracks,
  fetchFullTrack,
  spotifyFetch,
  SpotifyRateLimitedError,
  type SpotifyArtistAlbum,
  type SpotifyAlbumTrackSimplified,
} from '../spotify/api'
import { upsertTrack } from '../import/spotifyImport'
import { normalizeArtist, jaroWinkler } from './dedupEngine'
import { getTrackCoverFile, COVER_EXT_CONTENT_TYPE } from './tracks'
import { getActiveProfile } from '../profiles/activeProfile'
import { getProfileDataDir } from '../profiles/profileStore'
import { getAppState } from './appState'

// Cache TTL 7 jours (module 04 §2) : la page artiste/album se rouvre offline
// sans assommer l'API à chaque affichage — un bouton "actualiser" manuel
// (forceRefresh) court-circuite le TTL pour l'utilisateur qui veut du frais
// tout de suite.
const CACHE_TTL_MS = 5 * 365 * 24 * 60 * 60 * 1000
// TTL des ÉCHECS (payload null) : 24 h, contre 5 min auparavant. À 5 min,
// tout artiste sans portrait relançait la chaîne externe complète à chaque
// réaffichage de la grille — avec l'ancienne source SPARQL à 10 s de timeout,
// une grille de 150 artistes non couverts passait son temps à re-piocher dans
// le vide. Un artiste absent de MusicBrainz/Deezer/iTunes ne va pas y
// apparaître dans les cinq minutes ; une journée est la bonne échelle, et le
// bouton « actualiser » de la page Artiste court-circuite ce TTL à la demande.
const CACHE_TTL_NULL_MS = 24 * 60 * 60 * 1000
const FETCH_TIMEOUT_MS = 10_000
const DEEZER_TIMEOUT_MS = 6000
const ITUNES_TIMEOUT_MS = 6000

// Provenance d'un portrait, transportée depuis la source jusqu'au fichier
// .meta du cache disque. `attribution` n'est renseignée que pour les images
// Wikimedia Commons : leurs licences (CC BY, CC BY-SA…) EXIGENT de citer
// l'auteur et la licence dès qu'on redistribue l'image — sans conséquence en
// usage strictement privé, mais indispensable dès lors que l'app est
// distribuée ou vendue. Les autres sources ne sont pas redistribuables sous
// licence libre de toute façon : pour elles la question ne se pose pas dans
// les mêmes termes, seul le nom de la source est conservé.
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

export class ArtistNotLinkedError extends Error {
  constructor() {
    super("Cet artiste n'est lié à aucun identifiant Spotify connu (aucun titre importé avec ses métadonnées).")
    this.name = 'ArtistNotLinkedError'
  }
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
     ON CONFLICT(cache_key) DO UPDATE SET payload_json = excluded.payload_json, fetched_at = excluded.fetched_at`,
  ).run({ key: cacheKey, json: JSON.stringify(payload), fetchedAt })
  return fetchedAt
}

// Rattrapage paresseux (doc §2) pour un artiste que la migration n'a pas pu
// backfiller (aucun track avec spotify_metadata_json à ce moment-là — import
// fait depuis) : même logique que la migration, mais à la demande plutôt
// qu'une fois pour toutes. Zéro appel réseau ici — un artiste qui n'a
// toujours aucun titre avec métadonnées reste non lié (ArtistNotLinkedError
// côté appelant), pas de recherche Spotify par nom (hors périmètre, risque de
// mauvais rapprochement entre homonymes — exactement ce que ce module corrige).
// Format réel d'un id Spotify (22 caractères base62) — même motif que
// SPOTIFY_ID_PATTERN côté main.ts, dupliqué ici plutôt que partagé (ce
// fichier ne dépend pas de main.ts). Un id stocké/déduit qui ne correspond
// pas à cette forme n'est jamais transmis à l'API : mieux vaut un artiste
// traité "non lié" (rattrapage paresseux retenté plus tard) qu'un appel
// réseau voué à un 400 (trouvé en test manuel le 27/07/2026, cf. Journal).
const SPOTIFY_ID_SHAPE = /^[A-Za-z0-9]{22}$/

function resolveSpotifyArtistId(db: Database.Database, artistId: number): string | null {
  const row = db.prepare('SELECT spotify_artist_id AS id FROM artists WHERE id = ?').get(artistId) as
    | { id: string | null }
    | undefined
  // Valeur déjà posée ET bien formée : utilisée telle quelle. Sinon (jamais
  // posée, OU posée mais invalide — ex. backfill historique bogué) on
  // retente la dérivation ci-dessous plutôt que de rester bloqué dessus pour
  // toujours : auto-réparant, pas juste "échoue proprement une fois".
  if (row?.id && SPOTIFY_ID_SHAPE.test(row.id)) return row.id

  const candidate = db
    .prepare(
      `SELECT spotify_metadata_json AS json FROM tracks
       WHERE artist_id = ? AND spotify_metadata_json IS NOT NULL
       ORDER BY id LIMIT 1`,
    )
    .get(artistId) as { json: string } | undefined
  if (!candidate) return null

  try {
    const parsed = JSON.parse(candidate.json) as { artists?: { id?: string }[] }
    const spotifyArtistId = parsed.artists?.[0]?.id
    if (!spotifyArtistId || !SPOTIFY_ID_SHAPE.test(spotifyArtistId)) return null
    // Pas de garde "AND spotify_artist_id IS NULL" : écrase aussi une valeur
    // déjà posée mais invalide (cas d'auto-réparation ci-dessus). Toujours
    // protégé par idx_artists_spotify_id (unique partiel) — si un autre
    // artiste local a déjà cet id, l'UPDATE échoue et le catch renvoie null
    // plutôt que planter l'affichage de sa page.
    db.prepare('UPDATE artists SET spotify_artist_id = ? WHERE id = ?').run(spotifyArtistId, artistId)
    return spotifyArtistId
  } catch {
    return null
  }
}

// Symétrique de resolveSpotifyArtistId, mais pour un album LOCAL (clic sur le
// nom d'album déjà affiché dans TrackTable/PlaylistView) : la table locale
// `albums` n'a pas de colonne spotify_album_id (contrairement à `artists`),
// l'id Spotify d'un album ne vit que dans spotify_metadata_json.album.id des
// titres qui le composent — pas besoin de backfill/index dédié, un album a
// rarement plus de 2-3 titres locaux à vérifier.
function resolveSpotifyAlbumId(db: Database.Database, albumId: number): string | null {
  const candidate = db
    .prepare(
      `SELECT spotify_metadata_json AS json FROM tracks
       WHERE album_id = ? AND spotify_metadata_json IS NOT NULL
       ORDER BY id LIMIT 1`,
    )
    .get(albumId) as { json: string } | undefined
  if (!candidate) return null

  try {
    const parsed = JSON.parse(candidate.json) as { album?: { id?: string } }
    const spotifyAlbumId = parsed.album?.id
    return spotifyAlbumId && SPOTIFY_ID_SHAPE.test(spotifyAlbumId) ? spotifyAlbumId : null
  } catch {
    return null
  }
}

// Résolution locale → Spotify pour la navigation depuis une ligne déjà
// affichée (pas de cache, pas de réseau — une lecture DB + un JSON.parse).
export function resolveAlbumSpotifyId(albumId: number): string | null {
  return resolveSpotifyAlbumId(getDb(), albumId)
}

// Tous les spotify_id locaux (bibliothèque entière) : sert à marquer présent/
// fantôme sur une page Album, quel que soit l'album (y compris un album
// jamais lié en local, cf. resolveSpotifyAlbumId ci-dessus). Un simple tableau
// de strings sur l'index UNIQUE déjà existant (schema.ts) — négligeable même
// pour une bibliothèque de plusieurs milliers de titres (cf. test manuel #6
// du module 01), pas besoin de le scoper par album pour un aussi petit coût.
export function getLocalSpotifyTrackIds(): string[] {
  const db = getDb()
  const rows = db.prepare('SELECT spotify_id AS id FROM tracks WHERE spotify_id IS NOT NULL').all() as {
    id: string
  }[]
  return rows.map((r) => r.id)
}

export interface ArtistSummary {
  id: number
  name: string
  trackCount: number
  downloadedCount: number
}

// Page "Artistes" (module 04) : liste tous les artistes ayant au moins un
// titre local, lecture seule (JOIN, pas LEFT JOIN — exclut un artiste
// orphelin sans plus aucun titre). Aucun appel réseau, contrairement à
// getArtistDiscography ci-dessous qui résout la discographie D'UN artiste
// précis via l'API Spotify.
export function listArtists(): ArtistSummary[] {
  const db = getDb()
  return db
    .prepare(
      `SELECT
         a.id AS id, a.name AS name,
         count(t.id) AS trackCount,
         count(CASE WHEN t.file_path IS NOT NULL THEN 1 END) AS downloadedCount
       FROM artists a
       JOIN tracks t ON t.artist_id = a.id
       GROUP BY a.id
       ORDER BY a.name`,
    )
    .all() as ArtistSummary[]
}

export interface DiscographyResult {
  albums: SpotifyArtistAlbum[]
  fetchedAt: string
  stale: boolean
}

// stale=true : cache périmé (> 7j) servi parce que le réseau/l'API a échoué —
// l'appelant (UI) doit afficher le bandeau "données du {fetchedAt}" plutôt
// qu'un écran vide (doc §5, piège "Offline").
export async function getArtistDiscography(artistId: number, forceRefresh = false): Promise<DiscographyResult> {
  const db = getDb()
  const spotifyArtistId = resolveSpotifyArtistId(db, artistId)
  if (!spotifyArtistId) throw new ArtistNotLinkedError()

  const cacheKey = `artist-albums:${spotifyArtistId}`
  const cached = readCache<SpotifyArtistAlbum[]>(db, cacheKey)
  if (cached?.isFresh && !forceRefresh) {
    return { albums: cached.payload, fetchedAt: cached.fetchedAt, stale: false }
  }

  try {
    const albums = await fetchArtistAlbums(spotifyArtistId)
    const fetchedAt = writeCache(db, cacheKey, albums)
    return { albums, fetchedAt, stale: false }
  } catch (err) {
    if (cached) return { albums: cached.payload, fetchedAt: cached.fetchedAt, stale: true }
    throw err
  }
}

let discographySyncInFlight = false

export function isDiscographySyncing(): boolean {
  return discographySyncInFlight
}

export interface DiscographySyncResult {
  reason: 'done' | 'rate-limited'
  total: number
  synced: number
  skipped: number
  retryAfterSeconds?: number
}

// Synchronisation groupée : un seul passage sur toute la bibliothèque plutôt
// qu'un appel réseau par page Artiste visitée. /v1/artists/{id}/albums s'est
// révélé avoir un quota bien plus serré que les autres endpoints Spotify pour
// ce Client ID BYOC en mode Development — visiter un artiste jamais mis en
// cache déclenchait un appel réseau immédiat, et enchaîner plusieurs artistes
// pouvait épuiser ce quota pour des heures (cf. Journal de
// 04_MODULE_PAGES_ARTISTE_ALBUM.md, 27/07/2026). Les artistes déjà en cache
// frais (< 7j, cf. CACHE_TTL_MS) sont ignorés : relancer cette fonction plus
// tard ne refait donc que le travail encore nécessaire, naturellement
// reprenable sans état dédié à persister — même principe que la file de
// téléchargement (download_queue), qui reprend là où elle s'est arrêtée.
export async function syncAllArtistDiscographies(): Promise<DiscographySyncResult> {
  discographySyncInFlight = true
  try {
    const db = getDb()
    const artists = db
      .prepare('SELECT spotify_artist_id AS spotifyArtistId FROM artists WHERE spotify_artist_id IS NOT NULL')
      .all() as { spotifyArtistId: string }[]

    let synced = 0
    let skipped = 0

    for (const artist of artists) {
      if (!SPOTIFY_ID_SHAPE.test(artist.spotifyArtistId)) {
        skipped++
        continue
      }
      const cacheKey = `artist-albums:${artist.spotifyArtistId}`
      if (readCache<SpotifyArtistAlbum[]>(db, cacheKey)?.isFresh) {
        skipped++
        continue
      }

      try {
        const albums = await fetchArtistAlbums(artist.spotifyArtistId)
        writeCache(db, cacheKey, albums)
        synced++
      } catch (err) {
        if (err instanceof SpotifyRateLimitedError) {
          return { reason: 'rate-limited', total: artists.length, synced, skipped, retryAfterSeconds: err.retryAfterSeconds }
        }
        // Échec ponctuel (réseau, id désormais invalide côté Spotify...) : ne
        // bloque pas le reste du passage, comptabilisé comme "ignoré".
        skipped++
      }

      // Pause courte entre deux artistes : bon citoyen de l'API, même
      // raisonnement que le traitement 429 normal de spotifyFetch (api.ts).
      await new Promise((resolve) => setTimeout(resolve, 300))
    }

    return { reason: 'done', total: artists.length, synced, skipped }
  } finally {
    discographySyncInFlight = false
  }
}

export interface AlbumTracksResult {
  tracks: SpotifyAlbumTrackSimplified[]
  fetchedAt: string
  stale: boolean
}

export async function getAlbumTracks(albumSpotifyId: string, forceRefresh = false): Promise<AlbumTracksResult> {
  const db = getDb()
  const cacheKey = `album-tracks:${albumSpotifyId}`
  const cached = readCache<SpotifyAlbumTrackSimplified[]>(db, cacheKey)
  if (cached?.isFresh && !forceRefresh) {
    return { tracks: cached.payload, fetchedAt: cached.fetchedAt, stale: false }
  }

  try {
    const tracks = await fetchAlbumTracks(albumSpotifyId)
    const fetchedAt = writeCache(db, cacheKey, tracks)
    return { tracks, fetchedAt, stale: false }
  } catch (err) {
    if (cached) return { tracks: cached.payload, fetchedAt: cached.fetchedAt, stale: true }
    throw err
  }
}

// Titre "fantôme" (connu via l'API, jamais importé localement) mis en
// téléchargement. NE PEUT PAS se limiter à un INSERT OR IGNORE en
// download_queue comme le décrivait la première version du doc §2 : le
// worker de downloadManager.ts sélectionne sa file via
// `JOIN tracks t ON t.spotify_id = q.spotify_track_id` — sans ligne tracks
// correspondante, le job resterait en queue indéfiniment, jamais ramassé
// (vérifié en lisant downloadManager.ts avant d'écrire cette fonction).
// Fix : on crée d'abord la ligne tracks avec les métadonnées COMPLÈTES
// (fetchFullTrack, pas l'objet simplifié de la tracklist album — ISRC/
// jaquette requis par spotDL, cf. le commentaire de SpotifyTrack dans
// spotify/api.ts), via upsertTrack — EXACTEMENT le même chemin que l'import
// normal (gère aussi le cas merged-away, cf. son commentaire).
export async function enqueueGhostTrackDownload(spotifyTrackId: string): Promise<{ enqueued: boolean }> {
  const db = getDb()
  const alreadyLocal = db.prepare('SELECT 1 FROM tracks WHERE spotify_id = ?').get(spotifyTrackId) !== undefined

  // Appel réseau AVANT la transaction (better-sqlite3 exige un bloc
  // synchrone, même convention que spotifyImport.ts::importFromSpotify).
  const fullTrack = alreadyLocal ? null : await fetchFullTrack(spotifyTrackId)

  const enqueued = db.transaction(() => {
    if (fullTrack) {
      const trackId = upsertTrack(db, fullTrack, new Date().toISOString())
      if (trackId === null) return false // doublon déjà fusionné (merged_spotify_ids) : rien à mettre en file
    }
    const result = db
      .prepare('INSERT INTO download_queue (spotify_track_id) VALUES (?) ON CONFLICT(spotify_track_id) DO NOTHING')
      .run(spotifyTrackId)
    return result.changes > 0
  })()

  return { enqueued }
}

// Cache disque des pochettes Spotify (artiste/album) servies par le
// protocole despote-media (cf. main.ts, route 'spotify-cover') — même
// raisonnement que coverCacheDir dans ce fichier voisin (tracks.ts) : un
// <img src> direct vers i.scdn.co serait bloqué par la CSP du renderer
// (img-src 'self' data: despote-media: — jamais de domaine externe) et
// contredirait l'invariant "tout appel réseau externe passe par le main
// process". Regex épinglée sur le domaine ET la forme exacte des URLs
// d'images Spotify (vérifiée en pratique le 27/07/2026, cf. Journal du
// module) : ferme la porte à un usage en proxy SSRF générique — seule une
// vraie URL de pochette Spotify peut être fetchée, jamais une URL arbitraire
// fournie par le renderer.
const SPOTIFY_IMAGE_URL_PATTERN = /^https:\/\/i\.scdn\.co\/image\/([a-f0-9]{20,64})$/i

function spotifyCoverCacheDir(): string {
  return path.join(getProfileDataDir(getActiveProfile().id), 'spotify-cover-cache')
}

export async function getSpotifyCoverFile(srcUrl: string): Promise<{ path: string; contentType: string } | null> {
  const match = SPOTIFY_IMAGE_URL_PATTERN.exec(srcUrl)
  if (!match) return null
  const key = match[1]

  const dir = spotifyCoverCacheDir()
  const cachedPath = path.join(dir, `${key}.jpg`)
  try {
    await fs.access(cachedPath)
    return { path: cachedPath, contentType: 'image/jpeg' }
  } catch {
    // pas encore en cache
  }

  const res = await fetch(srcUrl)
  if (!res.ok) return null
  const buffer = Buffer.from(await res.arrayBuffer())
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(cachedPath, buffer)
  return { path: cachedPath, contentType: res.headers.get('content-type') ?? 'image/jpeg' }
}

// Portrait d'artiste (complément non-Spotify) : TheAudioDB, base
// communautaire libre et gratuite — marche pour TOUT artiste local ayant un
// nom, y compris sans lien Spotify (spotify_artist_id NULL). Premier pas
// concret vers la "solution hors connexion Spotify" actée en backlog le
// 27/07/2026 (cf. Journal du module) : contrairement aux pochettes d'album,
// un portrait d'artiste ne dépend d'aucun identifiant Spotify, seulement du
// nom déjà en base.
//
// Clé "2" = clé de test PARTAGÉE documentée par TheAudioDB elle-même pour un
// usage léger — pas un secret, jamais dérivée d'une saisie utilisateur, donc
// pas de wizard BYOC nécessaire ici contrairement au Client ID Spotify (voir
// CLAUDE.md pour le raisonnement équivalent sur le Client ID). Nommée en
// const plutôt qu'inline pour qu'une future clé personnelle (usage plus
// intensif) ne soit qu'un remplacement de valeur, pas un refactor.
// Timeout systématique sur chaque fetch externe : sans lui, un serveur qui
// traîne (TheAudioDB, MusicBrainz, Wikidata, Commons) bloque le pipeline
// entier pour UN artiste — l'image n'est qu'une décoration, attendre 30 s
// pour une vignette n'a aucun sens.
function fetchWithTimeout(url: string, init?: RequestInit, timeoutMs: number = FETCH_TIMEOUT_MS): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  return fetch(url, { ...init, signal: controller.signal }).finally(() => clearTimeout(timer))
}

// Fetch non throttlé avec timeout + User-Agent (Wikidata, Commons, Deezer,
// iTunes). Renvoie null sur toute erreur : chaque source doit pouvoir tomber
// sans emporter les suivantes.
async function externalJson<T>(url: string, timeoutMs: number = FETCH_TIMEOUT_MS): Promise<T | null> {
  try {
    const res = await fetchWithTimeout(url, { headers: { 'User-Agent': EXTERNAL_API_USER_AGENT } }, timeoutMs)
    if (!res.ok) return null
    return (await res.json()) as T
  } catch {
    return null
  }
}

// Crédits d'une image Wikimedia Commons (auteur + licence), via le champ
// extmetadata de l'API MediaWiki. Les valeurs arrivent en HTML (l'auteur est
// souvent un lien <a>) — on les réduit en texte brut, sinon on afficherait du
// balisage dans l'UI. Best-effort : une image sans crédits récupérables reste
// affichée, on ne bloque pas un portrait pour ça, mais l'absence est alors
// visible dans le .meta (champs vides) plutôt que silencieuse.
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

// Discogs : base communautaire gratuite, token personnel requis (création
// gratuite sur discogs.com/settings/developers). Rate limit 60 req/min avec
// token, 25 req/min sans. User-Agent obligatoire.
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

const THEAUDIODB_API_KEY = process.env.THEAUDIODB_API_KEY || ''

// L'API gratuite TheAudioDB est devenue payante. On ne tente la source que si
// l'utilisateur a explicitement fourni sa propre clé via la variable d'env.
const THEAUDIODB_ENABLED = THEAUDIODB_API_KEY.length > 0

interface TheAudioDbSearchResult {
  artists: { strArtistThumb?: string | null }[] | null
}

// Chaque source avale sa propre erreur réseau (renvoie null plutôt que de
// jeter) : une panne/un timeout sur UNE source ne doit jamais empêcher
// l'autre de répondre — les deux sont lancées en parallèle via Promise.race.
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
      theAudioDbFailStreak = 0 // reset streak on success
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

// Deuxième source (repli si TheAudioDB n'a rien) : MusicBrainz → Wikidata →
// Wikimedia Commons. Chaîne à trois sauts, mais c'est le prix de l'EXACTITUDE :
// MusicBrainz résout le nom vers un MBID (identifiant stable et désambiguïsé),
// d'où on suit la relation `wikidata` puis la propriété P18 (image) — jamais
// une recherche par nom brut.
//
// Une recherche Wikipedia par nom brut (`page/summary/<nom>`, essayée puis
// RETIRÉE le 28/07/2026) était activement dangereuse ici : testé en pratique,
// `page/summary/Spoon` renvoie l'ustensile de cuisine — le groupe Spoon, bien
// présent dans la bibliothèque, aurait affiché une photo de cuillère à soupe.
// Un mauvais portrait est pire que pas de portrait ; la chaîne MBID ci-dessous
// n'a pas ce problème.
//
// Politique MusicBrainz : 1 requête/seconde par client, appliquée strictement
// et sanctionnée sans préavis. Une grille d'artistes déclenche autant de
// résolutions que de tuiles visibles EN PARALLÈLE — d'où la sérialisation
// obligatoire ci-dessous (throttleMusicBrainz), sans laquelle cette source
// nous ferait bloquer dès le premier affichage d'une bibliothèque un peu
// fournie. Seuls les appels musicbrainz.org sont concernés : Wikidata et
// Commons n'imposent pas cette limite.
const MUSICBRAINZ_MIN_INTERVAL_MS = 1100

// User-Agent descriptif et identifiable : exigé par MusicBrainz (un UA
// générique ou absent est refusé), fourni par courtoisie à Wikidata/Commons.
const EXTERNAL_API_USER_AGENT = 'DespoteHiFi/0.2 ( https://github.com/Akhlan26/despote-app )'

// Circuit breaker TheAudioDB : si la source échoue N fois consécutives
// (timeout, DNS, HTTP erreur), on la désactive pour le reste de la
// session — éviter de payer 3 s de timeout par artiste × 150 artistes
// quand le serveur est down.
let theAudioDbDead = false
let theAudioDbFailStreak = 0
const THEAUDIODB_FAIL_STREAK_THRESHOLD = 3
const THEAUDIODB_TIMEOUT_MS = 3000

// File d'attente à un seul créneau : chaque tâche attend la fin de la
// précédente PLUS l'intervalle minimal, succès ou échec (un échec ne doit pas
// libérer la porte plus tôt qu'un succès — sinon une rafale d'erreurs
// contourne le throttle au pire moment). Promesse chaînée plutôt qu'une
// dépendance de rate-limiting : ~10 lignes pour le seul besoin réel ici.
let musicBrainzGate: Promise<unknown> = Promise.resolve()

function throttleMusicBrainz<T>(task: () => Promise<T>): Promise<T> {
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

async function musicBrainzJson<T>(url: string): Promise<T | null> {
  return throttleMusicBrainz(async () => {
    const res = await fetchWithTimeout(url, { headers: { 'User-Agent': EXTERNAL_API_USER_AGENT } })
    if (!res.ok) return null
    return (await res.json()) as T
  })
}

// Extrait le titre de page depuis une URL Wikipedia (ex.
// "https://en.wikipedia.org/wiki/Spoon_(band)" → "Spoon_(band)"). Utilisé
// comme tremplin pour l'API REST page/summary.
function extractWikipediaTitle(wikipediaUrl: string): string | null {
  try {
    const parsed = new URL(wikipediaUrl)
    const match = parsed.pathname.match(/^\/wiki\/(.+)$/)
    return match ? decodeURIComponent(match[1]) : null
  } catch {
    return null
  }
}

// Récupère l'image principale d'une page Wikipedia via l'API REST. La
// relation wikipedia de MusicBrainz est déjà désambiguïsée (ex.
// "Spoon_(band)" et pas "Spoon"), donc aucun risque de confusion ustensile
// vs artiste — contrairement à une recherche Wikipedia par nom brut.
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

// Tous les noms sous lesquels MusicBrainz connaît un artiste : nom principal,
// nom de tri, et alias. Les alias sont la bonne réponse au problème que la
// passe « score ≥ 95 » prétendait résoudre (un artiste dont le nom principal
// est en cyrillique mais qui a "Korol i Shut" en alias latin) — sans en avoir
// les dégâts collatéraux.
function musicBrainzNameVariants(candidate: MusicBrainzCandidate): string[] {
  const variants = [candidate.name, candidate['sort-name']]
  for (const alias of candidate.aliases ?? []) variants.push(alias.name)
  return variants.filter((v): v is string => Boolean(v))
}

async function fetchFromMusicBrainz(artistName: string): Promise<ArtistImageCandidate | null> {
  try {
    const search = await musicBrainzJson<{ artists?: MusicBrainzCandidate[] }>(
      `https://musicbrainz.org/ws/2/artist/?query=artist:${encodeURIComponent(artistName)}&fmt=json&limit=10`,
    )
    if (!search?.artists?.length) return null

    const rawLower = artistName.trim().toLowerCase()
    const needle = normalizeArtist(artistName)

    // Trois passes de matching, par ordre de confiance décroissant, chacune
    // évaluée sur TOUTES les variantes de nom du candidat (nom, sort-name,
    // alias) et plus seulement sur son nom principal.
    let mbid: string | null = null
    for (const c of search.artists) {
      // Passe 1 : nom brut case-insensitive — le plus fiable, aucun risque de
      // déformation par la normalisation. Attrape "AC/DC" ↔ "AC/DC" (le split
      // sur '/' de normalizeArtist casserait ce match exact).
      if (musicBrainzNameVariants(c).some((v) => v.trim().toLowerCase() === rawLower)) {
        mbid = c.id
        break
      }
    }
    if (!mbid) {
      for (const c of search.artists) {
        // Passe 2 : correspondance exacte du nom normalisé.
        if (musicBrainzNameVariants(c).some((v) => normalizeArtist(v) === needle)) {
          mbid = c.id
          break
        }
      }
    }
    if (!mbid) {
      for (const c of search.artists) {
        // Passe 3 : Jaro-Winkler ≥ 0.92 sur les noms normalisés. Attrape les
        // variations légitimes que les passes 1 et 2 ratent ("Prince and the
        // Revolution" vs "Prince", "Bob Marley & The Wailers" vs "Bob Marley").
        if (musicBrainzNameVariants(c).some((v) => jaroWinkler(needle, normalizeArtist(v)) >= 0.92)) {
          mbid = c.id
          break
        }
      }
    }
    // PAS de passe « score ≥ 95 sur le 1er résultat » : elle existait ici
    // jusqu'au 29/07/2026 et produisait de VRAIS faux portraits. Le score de
    // MusicBrainz est relatif à la requête, pas absolu — le meilleur résultat
    // reçoit ~100 même quand il ne ressemble à rien. Mesuré : la recherche
    // "Smoke Test-03deea" renvoyait "Pop Smoke" avec score=100, et
    // "QA Profile-5940fb" renvoyait "Q.A." avec score=100. Autrement dit tout
    // artiste absent de MusicBrainz héritait du portrait de l'artiste au nom
    // le plus vaguement voisin — exactement le travers « une photo de cuillère
    // pour le groupe Spoon » que le commentaire ci-dessus dit vouloir éviter.
    if (!mbid) return null

    const artist = await musicBrainzJson<{ relations?: { type: string; url?: { resource?: string } }[] }>(
      `https://musicbrainz.org/ws/2/artist/${mbid}?inc=url-rels&fmt=json`,
    )

    // Source 1 : Wikidata → Commons (P18, image principale). Chaîne à trois
    // sauts contrôlée : MBID → Wikidata QID → Commons FilePath.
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
          // Crédits CC récupérés ici, au moment où on tient encore le nom de
          // fichier Commons — le cache disque ne garde que l'URL finale.
          attribution: await fetchCommonsAttribution(fileName),
        }
      }
    }

    // Source 2 : Wikipedia (page summary thumbnail). MusicBrainz expose une
    // relation `wikipedia` directe vers la page Wikipédia de l'artiste — le
    // titre est déjà désambiguïsé (ex. "Spoon_(band)", pas "Spoon"), donc pas
    // de risque de confusion ustensile/artiste. Attrape les cas où Wikidata a
    // une entrée mais pas de P18, ou pas d'entrée Wikidata du tout.
    const wikipediaUrl = artist?.relations?.find((r) => r.type === 'wikipedia')?.url?.resource
    if (wikipediaUrl) {
      const thumb = await fetchWikipediaImage(wikipediaUrl)
      // La vignette d'une page Wikipédia est elle aussi hébergée sur Commons
      // et donc soumise à sa licence : on renvoie au moins vers la page
      // source, faute de nom de fichier exploitable ici.
      if (thumb) return { url: thumb, source: 'wikipedia', attribution: { sourceUrl: wikipediaUrl } }
    }

    return null
  } catch {
    return null
  }
}

// Sources propriétaires (Deezer, iTunes) : APIs publiques, gratuites et sans
// clé, mais dont les CGU encadrent l'usage COMMERCIAL — contrairement à
// MusicBrainz/Wikidata/Commons dont les données sont sous licence libre.
// D'où l'interrupteur : mesuré le 29/07/2026 sur 49 artistes réels de la
// bibliothèque, les sources ouvertes seules plafonnent à 65 % de couverture,
// Deezer seul monte à 98 %, et l'ensemble à 100 %. Activé par défaut (clé
// absente = 'on') ; le jour d'une distribution commerciale, basculer ce
// réglage sur 'off' ramène l'app à du 100 % source ouverte sans toucher au
// code (cf. appState.ts).
function proprietarySourcesEnabled(): boolean {
  try {
    return getAppState('artistImageProprietarySources') !== 'off'
  } catch {
    // Base pas encore ouverte (démarrage) : ne pas faire échouer la
    // résolution d'image pour si peu.
    return true
  }
}

// Deezer sert cette image de remplacement quand il n'a AUCUNE photo pour
// l'artiste : le hash dans l'URL est le MD5 de la chaîne vide. Sans ce
// filtre, on mettrait en cache une silhouette grise générique en croyant
// avoir trouvé un portrait (piège découvert en mesurant la source le
// 29/07/2026 — "David Bowie" renvoie précisément cette URL).
const DEEZER_BLANK_IMAGE_HASH = 'd41d8cd98f00b204e9800998ecf8427e'

// Deezer : vraie photo d'artiste (pas une pochette), la meilleure couverture
// mesurée de toutes les sources testées (48/49). Aucune clé, aucun compte.
async function fetchFromDeezer(artistName: string): Promise<ArtistImageCandidate | null> {
  const data = await externalJson<{
    data?: { name?: string; picture_xl?: string; picture_big?: string }[]
  }>(`https://api.deezer.com/search/artist?q=${encodeURIComponent(artistName)}&limit=5`, DEEZER_TIMEOUT_MS)
  const needle = normalizeArtist(artistName)
  for (const candidate of data?.data ?? []) {
    // Égalité stricte du nom normalisé, jamais le premier résultat venu :
    // "Colt" renvoie cinq artistes différents chez Deezer, et un portrait
    // faux est pire que pas de portrait (même règle que la chaîne MusicBrainz).
    if (!candidate.name || normalizeArtist(candidate.name) !== needle) continue
    const url = candidate.picture_xl || candidate.picture_big
    if (url && !url.includes(DEEZER_BLANK_IMAGE_HASH)) return { url, source: 'deezer' }
  }
  return null
}

// iTunes Search API : dernier repli avant les sources locales. Apple n'expose
// PAS de portrait d'artiste — on récupère la pochette de son premier album.
// C'est un pis-aller assumé (une pochette n'est pas un portrait), placé après
// Deezer pour cette raison, mais qui reste très au-dessus de l'icône générique
// et comble exactement les artistes que Deezer rate.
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
  // L'API ne renvoie que la vignette 100×100 ; la taille est un simple
  // segment d'URL chez Apple, on demande du 600×600 pour une grille nette.
  return { url: artwork.replace(/\/\d+x\d+bb\.jpg$/, '/600x600bb.jpg'), source: 'itunes' }
}

// Séquentiel, du plus "propre" juridiquement au plus permissif, et à
// l'intérieur de chaque catégorie du plus précis au plus approximatif :
// sources ouvertes d'abord (TheAudioDB si clé, MusicBrainz→Wikidata/Commons,
// Discogs si token), puis les sources propriétaires si le réglage l'autorise
// (Deezer, puis iTunes). Le parallélisme (Promise.race dans la v1) gaspillait
// le throttle MusicBrainz — même quand une source rapide trouvait l'image en
// 200 ms, un créneau de 1,1 s était déjà consommé dans la file d'attente,
// retardant les artistes qui dépendent UNIQUEMENT de MusicBrainz.
//
// La source SPARQL Wikidata qui occupait la 4e place ici a été RETIRÉE le
// 29/07/2026 : mesurée, elle échouait en timeout à 100 % des appels (la
// requête filtrait sur TOUS les labels de Wikidata, toutes langues
// confondues — le service WDQS ne la termine jamais). Elle ne rapportait donc
// aucun portrait tout en ajoutant 10 s d'attente à chaque artiste qui allait
// jusqu'au bout de la chaîne.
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

// Cache disque avec hash de l'URL dans le nom du fichier (8 premiers
// caractères hex) : un changement d'URL source produit automatiquement un
// nouveau fichier cache, l'ancien devient orphelin (pas relu). Le
// Content-Type est stocké dans un fichier .meta voisin — plus de hardcode
// 'image/jpeg' qui cassait l'affichage des PNG/GIF/WebP.
function artistImageCacheDir(): string {
  return path.join(getProfileDataDir(getActiveProfile().id), 'artist-image-cache')
}

// Index mémoire du cache disque (artistId → nom de fichier). Sans lui, la
// voie rapide ci-dessous ferait un `fs.readdir` PAR TUILE affichée — soit
// plus de 1300 lectures du même dossier pour une grille d'artistes. Construit
// une fois, invalidé à chaque écriture/suppression dans le dossier.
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
    // Dossier pas encore créé : index vide, ce n'est pas une erreur.
  }
  diskCacheIndex = index
  return index
}

// Portrait déjà présent sur le disque pour cet artiste, quelle qu'en soit
// l'URL d'origine. Lecture pure, aucun accès réseau ni DB.
async function diskCachedImage(artistId: number): Promise<{ path: string; contentType: string } | null> {
  const name = (await getDiskCacheIndex()).get(artistId)
  if (!name) return null
  const filePath = path.join(artistImageCacheDir(), name)
  const meta = await cacheMetaRead(filePath)
  return meta ? { path: filePath, contentType: meta.contentType } : null
}

function cacheFilePath(dir: string, artistId: number, imageUrl: string): string {
  const hash = crypto.createHash('sha256').update(imageUrl).digest('hex').slice(0, 8)
  return path.join(dir, `${artistId}_${hash}.img`)
}

// Le .meta transporte désormais la provenance et, pour Commons, les crédits
// de licence — pas seulement le Content-Type. Les .meta écrits par les
// versions précédentes n'ont que `contentType` : les champs manquants sont
// simplement absents, aucune migration nécessaire.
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

// Cache mémoire des portraits Spotify (session uniquement, jamais sur disque).
// Conforme à la règle "temporary caching" des conditions d'utilisation de
// l'API Spotify — au redémarrage de l'app, tout est vide et re-fetché.
const spotifyImageMemory = new Map<number, { buffer: Buffer; contentType: string }>()

// Exportée pour main.ts (handler du protocole despote-media) : permet de
// servir les portraits Spotify depuis la RAM sans jamais écrire sur disque.
export function getSpotifyImageFromMemory(
  artistId: number,
): { buffer: Buffer; contentType: string } | undefined {
  return spotifyImageMemory.get(artistId)
}

// Préfixe spécial pour les images servies depuis le cache mémoire Spotify.
// Exporté pour main.ts (handler du protocole despote-media).
export const SPOTIFY_MEMORY_PREFIX = ':memory:spotify:'

async function fetchSpotifyArtistImage(artistId: number): Promise<{ path: string; contentType: string } | null> {
  if (spotifyImageMemory.has(artistId)) {
    const cached = spotifyImageMemory.get(artistId)!
    return { path: `${SPOTIFY_MEMORY_PREFIX}${artistId}`, contentType: cached.contentType }
  }

  const db = getDb()
  const row = db
    .prepare('SELECT spotify_artist_id AS id FROM artists WHERE id = ?')
    .get(artistId) as { id: string | null } | undefined
  if (!row?.id) return null

  try {
    const artist = await spotifyFetch<{ images?: { url: string }[] }>(
      `https://api.spotify.com/v1/artists/${row.id}`,
    )
    const imageUrl = artist.images?.[0]?.url
    if (!imageUrl) return null
    const res = await fetch(imageUrl)
    if (!res.ok) return null
    const buffer = Buffer.from(await res.arrayBuffer())
    const contentType = res.headers.get('content-type') ?? 'image/jpeg'
    spotifyImageMemory.set(artistId, { buffer, contentType })
    return { path: `${SPOTIFY_MEMORY_PREFIX}${artistId}`, contentType }
  } catch {
    return null
  }
}

// Dernier recours, 100% LOCAL et hors ligne : la pochette d'un titre de cet
// artiste déjà téléchargé. Aucune base externe ne couvre les artistes
// autoproduits/confidentiels — vérifié en pratique le 28/07/2026 sur
// « Gregorio Franco » (absent de TheAudioDB, aucune entrée Wikidata donc
// aucune image atteignable par la chaîne MusicBrainz) — alors que sa propre
// jaquette d'album est déjà sur le disque. getTrackCoverFile (tracks.ts) fait
// déjà extraction + cache + gestion des formats : réutilisé tel quel, zéro
// ligne d'extraction dupliquée ici.
//
// Rend cette fonctionnalité utile même pour un profil 100% local, sans compte
// Spotify ni réseau — cf. le backlog "solution hors connexion Spotify" du
// 27/07/2026 (Journal du module).
// Mémoïsation session du fallback local : éviter de re-parser les mêmes
// fichiers audio à chaque affichage de la grille d'artistes — le scan de 5
// (voire 20) fichiers par artiste × 150 artistes = I/O massive sur HDD.
// Réinitialisé au prochain démarrage de l'app, ce qui est acceptable : un
// titre téléchargé entre-temps sera détecté.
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

// Migration one-shot des vieux fichiers cache (format v0 : {id}.jpg sans
// hash d'URL). Le nouveau format {id}_{hash}.img + .meta a remplacé ce
// format, mais les fichiers v0 survivent pour les artistes jamais
// réactualisés. On les supprime au premier appel à getArtistImageFile.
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
      // Format v0 : {id}.jpg, {id}.png — pas de underscore dans le nom.
      if (/^\d+\.\w+$/.test(name) && !name.includes('_')) {
        await fs.rm(path.join(dir, name), { force: true })
        continue
      }
      // .meta orphelin : son .img correspondant n'existe plus.
      if (name.endsWith('.img.meta')) {
        const imgName = name.replace(/\.meta$/, '')
        if (!imgFiles.has(imgName)) {
          await fs.rm(path.join(dir, name), { force: true })
        }
      }
    }
  } catch {
    // Le dossier n'existe peut-être pas encore — rien à nettoyer.
  }
}

// Même schéma en deux temps que getSpotifyCoverFile : l'URL résolue est mise
// en cache dans api_cache (TTL 7j, y compris quand aucune source n'a rien
// pour cet artiste — payload `null` — pour ne pas les requêter en boucle),
// les octets de l'image dans un cache disque séparé, servis par la route
// despote-media 'artist-image' (cf. main.ts). Échec total (aucune source, ni
// même une pochette locale) → null : le renderer retombe sur l'icône
// générique (ArtistImage.tsx), jamais une erreur bloquante — un portrait
// d'artiste n'est qu'une décoration, pas une donnée requise.
// Ancien format de cache : `artist-image-url:{id}` ne stockait qu'une URL
// (string) sans provenance. Les entrées écrites avant le 29/07/2026 sont
// encore valides — on les enveloppe à la lecture plutôt que d'invalider tout
// le cache et de relancer des milliers d'appels réseau pour rien.
function asCandidate(payload: ArtistImageCandidate | string | null): ArtistImageCandidate | null {
  if (!payload) return null
  if (typeof payload === 'string') return { url: payload, source: 'musicbrainz-commons' }
  return typeof payload.url === 'string' ? payload : null
}

// Télécharge (ou relit du cache disque) les octets d'un portrait résolu.
// Renvoie null si l'image n'a pas pu être obtenue, en distinguant les deux
// cas dans `permanentFailure` : un 404/403 de la source (l'URL est mauvaise,
// inutile de la garder en cache 5 ans) contre une panne réseau/timeout (rien
// ne prouve que l'URL soit fausse, on n'invalide pas).
async function downloadArtistImage(
  artistId: number,
  candidate: ArtistImageCandidate,
): Promise<{ file: { path: string; contentType: string } | null; permanentFailure: boolean }> {
  const dir = artistImageCacheDir()
  const filePath = cacheFilePath(dir, artistId, candidate.url)

  // Cache disque (fichier image + .meta) pour cette URL précise. Le hash
  // d'URL dans le nom garantit qu'un changement de source = nouveau fichier.
  try {
    await fs.access(filePath)
    const meta = await cacheMetaRead(filePath)
    if (meta) return { file: { path: filePath, contentType: meta.contentType }, permanentFailure: false }
    // Fichier image présent mais .meta absent/corrompu : re-télécharger.
  } catch {
    // pas encore en cache
  }

  let res: Response
  try {
    res = await fetchWithTimeout(candidate.url)
  } catch {
    // Timeout, DNS, hors ligne : échec transitoire, on ne touche pas au cache.
    return { file: null, permanentFailure: false }
  }
  if (!res.ok) return { file: null, permanentFailure: true }

  const buffer = Buffer.from(await res.arrayBuffer())
  const contentType = res.headers.get('content-type') ?? 'image/jpeg'
  // Une source qui répond 200 avec une page HTML d'erreur ne doit pas finir
  // en cache sous les traits d'un portrait (Commons renvoie exactement ça sur
  // un nom de fichier périmé).
  if (!contentType.startsWith('image/')) return { file: null, permanentFailure: true }

  await fs.mkdir(dir, { recursive: true })
  // Nettoyage des anciens fichiers cache pour cet artistId (autre hash d'URL,
  // ou ancien nom sans hash). Évite l'accumulation infinie d'orphelins.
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

// VOIE RAPIDE — la seule qu'emprunte l'affichage (route despote-media
// 'artist-image', cf. main.ts). Disque uniquement : aucun accès réseau, donc
// une tuile s'affiche en quelques millisecondes ou pas du tout, jamais après
// une attente réseau.
//
// C'est le correctif du 29/07/2026 au problème « la grille d'artistes reste
// blanche » : jusqu'ici la route d'affichage appelait la résolution COMPLÈTE,
// réseau compris. Or la chaîne MusicBrainz est sérialisée à 1,1 s par artiste
// (politique de l'API, cf. throttleMusicBrainz) et ce créneau est GLOBAL —
// avec plus de 1300 artistes, chaque tuile non encore résolue attendait
// derrière toutes les autres, soit des dizaines de minutes. Les portraits
// finissaient bien par arriver (le cache grossissait), mais l'écran restait
// vide en attendant, y compris pour des artistes très connus dont la pochette
// d'album était déjà sur le disque, à portée de main.
//
// L'ordre compte : le portrait déjà téléchargé passe AVANT la pochette locale
// (un vrai portrait vaut mieux qu'une pochette d'album), et la pochette locale
// sert de tenant-lieu immédiat tant que la résolution réseau n'a pas eu lieu.
export async function getArtistImageFileFast(
  artistId: number,
): Promise<{ path: string; contentType: string } | null> {
  const custom = await getArtistCustomImage(artistId)
  if (custom) return custom

  const cached = await diskCachedImage(artistId)
  if (cached) return cached

  return localCoverForArtist(getDb(), artistId)
}

export async function getArtistImageFile(artistId: number): Promise<{ path: string; contentType: string } | null> {
  await cleanupOldArtistImageCache()
  // Portrait custom fourni par l'utilisateur : priorité absolue, jamais expiré.
  const custom = await getArtistCustomImage(artistId)
  if (custom) return custom

  const db = getDb()
  const row = db.prepare('SELECT name FROM artists WHERE id = ?').get(artistId) as { name: string } | undefined
  if (!row) return null

  const cacheKey = `artist-image-url:${artistId}`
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
      // Échec d'écriture cache non bloquant — l'image est déjà résolue.
    }
  }

  if (candidate) {
    const { file, permanentFailure } = await downloadArtistImage(artistId, candidate)
    if (file) return file
    // Une URL résolue mais intéléchargeable ne doit PAS court-circuiter les
    // replis : jusqu'au 29/07/2026 cette fonction renvoyait null ici, si bien
    // qu'un artiste dont l'URL Commons était périmée n'avait plus droit ni à
    // sa pochette locale ni à son portrait Spotify — et l'URL fautive restait
    // en cache cinq ans, gelant l'icône générique pour de bon.
    if (permanentFailure) {
      // L'URL est mauvaise, pas juste injoignable : on la remplace par un
      // échec (TTL 24 h) pour re-résoudre la chaîne demain plutôt que de
      // réessayer indéfiniment la même adresse morte.
      try {
        writeCache(db, cacheKey, null)
      } catch {
        // non bloquant
      }
    }
  }

  // Repli local, hors ligne : la pochette d'un titre déjà téléchargé.
  const local = await localCoverForArtist(db, artistId)
  if (local) return local
  // Dernier recours : portrait Spotify (cache mémoire, pas disque).
  // Seulement si l'artiste a un spotify_artist_id en base.
  return await fetchSpotifyArtistImage(artistId)
}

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

// Résolution GROUPÉE des portraits, en arrière-plan — le pendant de
// syncAllArtistDiscographies pour les images, et la contrepartie
// indispensable de la voie rapide ci-dessus : puisque l'affichage ne
// déclenche plus aucun appel réseau, il faut bien un moment où ces appels ont
// lieu. Ici, une fois, à la demande, avec une progression visible, plutôt
// qu'éparpillés derrière 1300 tuiles qui attendent chacune leur tour.
//
// Naturellement reprenable, sans état dédié à persister : un artiste déjà
// présent dans le cache disque est ignoré, donc relancer ne refait que le
// travail restant — même principe que la file de téléchargement.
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

    // Ne retenir que les artistes sans portrait sur le disque : sur une
    // bibliothèque déjà à moitié résolue, ça divise d'emblée le travail.
    const pending = artists.filter((a) => !index.has(a.id))

    let done = 0
    let found = 0
    for (const artist of pending) {
      if (imageSyncStopRequested) {
        return { reason: 'stopped', total: pending.length, found, missing: pending.length - done }
      }
      onProgress?.({ done, total: pending.length, found, currentArtist: artist.name })
      try {
        // Chemin complet (réseau autorisé) : c'est tout l'intérêt de ce passage.
        const image = await getArtistImageFile(artist.id)
        // Un repli pochette locale ne compte pas comme un portrait trouvé —
        // sinon le compteur mentirait, la pochette étant déjà disponible avant.
        if (image && (await getDiskCacheIndex()).has(artist.id)) found++
      } catch {
        // Un artiste qui échoue ne doit pas interrompre le passage entier.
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

// Crédits du portrait actuellement servi pour cet artiste (auteur + licence),
// lus dans le .meta du cache disque. Renvoie null quand l'image ne vient pas
// d'une source à attribution (portrait custom, pochette locale, Spotify) ou
// quand elle a été mise en cache par une version antérieure au 29/07/2026.
export async function getArtistImageCredit(
  artistId: number,
): Promise<{ source: ArtistImageSource; attribution?: ArtistImageAttribution } | null> {
  const match = (await getDiskCacheIndex()).get(artistId)
  if (!match) return null
  const meta = await cacheMetaRead(path.join(artistImageCacheDir(), match))
  if (!meta?.source) return null
  return { source: meta.source, ...(meta.attribution ? { attribution: meta.attribution } : {}) }
}

// Portrait custom fourni par l'utilisateur (fichier local, jamais expiré).
// Priorité absolue : si un portrait custom existe, il est servi avant toute
// source API (TheAudioDB, MusicBrainz, Wikidata, etc.).
function artistCustomDir(): string {
  return path.join(getProfileDataDir(getActiveProfile().id), 'artist-custom')
}

export async function getArtistCustomImage(
  artistId: number,
): Promise<{ path: string; contentType: string } | null> {
  const dir = artistCustomDir()
  for (const [ext, contentType] of Object.entries(COVER_EXT_CONTENT_TYPE)) {
    const candidate = path.join(dir, `${artistId}${ext}`)
    try {
      await fs.access(candidate)
      return { path: candidate, contentType }
    } catch {
      // pas ce format
    }
  }
  return null
}

export async function setArtistCustomImage(artistId: number, sourcePath: string): Promise<void> {
  const dir = artistCustomDir()
  await fs.mkdir(dir, { recursive: true })
  const ext = path.extname(sourcePath).toLowerCase()
  // Supprime l'ancien portrait custom (toutes extensions) avant d'écrire le nouveau.
  for (const e of Object.keys(COVER_EXT_CONTENT_TYPE)) {
    await fs.rm(path.join(dir, `${artistId}${e}`), { force: true })
  }
  const dest = path.join(dir, `${artistId}${ext}`)
  await fs.copyFile(sourcePath, dest)
}

export async function removeArtistCustomImage(artistId: number): Promise<void> {
  const dir = artistCustomDir()
  for (const ext of Object.keys(COVER_EXT_CONTENT_TYPE)) {
    await fs.rm(path.join(dir, `${artistId}${ext}`), { force: true })
  }
}

// Vide tous les caches liés à un artiste puis relance le pipeline.
export async function refreshArtistImage(artistId: number): Promise<boolean> {
  const db = getDb()
  // Supprime l'entrée api_cache pour forcer une re-résolution d'URL.
  db.prepare('DELETE FROM api_cache WHERE cache_key = ?').run(`artist-image-url:${artistId}`)
  // Vide le cache mémoire Spotify.
  spotifyImageMemory.delete(artistId)
  // Vide le mémo local cover.
  localCoverMemo.delete(artistId)
  // Supprime les fichiers du cache disque (artist-image-cache).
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
  // Relance la résolution.
  const result = await getArtistImageFile(artistId)
  return result !== null
}
