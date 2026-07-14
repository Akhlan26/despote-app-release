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
  }
}
