import { contextBridge, ipcRenderer } from 'electron'
import type { AppStateKey } from './library/appState'
import type { TrackSortBy, SortDir } from './library/tracks'
import type { DedupCandidate } from './library/dedup'
import type { MergeResult } from './backup/backupFormat'
import type { SourceSummary, SourceType, SourceConfig } from './sources/sourceStore'
import type { ScanProgress, ScanSummary } from './sources/scanImport'
// Formes noyau, génériques : n'importe quel plugin catalogue (externe
// aujourd'hui) peut alimenter getArtistDiscography/getAlbumTracks avec ces
// formes — le noyau ne doit connaître aucun nom de plugin (cf. CLAUDE.md,
// principe directeur Phase 3).
interface ExternalArtist {
  id: string
  name: string
}

interface ExternalArtistAlbum {
  id: string
  name: string
  // 'ep' : MusicBrainz distingue les EP (discographie noyau,
  // coreDiscography.ts) — le catalogue externe ne les distingue jamais, cette valeur
  // n'apparaît donc que pour un album fourni par le noyau, jamais le plugin.
  album_type: 'album' | 'single' | 'ep' | 'compilation'
  // Vocabulaire MusicBrainz brut, à côté de album_type (rétrocompatibilité
  // plugin) plutôt qu'à sa place — cf. coreDiscography.ts. Le plugin
  // les dérive de son propre album_type (secondaryTypes toujours
  // vide : le plugin ne distingue jamais live/compilation/remix autrement).
  primaryType: string
  secondaryTypes: string[]
  release_date: string
  total_tracks: number
  images: { url: string }[]
  artists: ExternalArtist[]
}

interface ExternalAlbumTrackSimplified {
  id: string
  name: string
  track_number: number
  disc_number: number
  duration_ms: number
  explicit: boolean
  is_local: boolean
  artists: ExternalArtist[]
}

interface DiscographyVerificationEntry {
  albumId: string
  albumName: string
  status: 'match' | 'diff' | 'missing'
  source?: 'itunes' | 'deezer'
  details?: string
}

export type { SourceSummary, SourceType, SourceConfig, ScanProgress, ScanSummary }
export type { ExternalArtist, ExternalArtistAlbum, ExternalAlbumTrackSimplified, DiscographyVerificationEntry }

export type UpdateStatus =
  | { state: 'checking' }
  | { state: 'available'; version: string }
  | { state: 'not-available' }
  | { state: 'downloading'; percent: number }
  | { state: 'downloaded'; version: string }
  | { state: 'error'; message: string }

interface ProfileSummaryDTO {
  id: string
  name: string
  hasPin: boolean
  createdAt: string
  isLegacy: boolean
  pictureVersion: number | null
}

// Seule porte d'entrée du renderer vers le main process. Chaque méthode
// exposée ici doit correspondre à un canal `ipcMain.handle` précis et
// n'accepter/retourner que des données sérialisables — jamais d'objet Node
// (fs, child_process...) ni de référence directe.
// const nommée pour que `typeof despoteApi` capture le type exact de l'API —
// src/vite-env.d.ts importe ce type (DespoteAPI) au lieu de le retyper à la
// main, ce qui laissait jusque-là les deux copies diverger silencieusement.
const despoteApi = {
  getVersion: (): Promise<string> => ipcRenderer.invoke('app:getVersion'),

  // Sélecteur de profil (usage partagé sur une même session Windows) :
  // utilisables avant qu'un profil ne soit actif, cf. leur commentaire côté
  // main.ts.
  listProfiles: (): Promise<ProfileSummaryDTO[]> => ipcRenderer.invoke('profiles:list'),
  getLastActiveProfile: (): Promise<string | null> => ipcRenderer.invoke('profiles:getLastActive'),
  profileHasPin: (profileId: string): Promise<boolean> => ipcRenderer.invoke('profiles:hasPin', profileId),
  createProfile: (name: string, pin: string | null): Promise<ProfileSummaryDTO> =>
    ipcRenderer.invoke('profiles:create', name, pin),
  renameProfile: (profileId: string, currentPin: string | null, name: string): Promise<void> =>
    ipcRenderer.invoke('profiles:rename', profileId, currentPin, name),
  setProfilePin: (profileId: string, currentPin: string | null, newPin: string | null): Promise<void> =>
    ipcRenderer.invoke('profiles:setPin', profileId, currentPin, newPin),
  deleteProfile: (profileId: string, currentPin: string | null): Promise<void> =>
    ipcRenderer.invoke('profiles:delete', profileId, currentPin),
  setProfilePicture: (profileId: string, currentPin: string | null): Promise<{ updated: boolean }> =>
    ipcRenderer.invoke('profiles:setPicture', profileId, currentPin),
  removeProfilePicture: (profileId: string, currentPin: string | null): Promise<void> =>
    ipcRenderer.invoke('profiles:removePicture', profileId, currentPin),
  unlockProfile: (profileId: string, pin: string): Promise<{ ok: boolean; lockedForSeconds?: number }> =>
    ipcRenderer.invoke('profiles:unlock', profileId, pin),
  activateProfile: (
    profileId: string,
    pin: string | null,
  ): Promise<
    | { ok: true; id: string; name: string }
    | {
        ok: false
        lockedForSeconds?: number
        reason?: 'encryption-key-unavailable' | 'database-key-or-corruption' | 'migration-failed'
      }
  > => ipcRenderer.invoke('profiles:activate', profileId, pin),
  switchProfile: (): Promise<{ ok: true }> => ipcRenderer.invoke('profiles:switchProfile'),
  // Émis par le main process quand le profil actif vient d'être supprimé
  // (profiles:delete) SANS passer par switchProfile d'abord — le renderer
  // doit revenir au sélecteur de profil, <App> ne pouvant plus rien faire
  // d'utile pour un profil qui n'existe plus sur le disque.
  onActiveProfileDeleted: (callback: () => void): (() => void) => {
    const listener = () => callback()
    ipcRenderer.on('profiles:activeDeleted', listener)
    return () => ipcRenderer.removeListener('profiles:activeDeleted', listener)
  },

  dbHealth: (): Promise<{ encrypted: boolean; tables: string[]; trackCount: number }> =>
    ipcRenderer.invoke('db:health'),
  authStatus: (): Promise<{ connected: boolean }> => ipcRenderer.invoke('auth:status'),
  authLogin: (): Promise<{ connected: boolean }> => ipcRenderer.invoke('auth:login'),
  authLogout: (): Promise<{ connected: boolean }> => ipcRenderer.invoke('auth:logout'),

  // Config de pré-activation générique (module 16, étape 3) — remplace
  // getExternalClientId/setExternalClientId. Lit/écrit
  // app_state['plugin_config:<pluginId>:<key>']. Accessible avant activation
  // du profil (l'OnboardingWizard en a besoin à l'écran d'accueil).
  getPluginConfig: (pluginId: string, key: string): Promise<string | null> =>
    ipcRenderer.invoke('plugins:getPreActivationConfig', pluginId, key),
  setPluginConfig: (pluginId: string, key: string, value: string): Promise<void> =>
    ipcRenderer.invoke('plugins:setPreActivationConfig', pluginId, key, value),
  validateClientId: (clientId: string): Promise<{ valid: boolean; message?: string }> =>
    ipcRenderer.invoke('auth:validateClientId', clientId),
  getRedirectUri: (): Promise<string> => ipcRenderer.invoke('auth:getRedirectUri'),
  openExternalDashboard: (): Promise<void> => ipcRenderer.invoke('auth:openExternalDashboard'),
  importFromExternal: (): Promise<{
    playlistsImported: number
    playlistsSkipped: { name: string; reason: string }[]
    totalTracksInLibrary: number
  }> => ipcRenderer.invoke('library:importFromExternal'),
  syncIncremental: (): Promise<{
    playlistsFastPathSkipped: number
    playlistsRefetched: number
    playlistsSkipped: { name: string; reason: string }[]
    likedTracksAdded: number
    likedTracksRemoved: number
    totalTracksInLibrary: number
  }> => ipcRenderer.invoke('library:syncIncremental'),
  reconcileLikedTracks: (): Promise<{ likedTracksAdded: number; likedTracksRemoved: number }> =>
    ipcRenderer.invoke('library:reconcileLikedTracks'),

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
  onDownloadFinished: (
    callback: (result: { reason: string; retryAfterSeconds?: number; message?: string }) => void,
  ): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, result: unknown) =>
      callback(result as never)
    ipcRenderer.on('download:finished', listener)
    return () => ipcRenderer.removeListener('download:finished', listener)
  },
  openMusicFolder: (): Promise<void> => ipcRenderer.invoke('download:openMusicFolder'),
  openErrorLog: (): Promise<void> => ipcRenderer.invoke('app:openErrorLog'),

  retryFailedDownloads: (): Promise<{ retried: number }> => ipcRenderer.invoke('download:retryFailed'),
  listFailedDownloads: (): Promise<{ externalId: string; title: string; artist: string; error: string }[]> =>
    ipcRenderer.invoke('download:listFailed'),
  retryFailedTrack: (externalId: string): Promise<void> => ipcRenderer.invoke('download:retryFailedTrack', externalId),
  ignoreFailedTrack: (externalId: string): Promise<void> => ipcRenderer.invoke('download:ignoreFailedTrack', externalId),

  listPlaylists: (): Promise<
    { id: number; name: string; trackCount: number; downloadedCount: number; coverVersion: number | null }[]
  > => ipcRenderer.invoke('library:listPlaylists'),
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
      newlyDownloaded: number
      stopReason: 'done' | 'stopped' | 'rate-limited' | 'error'
      retryAfterSeconds?: number
      message?: string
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
    sortBy?: TrackSortBy
    sortDir?: SortDir
    limit?: number
    offset?: number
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
      artistId: number
      albumId: number | null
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
      artistId: number
      albumId: number | null
    }[]
  > => ipcRenderer.invoke('library:getPlaylistTrackList', playlistId),

  getLyrics: (trackId: number): Promise<string | null> => ipcRenderer.invoke('library:getLyrics', trackId),
  saveLyrics: (trackId: number, content: string): Promise<void> => ipcRenderer.invoke('lyrics:save', trackId, content),
  getTrackCover: (trackId: number): Promise<string | null> =>
    ipcRenderer.invoke('library:getTrackCover', trackId),
  deleteTrack: (trackId: number): Promise<void> => ipcRenderer.invoke('library:deleteTrack', trackId),

  // Module 15 — Gamification. recordPlay : alimente play_history en fin de
  // lecture réelle (piste terminée, changement de piste, ou pause prolongée).
  // getPlaybackStats : lecture seule, dérivée UNIQUEMENT de play_history +
  // tracks + l'activité .lrc — aucun appel réseau, aucune notification.
  recordPlay: (trackId: number, playDurationSeconds: number): Promise<void> =>
    ipcRenderer.invoke('playback:recordPlay', trackId, playDurationSeconds),
  getPlaybackStats: (): Promise<{
    fullListens: number
    totalPlays: number
    totalListeningSeconds: number
    distinctArtists: number
    lrcEdited: number
    firstListenAt: string | null
  }> => ipcRenderer.invoke('playback:getStats'),

  createPlaylist: (name: string): Promise<{ id: number }> => ipcRenderer.invoke('library:createPlaylist', name),
  renamePlaylist: (playlistId: number, name: string): Promise<void> =>
    ipcRenderer.invoke('library:renamePlaylist', playlistId, name),
  deletePlaylist: (playlistId: number): Promise<void> => ipcRenderer.invoke('library:deletePlaylist', playlistId),
  addTrackToPlaylist: (playlistId: number, trackId: number): Promise<void> =>
    ipcRenderer.invoke('library:addTrackToPlaylist', playlistId, trackId),
  removeTrackFromPlaylist: (playlistId: number, trackId: number): Promise<void> =>
    ipcRenderer.invoke('library:removeTrackFromPlaylist', playlistId, trackId),
  getPlaylistCoverTrackIds: (playlistId: number): Promise<number[]> =>
    ipcRenderer.invoke('library:getPlaylistCoverTrackIds', playlistId),
  setPlaylistCover: (playlistId: number): Promise<{ updated: boolean }> =>
    ipcRenderer.invoke('library:setPlaylistCover', playlistId),
  removePlaylistCover: (playlistId: number): Promise<void> =>
    ipcRenderer.invoke('library:removePlaylistCover', playlistId),

  // Module 01 — dédoublonnage. findDuplicates ne fait que détecter (lecture
  // seule) ; mergeDuplicate et dismissDuplicate sont les deux seules actions,
  // toujours déclenchées explicitement par l'utilisateur. Aucun chemin de
  // fichier ne transite ici, seulement des id et un enum fermé.
  findDuplicates: (): Promise<DedupCandidate[]> => ipcRenderer.invoke('dedup:find'),
  dismissDuplicate: (idA: number, idB: number): Promise<void> =>
    ipcRenderer.invoke('dedup:dismiss', idA, idB),
  mergeDuplicate: (keepId: number, dropId: number, fileAction: 'trash' | 'keep'): Promise<void> =>
    ipcRenderer.invoke('dedup:merge', keepId, dropId, fileAction),

  // Module 04 — Pages Artiste/Album. getArtistDiscography renvoie un résultat
  // balisé (ok: false, reason: 'not-linked') plutôt que de jeter : cas attendu
  // (artiste jamais importé avec ses métadonnées externes), pas une erreur
  // IPC générique — cf. le commentaire du handler dans main.ts.
  listArtists: (): Promise<{ id: number; name: string; trackCount: number; downloadedCount: number }[]> =>
    ipcRenderer.invoke('artist:list'),
  getArtistDiscography: (
    artistId: number,
    forceRefresh?: boolean,
  ): Promise<
    | ({ ok: true } & { albums: ExternalArtistAlbum[]; fetchedAt: string; stale: boolean })
    | { ok: false; reason: 'not-linked' }
  > => ipcRenderer.invoke('artist:getDiscography', artistId, forceRefresh),
  getAlbumTracks: (
    albumExternalId: string,
    forceRefresh?: boolean,
  ): Promise<{ tracks: ExternalAlbumTrackSimplified[]; fetchedAt: string; stale: boolean }> =>
    ipcRenderer.invoke('album:getTracks', albumExternalId, forceRefresh),
  // Résolution paresseuse total_tracks + date précise (module 12, §5) : noyau
  // uniquement (albumExternalId = MBID de release-group) — null pour un id
  // externe (total_tracks déjà connu via fetchArtistAlbums, rien à résoudre).
  getAlbumSummary: (albumExternalId: string): Promise<{ totalTracks: number; releaseDate: string } | null> =>
    ipcRenderer.invoke('album:getSummary', albumExternalId),
  syncAllDiscographies: (): Promise<{
    reason: 'done' | 'rate-limited' | 'already-running'
    total: number
    synced: number
    skipped: number
    retryAfterSeconds?: number
  }> => ipcRenderer.invoke('artist:syncAllDiscographies'),
  // Vérification croisée (module 12) : compare les albums déjà chargés côté
  // renderer à iTunes/Deezer — mêmes sources propriétaires que les portraits,
  // même réglage on/off (§07 Réglages) ; "ok: false" si désactivé.
  verifyDiscography: (
    artistId: number,
    albums: { id: string; name: string; release_date: string; total_tracks: number }[],
  ): Promise<
    | { ok: true; checkedAt: string; entries: DiscographyVerificationEntry[] }
    | { ok: false; reason: 'proprietary-sources-disabled' }
  > => ipcRenderer.invoke('artist:verifyDiscography', artistId, albums),
  setCustomImage: (artistId: number): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('artist:setCustomImage', artistId),
  removeCustomImage: (artistId: number): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('artist:removeCustomImage', artistId),
  refreshImage: (artistId: number): Promise<{ ok: boolean; found: boolean }> =>
    ipcRenderer.invoke('artist:refreshImage', artistId),
  // Passage groupé de résolution des portraits (Réglages). L'affichage ne
  // déclenche plus aucun appel réseau : c'est ici que la résolution a lieu.
  syncAllArtistImages: (): Promise<{
    reason: 'done' | 'stopped' | 'already-running'
    total?: number
    found?: number
    missing?: number
  }> => ipcRenderer.invoke('artist:syncAllImages'),
  stopArtistImageSync: (): Promise<void> => ipcRenderer.invoke('artist:stopImageSync'),
  isArtistImageSyncing: (): Promise<boolean> => ipcRenderer.invoke('artist:isImageSyncing'),
  onArtistImagesProgress: (
    callback: (progress: { done: number; total: number; found: number; currentArtist: string }) => void,
  ): (() => void) => {
    const listener = (_e: unknown, progress: { done: number; total: number; found: number; currentArtist: string }) =>
      callback(progress)
    ipcRenderer.on('artistImages:progress', listener)
    return () => ipcRenderer.removeListener('artistImages:progress', listener)
  },
  onArtistImagesFinished: (
    callback: (result: { reason: string; total: number; found: number; missing: number }) => void,
  ): (() => void) => {
    const listener = (_e: unknown, result: { reason: string; total: number; found: number; missing: number }) =>
      callback(result)
    ipcRenderer.on('artistImages:finished', listener)
    return () => ipcRenderer.removeListener('artistImages:finished', listener)
  },
  // Crédits du portrait servi (auteur + licence). null quand l'image ne vient
  // pas d'une source à attribution — portrait custom, pochette locale, externe.
  getArtistImageCredit: (
    artistId: number,
  ): Promise<{
    source: string
    attribution?: { author?: string; license?: string; licenseUrl?: string; sourceUrl?: string }
  } | null> => ipcRenderer.invoke('artist:getImageCredit', artistId),
  // Sources de portraits dont les CGU encadrent l'usage commercial (Deezer,
  // iTunes) : activées par défaut, désactivables pour repasser l'app en
  // 100 % sources ouvertes.
  getArtistImageProprietarySources: (): Promise<boolean> =>
    ipcRenderer.invoke('artist:getProprietarySources'),
  setArtistImageProprietarySources: (enabled: boolean): Promise<void> =>
    ipcRenderer.invoke('artist:setProprietarySources', enabled),
  enqueueGhostTrackDownload: (externalTrackId: string): Promise<{ enqueued: boolean }> =>
    ipcRenderer.invoke('download:enqueueGhostTrack', externalTrackId),
  resolveAlbumExternalId: (albumId: number): Promise<string | null> =>
    ipcRenderer.invoke('album:resolveExternalId', albumId),
  getLocalExternalTrackIds: (): Promise<string[]> => ipcRenderer.invoke('library:getLocalExternalTrackIds'),
  getTracksByExternalIds: (
    externalIds: string[],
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
      artistId: number
      albumId: number | null
      externalId: string
    }[]
  > => ipcRenderer.invoke('library:getTracksByExternalIds', externalIds),

  // Seed E2E (tests/dedup.spec.ts) — voir la garde côté main.ts
  // (!app.isPackaged && DESPOTE_E2E_SEED=1). Pas besoin de regarder cette
  // garde ici : sans handler enregistré côté main (donc en dehors de ce mode
  // de test explicite), ces invoke() rejettent simplement, sans effet.
  __e2eSeedTrack: (input: {
    title: string
    artist: string
    duration: number | null
    externalId?: string | null
    downloaded?: boolean
    queuePending?: boolean
  }): Promise<{ trackId: number; filePath: string | null }> => ipcRenderer.invoke('test:seedTrack', input),
  __e2eSeedPlaylist: (name: string, trackIds: number[]): Promise<number> =>
    ipcRenderer.invoke('test:seedPlaylist', name, trackIds),
  __e2eSeedExternalToken: (token: string): Promise<void> => ipcRenderer.invoke('test:seedExternalToken', token),
  __e2eSeedManyTracks: (count: number): Promise<{ seeded: number }> => ipcRenderer.invoke('test:seedManyTracks', count),

  enqueueAndPrioritize: (trackIds: number[]): Promise<{ enqueued: number }> =>
    ipcRenderer.invoke('download:enqueueAndPrioritize', trackIds),
  downloadTrack: (trackId: number): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('download:track', trackId),

  getAppState: (key: AppStateKey): Promise<string | null> => ipcRenderer.invoke('app:getState', key),
  setAppState: (key: AppStateKey, value: string): Promise<void> =>
    ipcRenderer.invoke('app:setState', key, value),

  // Coordonne la fermeture de la fenêtre avec la sauvegarde de l'état de
  // lecture (cf. commentaire de readyToClose dans main.ts) : le renderer doit
  // explicitement confirmer avoir fini d'écrire avant que la fenêtre ne se
  // ferme réellement.
  onBeforeQuit: (callback: () => void): (() => void) => {
    const listener = () => callback()
    ipcRenderer.on('app:beforeQuit', listener)
    return () => ipcRenderer.removeListener('app:beforeQuit', listener)
  },
  confirmQuit: (): void => ipcRenderer.send('app:confirmQuit'),

  // Mise à jour auto (electron-updater, cf. main.ts) : le renderer ne fait
  // jamais de requête réseau lui-même, il déclenche/observe seulement ce que
  // le main process fait déjà tout seul au lancement.
  checkForUpdates: (): Promise<void> => ipcRenderer.invoke('update:check'),
  installUpdate: (): void => ipcRenderer.send('update:install'),
  onUpdateStatus: (callback: (status: UpdateStatus) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, status: unknown) => callback(status as UpdateStatus)
    ipcRenderer.on('update:status', listener)
    return () => ipcRenderer.removeListener('update:status', listener)
  },

  // Module 06 — sauvegarde/restauration. Export JSON sans secret (jamais
  // oauth_tokens), restauration en écrasement contrôlé du profil actif. Le
  // sélecteur de fichier tourne dans le main process (cf. main.ts) : jamais
  // de chemin fourni par ce côté-ci.
  createBackup: (): Promise<{ success: boolean; path?: string; error?: string }> =>
    ipcRenderer.invoke('backup:create'),
  getBackupStatus: (): Promise<{
    lastBackupAt: string | null
    lastBackupOk: boolean | null
    lastBackupError: string | null
    destination: string
  }> => ipcRenderer.invoke('backup:status'),
  chooseBackupDestination: (): Promise<{ chosen: boolean; path?: string }> =>
    ipcRenderer.invoke('backup:chooseDestination'),
  openBackupFolder: (): Promise<void> => ipcRenderer.invoke('backup:openFolder'),
  restoreBackup: (
    mode: 'overwrite' | 'merge' | null,
    filePath?: string,
  ): Promise<{
    success: boolean
    error?: string
    code?: string
    canceled?: boolean
    filePath?: string
    merge?: MergeResult & { duplicateCandidateCount: number }
  }> => ipcRenderer.invoke('backup:restore', mode, filePath),

  listSources: (): Promise<SourceSummary[]> => ipcRenderer.invoke('sources:list'),
  chooseSourceFolder: (): Promise<{ chosen: boolean; path?: string }> => ipcRenderer.invoke('sources:chooseFolder'),
  testSftpSource: (
    config: { host: string; port: number; username: string; remotePath: string },
    password: string,
  ): Promise<{ ok: boolean; fingerprint?: string; error?: string }> =>
    ipcRenderer.invoke('sources:testSftp', config, password),
  createSource: (
    type: SourceType,
    label: string,
    config: SourceConfig,
    password: string | null,
    hostKeyFingerprint: string | null,
  ): Promise<{ ok: boolean; id?: number; error?: string }> =>
    ipcRenderer.invoke('sources:create', type, label, config, password, hostKeyFingerprint),
  deleteSource: (id: number): Promise<void> => ipcRenderer.invoke('sources:delete', id),
  scanSource: (id: number): Promise<{ ok: boolean; summary?: ScanSummary; error?: string }> =>
    ipcRenderer.invoke('sources:scan', id),
  onSourceScanProgress: (callback: (progress: ScanProgress) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, progress: unknown) => callback(progress as never)
    ipcRenderer.on('sources:scanProgress', listener)
    return () => ipcRenderer.removeListener('sources:scanProgress', listener)
  },

  isPluginEnabled: (pluginId: string): Promise<boolean> => ipcRenderer.invoke('plugins:isEnabled', pluginId),
  listPlugins: (): Promise<{ id: string; version: string; displayName: string | null; description: string | null; enabled: boolean }[]> =>
    ipcRenderer.invoke('plugins:list'),
  enablePlugin: (pluginId: string): Promise<boolean> => ipcRenderer.invoke('plugins:enable', pluginId),
  disablePlugin: (pluginId: string): Promise<boolean> => ipcRenderer.invoke('plugins:disable', pluginId),
}

contextBridge.exposeInMainWorld('despote', despoteApi)

export type DespoteAPI = typeof despoteApi
