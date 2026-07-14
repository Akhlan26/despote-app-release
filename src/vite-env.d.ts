/// <reference types="vite/client" />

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
  }
}
