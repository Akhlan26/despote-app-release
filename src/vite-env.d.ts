/// <reference types="vite/client" />

interface DespoteLibraryTrack {
  id: number
  title: string
  artist: string
  album: string | null
  duration: number | null
  addedAt: string
  downloaded: boolean
  filePath: string | null
}

interface Window {
  despote: {
    getVersion: () => Promise<string>
    dbHealth: () => Promise<{ encrypted: boolean; tables: string[]; trackCount: number }>
    authStatus: () => Promise<{ connected: boolean }>
    authLogin: () => Promise<{ connected: boolean }>
    authLogout: () => Promise<{ connected: boolean }>
    importFromSpotify: () => Promise<{
      playlistsImported: number
      playlistsSkipped: { name: string; reason: string }[]
      totalTracksInLibrary: number
    }>
    enqueueDownloads: () => Promise<{ enqueued: number }>
    downloadStatus: () => Promise<{
      pending: number
      failed: number
      totalTracks: number
      downloadedTracks: number
      isDownloading: boolean
    }>
    startDownloads: () => Promise<{ started: boolean }>
    stopDownloads: () => Promise<void>
    onDownloadProgress: (
      callback: (progress: {
        trackId: number
        title: string
        artist: string
        status: 'downloading' | 'completed' | 'failed'
        error?: string
        remaining: number
      }) => void,
    ) => () => void
    onDownloadFinished: (callback: (result: { reason: string }) => void) => () => void
    openMusicFolder: () => Promise<void>

    retryFailedDownloads: () => Promise<{ retried: number }>
    listFailedDownloads: () => Promise<{ title: string; artist: string; error: string }[]>

    listPlaylists: () => Promise<{ id: number; name: string; trackCount: number; downloadedCount: number }[]>
    downloadPlaylist: (playlistId: number) => Promise<{ started: boolean }>
    onPlaylistProgress: (
      callback: (progress: {
        playlistId: number
        title: string
        artist: string
        status: 'downloading' | 'copied' | 'failed'
        error?: string
        remaining: number
      }) => void,
    ) => () => void
    onPlaylistFinished: (
      callback: (result: {
        playlistId: number
        copied: number
        failed: number
        stopReason: 'done' | 'stopped' | 'circuit-breaker'
      }) => void,
    ) => () => void
    pausePlaylistDownload: (playlistId: number) => Promise<void>
    listPlaylistFailed: (playlistId: number) => Promise<{ title: string; artist: string; error: string }[]>

    getTracks: (options: {
      search?: string
      sortBy?: 'added_at' | 'title' | 'artist' | 'album'
      sortDir?: 'asc' | 'desc'
    }) => Promise<DespoteLibraryTrack[]>
    getPlaylistTrackList: (playlistId: number) => Promise<DespoteLibraryTrack[]>
    getLyrics: (trackId: number) => Promise<string | null>
    getTrackCover: (trackId: number) => Promise<string | null>

    createPlaylist: (name: string) => Promise<{ id: number }>
    renamePlaylist: (playlistId: number, name: string) => Promise<void>
    deletePlaylist: (playlistId: number) => Promise<void>
    addTrackToPlaylist: (playlistId: number, trackId: number) => Promise<void>
    removeTrackFromPlaylist: (playlistId: number, trackId: number) => Promise<void>
  }
}
