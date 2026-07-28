import fs from 'node:fs/promises'
import path from 'node:path'
import type Database from 'better-sqlite3-multiple-ciphers'
import { getDb } from '../db/connection'
import {
  fetchArtistAlbums,
  fetchAlbumTracks,
  fetchFullTrack,
  SpotifyRateLimitedError,
  type SpotifyArtistAlbum,
  type SpotifyAlbumTrackSimplified,
} from '../spotify/api'
import { upsertTrack } from '../import/spotifyImport'
import { normalizeArtist } from './dedupEngine'
import { getTrackCoverFile } from './tracks'
import { getActiveProfile } from '../profiles/activeProfile'
import { getProfileDataDir } from '../profiles/profileStore'

// Cache TTL 7 jours (module 04 §2) : la page artiste/album se rouvre offline
// sans assommer l'API à chaque affichage — un bouton "actualiser" manuel
// (forceRefresh) court-circuite le TTL pour l'utilisateur qui veut du frais
// tout de suite.
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000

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
  const isFresh = Date.now() - new Date(row.fetchedAt).getTime() < CACHE_TTL_MS
  return { payload: JSON.parse(row.json) as T, fetchedAt: row.fetchedAt, isFresh }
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
const THEAUDIODB_API_KEY = '2'

interface TheAudioDbSearchResult {
  artists: { strArtistThumb?: string | null }[] | null
}

// Chaque source avale sa propre erreur réseau (renvoie null plutôt que de
// jeter) : une panne/un timeout sur UNE source ne doit jamais empêcher
// d'essayer la suivante dans fetchArtistImageUrl (chaîne de repli via `??`).
async function fetchFromTheAudioDb(artistName: string): Promise<string | null> {
  try {
    const res = await fetch(
      `https://www.theaudiodb.com/api/v1/json/${THEAUDIODB_API_KEY}/search.php?s=${encodeURIComponent(artistName)}`,
    )
    if (!res.ok) return null
    const body = (await res.json()) as TheAudioDbSearchResult
    return body.artists?.[0]?.strArtistThumb ?? null
  } catch {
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

// File d'attente à un seul créneau : chaque tâche attend la fin de la
// précédente PLUS l'intervalle minimal, succès ou échec (un échec ne doit pas
// libérer la porte plus tôt qu'un succès — sinon une rafale d'erreurs
// contourne le throttle au pire moment). Promesse chaînée plutôt qu'une
// dépendance de rate-limiting : ~10 lignes pour le seul besoin réel ici.
let musicBrainzGate: Promise<unknown> = Promise.resolve()

function throttleMusicBrainz<T>(task: () => Promise<T>): Promise<T> {
  const run = musicBrainzGate.then(task, task)
  const openNextGate = () => new Promise((resolve) => setTimeout(resolve, MUSICBRAINZ_MIN_INTERVAL_MS))
  musicBrainzGate = run.then(openNextGate, openNextGate)
  return run
}

async function musicBrainzJson<T>(url: string): Promise<T | null> {
  return throttleMusicBrainz(async () => {
    const res = await fetch(url, { headers: { 'User-Agent': EXTERNAL_API_USER_AGENT } })
    if (!res.ok) return null
    return (await res.json()) as T
  })
}

async function fetchFromMusicBrainz(artistName: string): Promise<string | null> {
  try {
    const search = await musicBrainzJson<{ artists?: { id: string; name: string }[] }>(
      `https://musicbrainz.org/ws/2/artist/?query=artist:${encodeURIComponent(artistName)}&fmt=json&limit=1`,
    )
    // Comparaison du NOM renvoyé, pas du `score` : vérifié en pratique le
    // 28/07/2026, MusicBrainz attribue `score: 100` à « XYZZY » pour la
    // requête « Zzzz Inexistant Xyzzy » — son score est une pertinence
    // relative au jeu de résultats, jamais une preuve de correspondance
    // exacte. Filtrer dessus ne protégeait donc RIEN (première version de ce
    // code, corrigée avant livraison). normalizeArtist (dedupEngine.ts) est
    // déjà la normalisation de référence du projet pour comparer deux noms
    // d'artiste — réutilisée telle quelle plutôt qu'une variante maison.
    const candidate = search?.artists?.[0]
    const mbid = candidate && normalizeArtist(candidate.name) === normalizeArtist(artistName) ? candidate.id : null
    if (!mbid) return null

    const artist = await musicBrainzJson<{ relations?: { type: string; url?: { resource?: string } }[] }>(
      `https://musicbrainz.org/ws/2/artist/${mbid}?inc=url-rels&fmt=json`,
    )
    const wikidataUrl = artist?.relations?.find((r) => r.type === 'wikidata')?.url?.resource
    const qid = wikidataUrl?.split('/').pop()
    if (!qid || !/^Q\d+$/.test(qid)) return null

    const entity = await fetch(`https://www.wikidata.org/wiki/Special:EntityData/${qid}.json`, {
      headers: { 'User-Agent': EXTERNAL_API_USER_AGENT },
    })
    if (!entity.ok) return null
    const data = (await entity.json()) as {
      entities?: Record<string, { claims?: { P18?: { mainsnak?: { datavalue?: { value?: string } } }[] } }>
    }
    const fileName = data.entities?.[qid]?.claims?.P18?.[0]?.mainsnak?.datavalue?.value
    if (!fileName) return null

    // Special:FilePath résout un nom de fichier Commons vers l'image réelle
    // (redirection suivie par le fetch du cache disque). width=640 : évite de
    // télécharger un original en 5000px pour une vignette de 160px.
    return `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(fileName.replace(/ /g, '_'))}?width=640`
  } catch {
    return null
  }
}

async function fetchArtistImageUrl(artistName: string): Promise<string | null> {
  return (await fetchFromTheAudioDb(artistName)) ?? (await fetchFromMusicBrainz(artistName))
}

function artistImageCacheDir(): string {
  return path.join(getProfileDataDir(getActiveProfile().id), 'artist-image-cache')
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
async function localCoverForArtist(
  db: Database.Database,
  artistId: number,
): Promise<{ path: string; contentType: string } | null> {
  const rows = db
    .prepare(
      `SELECT id FROM tracks
       WHERE artist_id = ? AND file_path IS NOT NULL
       ORDER BY id LIMIT 5`,
    )
    .all(artistId) as { id: number }[]

  // Plusieurs candidats : un titre peut très bien n'avoir aucune pochette
  // embarquée alors qu'un autre du même artiste en a une. Plafonné à 5 pour
  // ne pas parcourir toute la discographie locale d'un artiste très fourni
  // quand aucun de ses fichiers n'a de jaquette.
  for (const { id } of rows) {
    const cover = await getTrackCoverFile(id)
    if (cover) return cover
  }
  return null
}

// Même schéma en deux temps que getSpotifyCoverFile : l'URL résolue est mise
// en cache dans api_cache (TTL 7j, y compris quand aucune source n'a rien
// pour cet artiste — payload `null` — pour ne pas les requêter en boucle),
// les octets de l'image dans un cache disque séparé, servis par la route
// despote-media 'artist-image' (cf. main.ts). Échec total (aucune source, ni
// même une pochette locale) → null : le renderer retombe sur l'icône
// générique (ArtistImage.tsx), jamais une erreur bloquante — un portrait
// d'artiste n'est qu'une décoration, pas une donnée requise.
export async function getArtistImageFile(artistId: number): Promise<{ path: string; contentType: string } | null> {
  const db = getDb()
  const row = db.prepare('SELECT name FROM artists WHERE id = ?').get(artistId) as { name: string } | undefined
  if (!row) return null

  const cacheKey = `artist-image-url:${artistId}`
  const cached = readCache<string | null>(db, cacheKey)
  let imageUrl: string | null
  if (cached?.isFresh) {
    imageUrl = cached.payload
  } else {
    try {
      imageUrl = await fetchArtistImageUrl(row.name)
    } catch {
      imageUrl = cached?.payload ?? null
    }
    writeCache(db, cacheKey, imageUrl)
  }
  // Repli local tenté à CHAQUE appel quand aucune source externe n'a donné
  // d'URL (y compris sur un cache frais valant `null`) : sans réseau, sans
  // attente, et un titre de cet artiste peut avoir été téléchargé depuis le
  // dernier passage — le mettre derrière le TTL de 7j retarderait l'affichage
  // sans rien économiser.
  if (!imageUrl) return localCoverForArtist(db, artistId)

  const dir = artistImageCacheDir()
  const cachedPath = path.join(dir, `${artistId}.jpg`)
  try {
    await fs.access(cachedPath)
    return { path: cachedPath, contentType: 'image/jpeg' }
  } catch {
    // pas encore en cache
  }

  const res = await fetch(imageUrl)
  if (!res.ok) return null
  const buffer = Buffer.from(await res.arrayBuffer())
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(cachedPath, buffer)
  return { path: cachedPath, contentType: res.headers.get('content-type') ?? 'image/jpeg' }
}
