import fs from 'node:fs/promises'
import path from 'node:path'
import type Database from 'better-sqlite3-multiple-ciphers'
import { getDb } from '../../../electron/db/connection'
import {
  fetchArtistAlbums,
  fetchAlbumTracks,
  fetchFullTrack,
  SpotifyRateLimitedError,
  type SpotifyArtistAlbum,
  type SpotifyAlbumTrackSimplified,
} from '../api'
import { upsertTrack } from '../import'
import { getActiveProfile } from '../../../electron/profiles/activeProfile'
import { getProfileDataDir } from '../../../electron/profiles/profileStore'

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
const EXTERNAL_ID_SHAPE = /^[A-Za-z0-9]{22}$/

function resolveSpotifyArtistId(db: Database.Database, artistId: number): string | null {
  const row = db.prepare('SELECT spotify_artist_id AS id FROM artists WHERE id = ?').get(artistId) as
    | { id: string | null }
    | undefined
  // Valeur déjà posée ET bien formée : utilisée telle quelle. Sinon (jamais
  // posée, OU posée mais invalide — ex. backfill historique bogué) on
  // retente la dérivation ci-dessous plutôt que de rester bloqué dessus pour
  // toujours : auto-réparant, pas juste "échoue proprement une fois".
  if (row?.id && EXTERNAL_ID_SHAPE.test(row.id)) return row.id

  const candidate = db
    .prepare(
      `SELECT external_metadata_json AS json FROM tracks
       WHERE artist_id = ? AND external_metadata_json IS NOT NULL
       ORDER BY id LIMIT 1`,
    )
    .get(artistId) as { json: string } | undefined
  if (!candidate) return null

  try {
    const parsed = JSON.parse(candidate.json) as { artists?: { id?: string }[] }
    const spotifyArtistId = parsed.artists?.[0]?.id
    if (!spotifyArtistId || !EXTERNAL_ID_SHAPE.test(spotifyArtistId)) return null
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
      `SELECT external_metadata_json AS json FROM tracks
       WHERE album_id = ? AND external_metadata_json IS NOT NULL
       ORDER BY id LIMIT 1`,
    )
    .get(albumId) as { json: string } | undefined
  if (!candidate) return null

  try {
    const parsed = JSON.parse(candidate.json) as { album?: { id?: string } }
    const spotifyAlbumId = parsed.album?.id
    return spotifyAlbumId && EXTERNAL_ID_SHAPE.test(spotifyAlbumId) ? spotifyAlbumId : null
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
  const rows = db.prepare('SELECT external_id AS id FROM tracks WHERE external_id IS NOT NULL').all() as {
    id: string
  }[]
  return rows.map((r) => r.id)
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

  const cacheKey = `spotify:artist-albums:${spotifyArtistId}`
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
      if (!EXTERNAL_ID_SHAPE.test(artist.spotifyArtistId)) {
        skipped++
        continue
      }
      const cacheKey = `spotify:artist-albums:${artist.spotifyArtistId}`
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
  const cacheKey = `spotify:album-tracks:${albumSpotifyId}`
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
  const alreadyLocal = db.prepare('SELECT 1 FROM tracks WHERE external_id = ?').get(spotifyTrackId) !== undefined

  // Appel réseau AVANT la transaction (better-sqlite3 exige un bloc
  // synchrone, même convention que spotifyImport.ts::importFromSpotify).
  const fullTrack = alreadyLocal ? null : await fetchFullTrack(spotifyTrackId)

  const enqueued = db.transaction(() => {
    if (fullTrack) {
      const trackId = upsertTrack(db, fullTrack, new Date().toISOString())
      if (trackId === null) return false // doublon déjà fusionné (merged_spotify_ids) : rien à mettre en file
    }
    const result = db
      .prepare('INSERT INTO plugin_spotify_download_queue (spotify_track_id) VALUES (?) ON CONFLICT(spotify_track_id) DO NOTHING')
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
const REMOTE_IMAGE_URL_PATTERN = /^https:\/\/i\.scdn\.co\/image\/([a-f0-9]{20,64})$/i

function spotifyCoverCacheDir(): string {
  return path.join(getProfileDataDir(getActiveProfile().id), 'remote-cover-cache')
}

export async function getSpotifyCoverFile(srcUrl: string): Promise<{ path: string; contentType: string } | null> {
  const match = REMOTE_IMAGE_URL_PATTERN.exec(srcUrl)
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
