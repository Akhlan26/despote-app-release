import type Database from 'better-sqlite3-multiple-ciphers'
import { getDb } from '../db/connection'
import { normalizeArtist, normalizeTitle } from './dedupEngine'
import {
  ensureArtistMbid,
  musicBrainzJson,
  fetchCoverArtArchive,
  getUserAlbumOverride,
  artistPortraitFallbackForAlbum,
} from './coreMetadata'
import { getTrackCoverFile, type LibraryTrack } from './tracks'

// Discographie noyau (module 12, extension) : liste des sorties d'un artiste
// et tracklist d'un album via MusicBrainz release-groups, sans aucun plugin.
// Réutilise artists.mbid (déjà migré/backfillé, cf. ensureArtistMbid) — même
// throttle MusicBrainz global que le reste de coreMetadata.ts (musicBrainzJson
// gère déjà le créneau 1,1 s partagé, aucun risque de double débit).

const CACHE_TTL_MS = 5 * 365 * 24 * 60 * 60 * 1000
const CACHE_TTL_NULL_MS = 24 * 60 * 60 * 1000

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

export interface CoreArtistAlbum {
  id: string
  name: string
  album_type: 'album' | 'single' | 'ep' | 'compilation'
  // Vocabulaire MusicBrainz brut (2 dimensions), préservé à côté de
  // album_type plutôt qu'aplati dedans — cf. Journal du 30/07/2026,
  // module 12 : c'est cet aplatissement qui rendait "Album + Live" et
  // "Album + Remix" indistinguables d'un album studio. primaryType vaut
  // toujours l'une des valeurs MusicBrainz (Album/Single/EP/Broadcast/Other) ;
  // secondaryTypes est le tableau brut (Live, Compilation, Remix, Soundtrack,
  // Spokenword, Interview, Mixtape/Street, Demo, DJ-Mix, Audiobook,
  // Audio drama, Field recording), potentiellement vide.
  primaryType: string
  secondaryTypes: string[]
  release_date: string
  total_tracks: number
  images: { url: string }[]
  artists: { id: string; name: string }[]
}

export interface CoreAlbumTrack {
  id: string
  name: string
  track_number: number
  disc_number: number
  duration_ms: number
  explicit: boolean
  is_local: boolean
  artists: { id: string; name: string }[]
}

interface MBReleaseGroup {
  id: string
  title: string
  'first-release-date'?: string
  'primary-type'?: string | null
  'secondary-types'?: string[]
}

// Mappe le vocabulaire MusicBrainz (primary-type/secondary-types) vers les 4
// catégories affichées par l'UI. Une compilation prime sur le primary-type
// (une compilation reste listée comme telle même si primary-type = "Album").
// Broadcast/Other (rares en pratique pour une bibliothèque personnelle) sont
// repliés sur 'album' plutôt que d'inventer une 5e catégorie côté UI.
function mapAlbumType(rg: MBReleaseGroup): CoreArtistAlbum['album_type'] {
  if (rg['secondary-types']?.includes('Compilation')) return 'compilation'
  switch (rg['primary-type']) {
    case 'Single':
      return 'single'
    case 'EP':
      return 'ep'
    case 'Album':
    default:
      return 'album'
  }
}

function mapReleaseGroup(rg: MBReleaseGroup, artistMbid: string, artistName: string): CoreArtistAlbum {
  return {
    id: rg.id,
    name: rg.title,
    album_type: mapAlbumType(rg),
    primaryType: rg['primary-type'] || 'Other',
    secondaryTypes: rg['secondary-types'] ?? [],
    release_date: rg['first-release-date'] || '',
    // Compte de pistes non disponible sans un appel release supplémentaire
    // par release-group (vérifié en pratique le 30/07/2026 : browse
    // release-group ne l'inclut pas) — 0 = "inconnu tant que l'album n'a pas
    // été ouvert", l'UI omet le segment plutôt que d'afficher un faux "0 titre".
    total_tracks: 0,
    images: [{ url: `https://coverartarchive.org/release-group/${rg.id}/front-500` }],
    artists: [{ id: artistMbid, name: artistName }],
  }
}

async function fetchReleaseGroupsForArtist(artistMbid: string, artistName: string): Promise<CoreArtistAlbum[]> {
  const collected: MBReleaseGroup[] = []
  let offset = 0
  // Pagination bornée (10 pages = 1000 release-groups) : garde-fou contre une
  // boucle infinie, jamais atteint en pratique pour une bibliothèque perso.
  for (let page = 0; page < 10; page++) {
    const batch = await musicBrainzJson<{ 'release-groups'?: MBReleaseGroup[] }>(
      `https://musicbrainz.org/ws/2/release-group?artist=${artistMbid}&fmt=json&limit=100&offset=${offset}`,
    )
    const rgs = batch?.['release-groups'] ?? []
    collected.push(...rgs)
    if (rgs.length < 100) break
    offset += 100
  }
  return collected.map((rg) => mapReleaseGroup(rg, artistMbid, artistName))
}

// stale=true : cache périmé servi parce que le réseau/l'API a échoué — même
// contrat que discography.ts (plugin) pour que l'UI (bandeau "données du...")
// se comporte identiquement quelle que soit la source réelle.
export async function getArtistDiscographyCore(
  artistId: number,
  forceRefresh = false,
): Promise<
  | { ok: true; albums: CoreArtistAlbum[]; fetchedAt: string; stale: boolean }
  | { ok: false; reason: 'no-source' }
> {
  const db = getDb()
  const row = db.prepare('SELECT name, mbid FROM artists WHERE id = ?').get(artistId) as
    | { name: string; mbid: string | null }
    | undefined
  if (!row) return { ok: false, reason: 'no-source' }

  const mbid = row.mbid ?? (await ensureArtistMbid(db, artistId, row.name))
  if (!mbid) return { ok: false, reason: 'no-source' }

  const cacheKey = `core:artist-release-groups:${artistId}`
  const cached = readCache<CoreArtistAlbum[]>(db, cacheKey)
  if (cached?.isFresh && !forceRefresh) {
    return { ok: true, albums: cached.payload, fetchedAt: cached.fetchedAt, stale: false }
  }

  try {
    const albums = await fetchReleaseGroupsForArtist(mbid, row.name)
    const fetchedAt = writeCache(db, cacheKey, albums)
    return { ok: true, albums, fetchedAt, stale: false }
  } catch (err) {
    if (cached) return { ok: true, albums: cached.payload, fetchedAt: cached.fetchedAt, stale: true }
    throw err
  }
}

interface MBArtistCreditEntry {
  name?: string
  artist?: { id?: string; name?: string }
}

interface MBTrack {
  id?: string
  title?: string
  position?: number | string
  length?: number | null
  'artist-credit'?: MBArtistCreditEntry[]
  recording?: {
    id?: string
    title?: string
    length?: number | null
    'artist-credit'?: MBArtistCreditEntry[]
  }
}

// Une release-group regroupe plusieurs éditions (réédition, Bandcamp, régions
// différentes...) — vérifié en pratique le 30/07/2026 (release-group
// "Nocturne City" de Perturbator : 4+ releases). Choisit une édition
// représentative plutôt que la première renvoyée (ordre non garanti) :
// priorité aux releases "Official", puis celle dont la date correspond
// exactement à first-release-date, sinon la plus ancienne du lot retenu.
function pickRepresentativeRelease<T extends { id: string; date?: string; status?: string }>(
  releases: T[],
  firstReleaseDate: string,
): T | null {
  if (releases.length === 0) return null
  const official = releases.filter((r) => r.status === 'Official')
  const pool = official.length > 0 ? official : releases
  const exact = pool.find((r) => r.date === firstReleaseDate)
  if (exact) return exact
  const sorted = [...pool].sort((a, b) => (a.date ?? '9999').localeCompare(b.date ?? '9999'))
  return sorted[0] ?? pool[0]
}

// Retourne aussi la date de sortie de l'édition représentative choisie — plus
// précise que first-release-date du release-group dans certains cas (une
// édition peut préciser jour/mois là où le release-group ne connaît que
// l'année) — utilisé par getAlbumSummaryCore (module 12, §5) pour raffiner
// release_date en même temps que total_tracks, sans appel réseau séparé.
async function fetchTracksForReleaseGroup(
  releaseGroupMbid: string,
): Promise<{ tracks: CoreAlbumTrack[]; releaseDate: string }> {
  const rg = await musicBrainzJson<{
    'first-release-date'?: string
    releases?: { id: string; date?: string; status?: string }[]
  }>(`https://musicbrainz.org/ws/2/release-group/${releaseGroupMbid}?inc=releases&fmt=json`)

  const firstReleaseDate = rg?.['first-release-date'] ?? ''
  const chosen = pickRepresentativeRelease(rg?.releases ?? [], firstReleaseDate)
  if (!chosen) return { tracks: [], releaseDate: firstReleaseDate }

  const release = await musicBrainzJson<{ media?: { position?: number; tracks?: MBTrack[] }[] }>(
    `https://musicbrainz.org/ws/2/release/${chosen.id}?inc=recordings+artist-credits&fmt=json`,
  )

  const tracks: CoreAlbumTrack[] = []
  for (const medium of release?.media ?? []) {
    const discNumber = Number(medium.position) || 1
    for (const t of medium.tracks ?? []) {
      const recordingId = t.recording?.id ?? t.id
      if (!recordingId) continue
      const credits = t['artist-credit'] ?? t.recording?.['artist-credit'] ?? []
      tracks.push({
        id: recordingId,
        name: t.title ?? t.recording?.title ?? '',
        track_number: Number(t.position) || tracks.length + 1,
        disc_number: discNumber,
        duration_ms: t.length ?? t.recording?.length ?? 0,
        explicit: false,
        is_local: false,
        artists: credits.map((c) => ({ id: c.artist?.id ?? '', name: c.artist?.name ?? c.name ?? '' })),
      })
    }
  }
  return { tracks, releaseDate: chosen.date || firstReleaseDate }
}

export async function getAlbumTracksCore(
  releaseGroupMbid: string,
  forceRefresh = false,
): Promise<{ tracks: CoreAlbumTrack[]; fetchedAt: string; stale: boolean }> {
  const db = getDb()
  const cacheKey = `core:release-group-tracks:${releaseGroupMbid}`
  const cached = readCache<CoreAlbumTrack[]>(db, cacheKey)
  if (cached?.isFresh && !forceRefresh) {
    return { tracks: cached.payload, fetchedAt: cached.fetchedAt, stale: false }
  }

  try {
    const { tracks, releaseDate } = await fetchTracksForReleaseGroup(releaseGroupMbid)
    const fetchedAt = writeCache(db, cacheKey, tracks)
    // Sous-produit gratuit du même appel réseau : alimente
    // core:release-group-summary:<mbid> (getAlbumSummaryCore, §5) sans
    // requête supplémentaire, que l'appelant soit la page Album (ce chemin)
    // ou la résolution paresseuse de la section "Albums studio". Non
    // bloquant : un échec ici (DB verrouillée...) ne doit jamais faire
    // échouer la tracklist elle-même, déjà valide et déjà en cache à cet
    // instant — total_tracks resterait simplement à résoudre plus tard.
    try {
      writeCache(db, `core:release-group-summary:${releaseGroupMbid}`, { totalTracks: tracks.length, releaseDate })
    } catch {
      // non bloquant
    }
    return { tracks, fetchedAt, stale: false }
  } catch (err) {
    if (cached) return { tracks: cached.payload, fetchedAt: cached.fetchedAt, stale: true }
    throw err
  }
}

export interface CoreAlbumSummary {
  totalTracks: number
  releaseDate: string
}

// Résolution paresseuse (module 12, §5) : total_tracks vaut 0 côté
// mapReleaseGroup (browse release-group ne le fournit pas) — un appel dédié
// par album devient viable une fois qu'on ne le fait plus que pour les
// albums réellement affichés (section "Albums studio" ouverte par défaut, ou
// toute autre section une fois dépliée par l'utilisateur, cf. ArtistView.tsx).
// Réutilise getAlbumTracksCore telle quelle (même throttle MusicBrainz
// partagé, même cache tracklist déjà nécessaire si l'utilisateur ouvre
// ensuite l'album) plutôt que dupliquer l'appel réseau.
export async function getAlbumSummaryCore(releaseGroupMbid: string): Promise<CoreAlbumSummary | null> {
  const db = getDb()
  const cacheKey = `core:release-group-summary:${releaseGroupMbid}`
  const cached = readCache<CoreAlbumSummary>(db, cacheKey)
  if (cached?.isFresh) return cached.payload

  try {
    await getAlbumTracksCore(releaseGroupMbid)
  } catch {
    return cached?.payload ?? null
  }
  return readCache<CoreAlbumSummary>(db, cacheKey)?.payload ?? cached?.payload ?? null
}

// Résout l'id ALBUM LOCAL (table albums) correspondant à une release-group
// MusicBrainz par correspondance de titre normalisé — `albums` n'a aucune
// colonne mbid (schéma volontairement non touché cette session, cf. le
// chantier de renommage en cours et non lié) donc pas de jointure directe
// possible. Même technique que getLocalTracksForRecordingIds ci-dessous
// (normalizeTitle), appliquée au niveau album plutôt que titre.
function findLocalAlbumId(db: Database.Database, artistId: number, albumTitle: string): number | null {
  const rows = db.prepare('SELECT id, title FROM albums WHERE artist_id = ?').all(artistId) as {
    id: number
    title: string
  }[]
  const needle = normalizeTitle(albumTitle)
  return rows.find((r) => normalizeTitle(r.title) === needle)?.id ?? null
}

// Chaîne de repli complète pour une pochette d'album noyau (module 12, §4 et
// §4bis) : override utilisateur > Cover Art Archive > pochette embarquée d'un
// titre local déjà téléchargé de cet album > portrait de l'artiste en repli
// croisé > null (le placeholder générique reste géré par l'UI, hors périmètre
// noyau). L'override et le repli "titre local" ne s'appliquent que si
// l'album a déjà une ligne locale (au moins un titre importé/téléchargé) —
// un album jamais téléchargé n'a par construction ni override ni fichier
// local à essayer, il retombe directement sur Cover Art Archive puis le
// portrait de l'artiste.
export async function getAlbumCoverCore(
  releaseGroupMbid: string,
  artistId: number,
  albumTitle: string,
): Promise<{ path: string; contentType: string } | null> {
  const db = getDb()
  const localAlbumId = findLocalAlbumId(db, artistId, albumTitle)

  if (localAlbumId) {
    const override = await getUserAlbumOverride(localAlbumId)
    if (override) return override
  }

  const archived = await fetchCoverArtArchive(releaseGroupMbid)
  if (archived) return archived

  if (localAlbumId) {
    const tracks = db
      .prepare('SELECT id FROM tracks WHERE album_id = ? AND file_path IS NOT NULL ORDER BY id LIMIT 5')
      .all(localAlbumId) as { id: number }[]
    for (const { id } of tracks) {
      const cover = await getTrackCoverFile(id)
      if (cover) return cover
    }
  }

  return artistPortraitFallbackForAlbum(artistId)
}

// Présent/fantôme par TITRE normalisé, pas par id externe : MusicBrainz n'a
// aucun identifiant stocké côté titres locaux aujourd'hui (contrairement au
// chemin Spotify, qui a spotify_id). Scanne les tracklists déjà mises en
// cache (core:release-group-tracks:*, écrites par getAlbumTracksCore
// ci-dessus) pour retrouver titre + artiste de chaque recording MBID demandé,
// puis rejoint sur l'artiste local par nom normalisé et le titre par nom
// normalisé — même utilitaire (normalizeArtist/normalizeTitle) que le moteur
// de dédoublonnage (module 01), pas une nouvelle heuristique inventée ici.
export function getLocalTracksForRecordingIds(recordingIds: string[]): (LibraryTrack & { externalId: string })[] {
  if (recordingIds.length === 0) return []
  const db = getDb()
  const wanted = new Set(recordingIds)

  const cacheRows = db
    .prepare("SELECT payload_json AS json FROM api_cache WHERE cache_key LIKE 'core:release-group-tracks:%'")
    .all() as { json: string }[]

  const info = new Map<string, { title: string; artistName: string }>()
  for (const row of cacheRows) {
    let tracks: CoreAlbumTrack[]
    try {
      tracks = JSON.parse(row.json) as CoreAlbumTrack[]
    } catch {
      continue
    }
    if (!Array.isArray(tracks)) continue
    for (const t of tracks) {
      if (wanted.has(t.id) && !info.has(t.id)) {
        info.set(t.id, { title: t.name, artistName: t.artists[0]?.name ?? '' })
      }
    }
  }
  if (info.size === 0) return []

  const localArtists = db.prepare('SELECT id, name FROM artists').all() as { id: number; name: string }[]

  const results: (LibraryTrack & { externalId: string })[] = []
  for (const [recordingId, { title, artistName }] of info) {
    const needleArtist = normalizeArtist(artistName)
    const artist = localArtists.find((a) => normalizeArtist(a.name) === needleArtist)
    if (!artist) continue

    const rows = db
      .prepare(
        `SELECT t.id AS id, t.title AS title, a.name AS artist, al.title AS album,
                t.duration_seconds AS duration, t.added_at AS addedAt, t.file_path AS filePath,
                t.artist_id AS artistId, t.album_id AS albumId
         FROM tracks t
         JOIN artists a ON a.id = t.artist_id
         LEFT JOIN albums al ON al.id = t.album_id
         WHERE t.artist_id = ?`,
      )
      .all(artist.id) as {
      id: number
      title: string
      artist: string
      album: string | null
      duration: number | null
      addedAt: string
      filePath: string | null
      artistId: number
      albumId: number | null
    }[]

    const needleTitle = normalizeTitle(title)
    const match = rows.find((r) => normalizeTitle(r.title) === needleTitle)
    if (match) {
      results.push({ ...match, downloaded: match.filePath !== null, externalId: recordingId })
    }
  }
  return results
}
