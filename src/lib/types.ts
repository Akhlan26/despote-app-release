export interface LibraryTrack {
  id: number
  title: string
  artist: string
  album: string | null
  duration: number | null
  addedAt: string
  downloaded: boolean
  filePath: string | null
}

export interface PlaylistInfo {
  id: number
  name: string
  trackCount: number
  downloadedCount: number
  // mtime du fichier de pochette personnalisée (null si aucune, cf.
  // getPlaylistCoverVersion côté main process) — sert de cache-buster pour
  // l'URL despote-media://playlist-cover/<id>?v=..., pas juste un indicateur.
  coverVersion: number | null
}
