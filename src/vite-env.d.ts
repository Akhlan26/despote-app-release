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

interface DespoteProfileSummary {
  id: string
  name: string
  hasPin: boolean
  createdAt: string
  isLegacy: boolean
  pictureVersion: number | null
}

interface Window {
  despote: {
    getVersion: () => Promise<string>

    listProfiles: () => Promise<DespoteProfileSummary[]>
    getLastActiveProfile: () => Promise<string | null>
    profileHasPin: (profileId: string) => Promise<boolean>
    createProfile: (name: string, pin: string | null) => Promise<DespoteProfileSummary>
    renameProfile: (profileId: string, currentPin: string | null, name: string) => Promise<void>
    setProfilePin: (profileId: string, currentPin: string | null, newPin: string | null) => Promise<void>
    deleteProfile: (profileId: string, currentPin: string | null) => Promise<void>
    setProfilePicture: (profileId: string, currentPin: string | null) => Promise<{ updated: boolean }>
    removeProfilePicture: (profileId: string, currentPin: string | null) => Promise<void>
    unlockProfile: (profileId: string, pin: string) => Promise<{ ok: boolean; lockedForSeconds?: number }>
    activateProfile: (
      profileId: string,
      pin: string | null,
    ) => Promise<{ ok: true; id: string; name: string } | { ok: false; lockedForSeconds?: number }>
    switchProfile: () => Promise<{ ok: true }>

    dbHealth: () => Promise<{ encrypted: boolean; tables: string[]; trackCount: number }>
    authStatus: () => Promise<{ connected: boolean }>
    authLogin: () => Promise<{ connected: boolean }>
    authLogout: () => Promise<{ connected: boolean }>

    getSpotifyClientId: () => Promise<{ clientId: string | null }>
    setSpotifyClientId: (clientId: string) => Promise<void>
    validateClientId: (clientId: string) => Promise<{ valid: boolean; message?: string }>
    getRedirectUri: () => Promise<string>
    openSpotifyDashboard: () => Promise<void>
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
    onDownloadFinished: (
      callback: (result: { reason: string; retryAfterSeconds?: number; message?: string }) => void,
    ) => () => void
    openMusicFolder: () => Promise<void>

    retryFailedDownloads: () => Promise<{ retried: number }>
    listFailedDownloads: () => Promise<{ title: string; artist: string; error: string }[]>

    listPlaylists: () => Promise<
      { id: number; name: string; trackCount: number; downloadedCount: number; coverVersion: number | null }[]
    >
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
        stopReason: 'done' | 'stopped' | 'rate-limited' | 'error'
        retryAfterSeconds?: number
        message?: string
      }) => void,
    ) => () => void
    pausePlaylistDownload: (playlistId: number) => Promise<void>
    listPlaylistFailed: (playlistId: number) => Promise<{ title: string; artist: string; error: string }[]>

    getTracks: (options: {
      search?: string
      sortBy?: import('../electron/library/tracks').TrackSortBy
      sortDir?: import('../electron/library/tracks').SortDir
    }) => Promise<DespoteLibraryTrack[]>
    getPlaylistTrackList: (playlistId: number) => Promise<DespoteLibraryTrack[]>
    getLyrics: (trackId: number) => Promise<string | null>
    getTrackCover: (trackId: number) => Promise<string | null>
    deleteTrack: (trackId: number) => Promise<void>

    createPlaylist: (name: string) => Promise<{ id: number }>
    renamePlaylist: (playlistId: number, name: string) => Promise<void>
    deletePlaylist: (playlistId: number) => Promise<void>
    addTrackToPlaylist: (playlistId: number, trackId: number) => Promise<void>
    removeTrackFromPlaylist: (playlistId: number, trackId: number) => Promise<void>
    getPlaylistCoverTrackIds: (playlistId: number) => Promise<number[]>
    setPlaylistCover: (playlistId: number) => Promise<{ updated: boolean }>
    removePlaylistCover: (playlistId: number) => Promise<void>

    enqueueAndPrioritize: (trackIds: number[]) => Promise<{ enqueued: number }>
    downloadTrack: (trackId: number) => Promise<{ success: boolean; error?: string }>

    getAppState: (key: import('../electron/library/appState').AppStateKey) => Promise<string | null>
    setAppState: (key: import('../electron/library/appState').AppStateKey, value: string) => Promise<void>

    onBeforeQuit: (callback: () => void) => () => void
    confirmQuit: () => void
  }
}
