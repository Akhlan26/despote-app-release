import { getValidAccessToken } from './auth/spotifyAuth'
import { ExternalRateLimitedError, RATE_LIMIT_AUTO_RETRY_CEILING_SECONDS } from './rateLimitError'

const API_BASE = 'https://api.spotify.com/v1'

export interface ExternalArtist {
  id: string
  name: string
}

export interface ExternalAlbum {
  id: string
  name: string
  release_date: string
  total_tracks: number
  artists: ExternalArtist[]
  images: { url: string }[]
}

// Superset de FullExternalTrack (cf. plus bas) : les endpoints d'import
// (/me/tracks, /playlists/{id}/items) renvoient déjà l'objet track complet
// sur le réseau — le typer en entier ici (au lieu d'un sous-ensemble réduit
// à ce que l'import utilisait jusque-là) permet de conserver tout ce dont
// spotDL a besoin (ISRC, numéros de piste/disque, jaquette...) sans jamais
// avoir à retaper l'API au moment du téléchargement. Voir spotifyImport.ts
// (upsertTrack) et spotdlRunner.ts (fetchFullTrackCached).
export interface ExternalTrack {
  id: string
  name: string
  duration_ms: number
  disc_number: number
  track_number: number
  explicit: boolean
  external_urls: { spotify: string }
  external_ids: { isrc?: string }
  artists: ExternalArtist[]
  album: ExternalAlbum
  is_local: boolean
}

// snapshot_id : identifiant opaque que Spotify change à chaque modification
// de la playlist (ajout/retrait/réorganisation, et parfois un simple
// renommage — cf. module 02 §3). Le fast path de la sync incrémentale
// compare cette valeur au lieu du contenu : identique → zéro appel /items.
export interface ExternalPlaylist {
  id: string
  name: string
  snapshot_id: string
}

export interface ImportedEntry {
  addedAt: string
  track: ExternalTrack
}

interface PaginatedResponse<T> {
  items: T[]
  next: string | null
  // Présent sur toutes les réponses paginées Spotify réelles ; seul
  // fetchLikedTracksTotal (module 02) le lit, mais autant le typer une
  // bonne fois ici plutôt que dupliquer l'interface pour un champ.
  total: number
}

// Vérifié le 14/07/2026 contre l'API réelle (pas les connaissances
// d'entraînement) : `/v1/playlists/{id}/tracks` renvoie désormais 403, le bon
// endpoint est `/v1/playlists/{id}/items`, dont les entrées utilisent la clé
// `item` (pas `track`) — contrairement à `/v1/me/tracks` qui utilise `track`.
//
// Limite Spotify confirmée (changement API de février 2026, cf. CLAUDE.md
// "Points bloquants") : cet endpoint renvoie 403 pour toute playlist dont
// l'utilisateur n'est ni propriétaire ni collaborateur — même si elle
// apparaît dans /me/playlists (playlists suivies). Rien à corriger ici, c'est
// une restriction de la plateforme ; l'appelant (spotifyImport.ts) doit
// simplement ignorer ces playlists proprement.
//
// Un 429 avec un Retry-After court (quelques secondes) est un throttling
// normal — on patiente et on continue, en bon citoyen de l'API. Un
// Retry-After long (observé en pratique : ~50 000s après un usage intensif)
// est un vrai blocage prolongé : le respecter en silence bloquerait tout un
// worker de téléchargement pendant des heures sans que l'utilisateur ne
// comprenne pourquoi rien n'avance. Au-delà du seuil, on lève une erreur
// typée immédiatement pour que l'appelant puisse arrêter proprement et
// prévenir l'utilisateur, plutôt que de continuer à interroger une API qui a
// explicitement demandé d'attendre (la retenter quand même serait aussi une
// mauvaise pratique vis-à-vis de Spotify).
// Réexportée : downloadManager.ts/playlistDownload.ts importent déjà cette
// erreur depuis ce module, pas la peine de leur faire pointer vers
// rateLimitError.ts directement.
export { ExternalRateLimitedError }

export async function spotifyFetch<T>(url: string): Promise<T> {
  for (;;) {
    const token = await getValidAccessToken()
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } })

    if (res.status === 429) {
      const retryAfterSeconds = Number(res.headers.get('Retry-After') ?? '1')
      if (retryAfterSeconds > RATE_LIMIT_AUTO_RETRY_CEILING_SECONDS) {
        throw new ExternalRateLimitedError(retryAfterSeconds)
      }
      await new Promise((resolve) => setTimeout(resolve, (retryAfterSeconds + 1) * 1000))
      continue
    }

    if (!res.ok) {
      // Le corps de la réponse Spotify (souvent { error: { message: "..." } })
      // porte la vraie raison (id malformé, endpoint dévoyé, scope manquant...)
      // — le code HTTP seul ne suffisait pas à diagnostiquer un 400 réel
      // rencontré en test manuel le 27/07/2026 (module 04).
      const body = await res.text().catch(() => '')
      throw new Error(`Erreur API Spotify (HTTP ${res.status}) sur ${url}${body ? ` — ${body}` : ''}`)
    }

    return (await res.json()) as T
  }
}

async function paginateAll<T>(firstUrl: string): Promise<T[]> {
  const results: T[] = []
  let url: string | null = firstUrl

  while (url) {
    const page: PaginatedResponse<T> = await spotifyFetch<PaginatedResponse<T>>(url)
    results.push(...page.items)
    url = page.next
  }

  return results
}

export async function fetchAllPlaylists(): Promise<ExternalPlaylist[]> {
  return paginateAll<ExternalPlaylist>(`${API_BASE}/me/playlists?limit=50`)
}

interface PlaylistItemEntry {
  added_at: string
  is_local: boolean
  item: (ExternalTrack & { type: 'track' }) | { type: 'episode' } | null
}

export async function fetchPlaylistItems(playlistId: string): Promise<ImportedEntry[]> {
  const raw = await paginateAll<PlaylistItemEntry>(
    `${API_BASE}/playlists/${playlistId}/items?limit=100`,
  )

  return raw
    .filter(
      (entry): entry is PlaylistItemEntry & { item: ExternalTrack & { type: 'track' } } =>
        !entry.is_local && entry.item?.type === 'track',
    )
    .map((entry) => ({ addedAt: entry.added_at, track: entry.item }))
}

interface SavedTrackEntry {
  added_at: string
  track: ExternalTrack | null
}

export async function fetchLikedTracks(): Promise<ImportedEntry[]> {
  const raw = await paginateAll<SavedTrackEntry>(`${API_BASE}/me/tracks?limit=50`)

  return raw
    .filter((entry): entry is SavedTrackEntry & { track: ExternalTrack } => Boolean(entry.track) && !entry.track!.is_local)
    .map((entry) => ({ addedAt: entry.added_at, track: entry.track }))
}

// Nombre total de titres likés côté Spotify (un seul appel, limit=1) — sert
// uniquement à détecter un retrait (mismatch vs le compte local, cf. module
// 02 §3) : le curseur added_at ci-dessous ne voit jamais les retraits, un
// total qui ne colle plus après application des ajouts est le seul signal
// disponible.
export async function fetchLikedTracksTotal(): Promise<number> {
  const page = await spotifyFetch<PaginatedResponse<SavedTrackEntry>>(`${API_BASE}/me/tracks?limit=1`)
  return page.total
}

// Fast path des ajouts (module 02 §3) : /me/tracks est trié par added_at
// décroissant, donc dès qu'une entrée à un added_at ≤ sinceAddedAt (déjà
// connu localement) est rencontrée, tout ce qui suit l'est aussi — on arrête
// la pagination au lieu de tout re-parcourir. sinceAddedAt=null (jamais
// synchronisé) équivaut à fetchLikedTracks() complet.
export async function fetchLikedTracksIncremental(sinceAddedAt: string | null): Promise<ImportedEntry[]> {
  const results: ImportedEntry[] = []
  let url: string | null = `${API_BASE}/me/tracks?limit=50`

  outer: while (url) {
    const page: PaginatedResponse<SavedTrackEntry> = await spotifyFetch<PaginatedResponse<SavedTrackEntry>>(url)
    for (const entry of page.items) {
      if (sinceAddedAt !== null && entry.added_at <= sinceAddedAt) break outer
      if (!entry.track || entry.track.is_local) continue
      results.push({ addedAt: entry.added_at, track: entry.track })
    }
    url = page.next
  }

  return results
}

// Alias : ExternalTrack contient déjà tous les champs nécessaires à spotDL
// (cf. son commentaire plus haut). Gardé comme nom distinct côté appelants
// (spotdlRunner.ts) car sémantiquement différent (métadonnées complètes mises
// en cache, pas une entrée de playlist), mais structurellement identique.
export type FullExternalTrack = ExternalTrack

// Objet track complet (utilisé pour construire un fichier .spotdl et éviter
// que spotDL n'ait besoin de son propre appel à l'API Spotify — voir
// spotdlRunner.ts pour le raisonnement complet). Utilisé seulement en
// fallback pour les titres importés avant l'ajout du stockage de métadonnées
// complètes à l'import (cf. spotifyImport.ts, upsertTrack).
//
// NE PAS remplacer par l'endpoint /v1/tracks?ids=... (plusieurs titres en un
// appel) pour réduire le nombre de requêtes : testé en pratique le
// 16/07/2026, il renvoie 403 — marqué "Deprecated" dans la doc officielle
// (developer.spotify.com/documentation/web-api/reference/get-several-tracks),
// contrairement à cet endpoint unitaire qui, lui, fonctionne toujours. Voir
// CLAUDE.md ("Points bloquants connus") pour le raisonnement complet et
// pourquoi le rattrapage en masse se fait autrement (réimport, pas un appel
// batch).
export async function fetchFullTrack(spotifyId: string): Promise<FullExternalTrack> {
  return spotifyFetch<FullExternalTrack>(`${API_BASE}/tracks/${spotifyId}`)
}

// Module 04 (Pages Artiste/Album). Endpoints vérifiés à la main le 27/07/2026
// avant codage (règle §1bis, cf. Journal de 04_MODULE_PAGES_ARTISTE_ALBUM.md) :
// réponses paginées normales, aucune dépréciation.
export interface ExternalArtistAlbum {
  id: string
  name: string
  album_type: 'album' | 'single' | 'compilation'
  release_date: string
  total_tracks: number
  images: { url: string }[]
  artists: ExternalArtist[]
}

// limit=10, PAS 20 : le correctif précédent (20) partait d'une fausse cause
// racine. Bissection testée en pratique le 27/07/2026 (vrai compte Spotify,
// token du Client ID BYOC réel — PAS la console développeur officielle, qui
// utilise le client Spotify propre et n'aurait jamais reproduit le bug) sur
// CET endpoint précis : limit=1..10 → 200 OK, limit=11..50 → HTTP 400
// {"error":{"status":400,"message":"Invalid limit"}} à chaque fois, y
// compris SANS include_groups. Le message "Invalid limit" est donc littéral
// (contrairement à l'hypothèse initiale d'un refus catalogue déguisé) : cet
// endpoint plafonne réellement à 10 pour ce type de compte/app, alors que
// d'autres endpoints de ce fichier (playlists, titres likés) acceptent 50 —
// et que /v1/albums/{id}/tracks (fetchAlbumTracks, ci-dessous) accepte lui
// aussi 50 sans problème, vérifié dans la même session. Voir Journal de
// 04_MODULE_PAGES_ARTISTE_ALBUM.md pour le détail de l'investigation.
export async function fetchArtistAlbums(artistSpotifyId: string): Promise<ExternalArtistAlbum[]> {
  return paginateAll<ExternalArtistAlbum>(
    `${API_BASE}/artists/${artistSpotifyId}/albums?include_groups=album,single,compilation&limit=10`,
  )
}

// Objet track SIMPLIFIÉ (pas ExternalTrack) : cet endpoint ne renvoie ni
// `album` (déjà connu par l'appelant, on est sur SA page) ni `external_ids`
// (ISRC) — vérifié en pratique le 27/07/2026, pas une supposition. Suffisant
// pour l'affichage tracklist (présent vs fantôme) ; un fantôme mis en
// téléchargement repasse par fetchFullTrack (métadonnées complètes requises
// par spotDL, cf. son commentaire plus haut) avant d'entrer dans la
// bibliothèque — voir library/artistAlbum.ts::enqueueGhostTrackDownload.
export interface ExternalAlbumTrackSimplified {
  id: string
  name: string
  track_number: number
  disc_number: number
  duration_ms: number
  explicit: boolean
  is_local: boolean
  artists: ExternalArtist[]
}

// limit=50 : testé en pratique le 27/07/2026 (même session que le correctif
// de fetchArtistAlbums ci-dessus) avec `?limit=` explicite à 10/20/49/50 —
// contrairement à /artists/{id}/albums, CET endpoint accepte 50 sans
// problème (200 à chaque valeur), pas de plafond caché ici.
export async function fetchAlbumTracks(albumSpotifyId: string): Promise<ExternalAlbumTrackSimplified[]> {
  return paginateAll<ExternalAlbumTrackSimplified>(`${API_BASE}/albums/${albumSpotifyId}/tracks?limit=50`)
}
