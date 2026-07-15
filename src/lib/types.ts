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
}
