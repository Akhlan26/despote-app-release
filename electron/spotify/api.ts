import { getValidAccessToken } from '../auth/spotifyAuth'

const API_BASE = 'https://api.spotify.com/v1'

export interface SpotifyArtist {
  id: string
  name: string
}

export interface SpotifyAlbum {
  id: string
  name: string
}

export interface SpotifyTrack {
  id: string
  name: string
  duration_ms: number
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
async function spotifyFetch<T>(url: string): Promise<T> {
  for (;;) {
    const token = await getValidAccessToken()
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } })

    if (res.status === 429) {
      const retryAfterSeconds = Number(res.headers.get('Retry-After') ?? '1')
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

export interface FullSpotifyTrack {
  id: string
  name: string
  duration_ms: number
  disc_number: number
  track_number: number
  explicit: boolean
  external_urls: { spotify: string }
  external_ids: { isrc?: string }
  artists: SpotifyArtist[]
  album: {
    name: string
    release_date: string
    total_tracks: number
    artists: SpotifyArtist[]
    images: { url: string }[]
  }
}

// Objet track complet (utilisé pour construire un fichier .spotdl et éviter
// que spotDL n'ait besoin de son propre appel à l'API Spotify — voir
// spotdlRunner.ts pour le raisonnement complet).
export async function fetchFullTrack(spotifyId: string): Promise<FullSpotifyTrack> {
  return spotifyFetch<FullSpotifyTrack>(`${API_BASE}/tracks/${spotifyId}`)
}
