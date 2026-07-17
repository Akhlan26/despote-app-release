import { getValidAccessToken } from '../auth/spotifyAuth'
import { SpotifyRateLimitedError, RATE_LIMIT_AUTO_RETRY_CEILING_SECONDS } from './rateLimitError'

const API_BASE = 'https://api.spotify.com/v1'

export interface SpotifyArtist {
  id: string
  name: string
}

export interface SpotifyAlbum {
  id: string
  name: string
  release_date: string
  total_tracks: number
  artists: SpotifyArtist[]
  images: { url: string }[]
}

// Superset de FullSpotifyTrack (cf. plus bas) : les endpoints d'import
// (/me/tracks, /playlists/{id}/items) renvoient déjà l'objet track complet
// sur le réseau — le typer en entier ici (au lieu d'un sous-ensemble réduit
// à ce que l'import utilisait jusque-là) permet de conserver tout ce dont
// spotDL a besoin (ISRC, numéros de piste/disque, jaquette...) sans jamais
// avoir à retaper l'API au moment du téléchargement. Voir spotifyImport.ts
// (upsertTrack) et spotdlRunner.ts (fetchFullTrackCached).
export interface SpotifyTrack {
  id: string
  name: string
  duration_ms: number
  disc_number: number
  track_number: number
  explicit: boolean
  external_urls: { spotify: string }
  external_ids: { isrc?: string }
  artists: SpotifyArtist[]
  album: SpotifyAlbum
  is_local: boolean
}

export interface SpotifyPlaylist {
  id: string
  name: string
}

export interface ImportedEntry {
  addedAt: string
  track: SpotifyTrack
}

interface PaginatedResponse<T> {
  items: T[]
  next: string | null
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
export { SpotifyRateLimitedError }

async function spotifyFetch<T>(url: string): Promise<T> {
  for (;;) {
    const token = await getValidAccessToken()
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } })

    if (res.status === 429) {
      const retryAfterSeconds = Number(res.headers.get('Retry-After') ?? '1')
      if (retryAfterSeconds > RATE_LIMIT_AUTO_RETRY_CEILING_SECONDS) {
        throw new SpotifyRateLimitedError(retryAfterSeconds)
      }
      await new Promise((resolve) => setTimeout(resolve, (retryAfterSeconds + 1) * 1000))
      continue
    }

    if (!res.ok) {
      throw new Error(`Erreur API Spotify (HTTP ${res.status}) sur ${url}`)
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

export async function fetchAllPlaylists(): Promise<SpotifyPlaylist[]> {
  return paginateAll<SpotifyPlaylist>(`${API_BASE}/me/playlists?limit=50`)
}

interface PlaylistItemEntry {
  added_at: string
  is_local: boolean
  item: (SpotifyTrack & { type: 'track' }) | { type: 'episode' } | null
}

export async function fetchPlaylistItems(playlistId: string): Promise<ImportedEntry[]> {
  const raw = await paginateAll<PlaylistItemEntry>(
    `${API_BASE}/playlists/${playlistId}/items?limit=100`,
  )

  return raw
    .filter(
      (entry): entry is PlaylistItemEntry & { item: SpotifyTrack & { type: 'track' } } =>
        !entry.is_local && entry.item?.type === 'track',
    )
    .map((entry) => ({ addedAt: entry.added_at, track: entry.item }))
}

interface SavedTrackEntry {
  added_at: string
  track: SpotifyTrack | null
}

export async function fetchLikedTracks(): Promise<ImportedEntry[]> {
  const raw = await paginateAll<SavedTrackEntry>(`${API_BASE}/me/tracks?limit=50`)

  return raw
    .filter((entry): entry is SavedTrackEntry & { track: SpotifyTrack } => Boolean(entry.track) && !entry.track!.is_local)
    .map((entry) => ({ addedAt: entry.added_at, track: entry.track }))
}

// Alias : SpotifyTrack contient déjà tous les champs nécessaires à spotDL
// (cf. son commentaire plus haut). Gardé comme nom distinct côté appelants
// (spotdlRunner.ts) car sémantiquement différent (métadonnées complètes mises
// en cache, pas une entrée de playlist), mais structurellement identique.
export type FullSpotifyTrack = SpotifyTrack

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
export async function fetchFullTrack(spotifyId: string): Promise<FullSpotifyTrack> {
  return spotifyFetch<FullSpotifyTrack>(`${API_BASE}/tracks/${spotifyId}`)
}
