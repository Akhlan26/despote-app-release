import { contextBridge, ipcRenderer } from 'electron'

// Seule porte d'entrée du renderer vers le main process. Chaque méthode
// exposée ici doit correspondre à un canal `ipcMain.handle` précis et
// n'accepter/retourner que des données sérialisables — jamais d'objet Node
// (fs, child_process...) ni de référence directe.
contextBridge.exposeInMainWorld('despote', {
  getVersion: (): Promise<string> => ipcRenderer.invoke('app:getVersion'),
  dbHealth: (): Promise<{ encrypted: boolean; tables: string[]; trackCount: number }> =>
    ipcRenderer.invoke('db:health'),
  authStatus: (): Promise<{ connected: boolean }> => ipcRenderer.invoke('auth:status'),
  authLogin: (): Promise<{ connected: boolean }> => ipcRenderer.invoke('auth:login'),
  authLogout: (): Promise<{ connected: boolean }> => ipcRenderer.invoke('auth:logout'),
  importFromSpotify: (): Promise<{
    playlistsImported: number
    playlistsSkipped: { name: string; reason: string }[]
    totalTracksInLibrary: number
  }> => ipcRenderer.invoke('library:importFromSpotify'),

  enqueueDownloads: (): Promise<{ enqueued: number }> => ipcRenderer.invoke('download:enqueueAll'),
  downloadStatus: (): Promise<{
    pending: number
    failed: number
    totalTracks: number
    downloadedTracks: number
    isDownloading: boolean
  }> => ipcRenderer.invoke('download:status'),
  startDownloads: (): Promise<{ started: boolean }> => ipcRenderer.invoke('download:start'),
  stopDownloads: (): Promise<void> => ipcRenderer.invoke('download:stop'),
  onDownloadProgress: (
    callback: (progress: {
      trackId: number
      title: string
      artist: string
      status: 'downloading' | 'completed' | 'failed'
      error?: string
      remaining: number
    }) => void,
  ): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, progress: unknown) =>
      callback(progress as never)
    ipcRenderer.on('download:progress', listener)
    return () => ipcRenderer.removeListener('download:progress', listener)
  },
  onDownloadFinished: (callback: (result: { reason: string }) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, result: unknown) =>
      callback(result as never)
    ipcRenderer.on('download:finished', listener)
    return () => ipcRenderer.removeListener('download:finished', listener)
  },
  openMusicFolder: (): Promise<void> => ipcRenderer.invoke('download:openMusicFolder'),

  retryFailedDownloads: (): Promise<{ retried: number }> => ipcRenderer.invoke('download:retryFailed'),
  listFailedDownloads: (): Promise<{ title: string; artist: string; error: string }[]> =>
    ipcRenderer.invoke('download:listFailed'),

  listPlaylists: (): Promise<{ id: number; name: string; trackCount: number; downloadedCount: number }[]> =>
    ipcRenderer.invoke('library:listPlaylists'),
  downloadPlaylist: (playlistId: number): Promise<{ started: boolean }> =>
    ipcRenderer.invoke('download:playlist', playlistId),
  onPlaylistProgress: (
    callback: (progress: {
      playlistId: number
      title: string
      artist: string
      status: 'downloading' | 'copied' | 'failed'
      error?: string
      remaining: number
    }) => void,
  ): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, progress: unknown) => callback(progress as never)
    ipcRenderer.on('playlist:progress', listener)
    return () => ipcRenderer.removeListener('playlist:progress', listener)
  },
  onPlaylistFinished: (
    callback: (result: {
      playlistId: number
      copied: number
      failed: number
      stopReason: 'done' | 'stopped' | 'circuit-breaker'
    }) => void,
  ): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, result: unknown) => callback(result as never)
    ipcRenderer.on('playlist:finished', listener)
    return () => ipcRenderer.removeListener('playlist:finished', listener)
  },
  pausePlaylistDownload: (playlistId: number): Promise<void> =>
    ipcRenderer.invoke('download:pausePlaylist', playlistId),
  listPlaylistFailed: (playlistId: number): Promise<{ title: string; artist: string; error: string }[]> =>
    ipcRenderer.invoke('download:listPlaylistFailed', playlistId),

  getTracks: (options: {
    search?: string
    sortBy?: 'added_at' | 'title' | 'artist' | 'album'
    sortDir?: 'asc' | 'desc'
  }): Promise<
    {
      id: number
      title: string
      artist: string
      album: string | null
      duration: number | null
      addedAt: string
      downloaded: boolean
      filePath: string | null
    }[]
  > => ipcRenderer.invoke('library:getTracks', options),

  getPlaylistTrackList: (
    playlistId: number,
  ): Promise<
    {
      id: number
      title: string
      artist: string
      album: string | null
      duration: number | null
      addedAt: string
      downloaded: boolean
      filePath: string | null
    }[]
  > => ipcRenderer.invoke('library:getPlaylistTrackList', playlistId),

  getLyrics: (trackId: number): Promise<string | null> => ipcRenderer.invoke('library:getLyrics', trackId),
  getTrackCover: (trackId: number): Promise<string | null> =>
    ipcRenderer.invoke('library:getTrackCover', trackId),

  createPlaylist: (name: string): Promise<{ id: number }> => ipcRenderer.invoke('library:createPlaylist', name),
  renamePlaylist: (playlistId: number, name: string): Promise<void> =>
    ipcRenderer.invoke('library:renamePlaylist', playlistId, name),
  deletePlaylist: (playlistId: number): Promise<void> => ipcRenderer.invoke('library:deletePlaylist', playlistId),
  addTrackToPlaylist: (playlistId: number, trackId: number): Promise<void> =>
    ipcRenderer.invoke('library:addTrackToPlaylist', playlistId, trackId),
  removeTrackFromPlaylist: (playlistId: number, trackId: number): Promise<void> =>
    ipcRenderer.invoke('library:removeTrackFromPlaylist', playlistId, trackId),
})
