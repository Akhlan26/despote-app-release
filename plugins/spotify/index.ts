import { ipcMain, shell } from 'electron'
import type { PluginModule, PluginMigration } from '../../electron/plugins/types'
import type Database from 'better-sqlite3-multiple-ciphers'
import { getDb } from '../../electron/db/connection'
import { login, logout, isConnected, resetAuthCache } from './auth/spotifyAuth'
import {
  REDIRECT_URI,
  getSpotifyClientId,
  getStoredSpotifyClientId,
  setStoredSpotifyClientId,
  validateClientIdFormat,
} from './auth/config'
import { importFromSpotify, syncIncremental, reconcileLikedTracks } from './import'
import {
  enqueuePendingTracks,
  getQueueSummary,
  processQueue,
  requestStop,
  isDownloading,
  retryFailedTracks,
  retryFailedTrack,
  ignoreFailedTrack,
  getFailedTracks,
  getSpotifyIdsForTracks,
  enqueueAndPrioritize,
  downloadSingleTrack,
  resetStaleDownloads,
  resetQueueState,
} from './download/downloadManager'
import {
  listPlaylists,
  downloadPlaylist,
  isPlaylistDownloading,
  requestPlaylistStop,
  getPlaylistFailures,
  isAnyPlaylistDownloading,
  requestAllPlaylistStops,
  resetPlaylistDownloadState,
} from './download/playlistDownload'
import {
  getArtistDiscography,
  getAlbumTracks,
  enqueueGhostTrackDownload,
  resolveAlbumSpotifyId,
  getLocalSpotifyTrackIds,
  syncAllArtistDiscographies,
  isDiscographySyncing,
  ArtistNotLinkedError,
  getSpotifyCoverFile,
} from './library/discography'
import { killActiveSpotdlProcesses } from './download/spotdlRunner'
import { registerRemoteCoverProvider, registerDiscographyProvider } from '../../electron/plugins/loader'
import type { SpotifyArtistAlbum } from './api'

// Vocabulaire MusicBrainz (module 12) côté noyau : Spotify ne distingue
// jamais live/compilation/remix/etc. autrement que par son groupe
// "compilation" — secondaryTypes reste donc toujours vide, sauf pour ce seul
// cas où on le rapproche du plus proche équivalent MusicBrainz (Compilation)
// plutôt que de laisser un vrai album de compilation Spotify atterrir dans
// la section "Albums studio" de la page Artiste (ArtistView.tsx, module 12 §3).
function toPrimaryAndSecondaryTypes(albumType: SpotifyArtistAlbum['album_type']): {
  primaryType: string
  secondaryTypes: string[]
} {
  if (albumType === 'single') return { primaryType: 'Single', secondaryTypes: [] }
  if (albumType === 'compilation') return { primaryType: 'Album', secondaryTypes: ['Compilation'] }
  return { primaryType: 'Album', secondaryTypes: [] }
}

const SPOTIFY_ID_PATTERN = /^[A-Za-z0-9]{22}$/
const assertSpotifyId = (v: unknown, label: string): string => {
  if (typeof v !== 'string' || !SPOTIFY_ID_PATTERN.test(v)) throw new Error(`${label} invalide : ${String(v)}`)
  return v
}
const assertId = (v: unknown, label: string): number => {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) throw new Error(`${label} invalide : ${String(v)}`)
  return v
}

const migrations: PluginMigration[] = [
  {
    version: 1,
    up(db: Database.Database) {
      if (!hasColumn(db, 'tracks', 'spotify_id') && !hasColumn(db, 'tracks', 'external_id')) {
        db.exec('ALTER TABLE tracks ADD COLUMN spotify_id TEXT UNIQUE')
      }
      if (!hasColumn(db, 'tracks', 'spotify_metadata_json') && !hasColumn(db, 'tracks', 'external_metadata_json')) {
        db.exec('ALTER TABLE tracks ADD COLUMN spotify_metadata_json TEXT')
      }
      if (!hasColumn(db, 'tracks', 'removed_from_source')) {
        db.exec('ALTER TABLE tracks ADD COLUMN removed_from_source INTEGER NOT NULL DEFAULT 0')
      }
      if (!hasColumn(db, 'artists', 'spotify_artist_id') && !hasColumn(db, 'artists', 'external_artist_id')) {
        db.exec('ALTER TABLE artists ADD COLUMN spotify_artist_id TEXT')
        db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_artists_spotify_id ON artists(spotify_artist_id) WHERE spotify_artist_id IS NOT NULL')
      }
      if (!hasColumn(db, 'playlists', 'snapshot_id')) {
        db.exec('ALTER TABLE playlists ADD COLUMN snapshot_id TEXT')
      }
      if (!hasColumn(db, 'playlists', 'last_synced_at')) {
        db.exec('ALTER TABLE playlists ADD COLUMN last_synced_at TEXT')
      }

      db.exec(`
        CREATE TABLE IF NOT EXISTS plugin_spotify_oauth_tokens (
          provider TEXT PRIMARY KEY,
          refresh_token TEXT NOT NULL,
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )
      `)
      db.exec(`
        CREATE TABLE IF NOT EXISTS plugin_spotify_download_queue (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          spotify_track_id TEXT NOT NULL UNIQUE,
          status TEXT NOT NULL DEFAULT 'pending',
          attempts INTEGER NOT NULL DEFAULT 0,
          last_error TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )
      `)
      db.exec(`
        CREATE TABLE IF NOT EXISTS plugin_spotify_ignored_downloads (
          spotify_id TEXT PRIMARY KEY,
          ignored_at TEXT NOT NULL DEFAULT (datetime('now'))
        )
      `)
    },
  },
  {
    // Annule les renommages external_* → spotify_* introduits par
    // l'ancienne migration noyau v8 (retirée de electron/db/migrations.ts
    // le 29/07/2026). Idempotent : vérifie l'existence de la colonne/table
    // source avant chaque renommage.
    version: 2,
    up(db: Database.Database) {
      const tableExists = (name: string): boolean =>
        db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(name) !== undefined

      // Colonnes de tracks : external_* → spotify_*
      if (hasColumn(db, 'tracks', 'external_id')) {
        if (hasColumn(db, 'tracks', 'spotify_id')) {
          db.exec('UPDATE tracks SET spotify_id = COALESCE(spotify_id, external_id) WHERE external_id IS NOT NULL')
        } else {
          db.exec('ALTER TABLE tracks RENAME COLUMN external_id TO spotify_id')
        }
      }
      if (hasColumn(db, 'tracks', 'external_metadata_json')) {
        if (hasColumn(db, 'tracks', 'spotify_metadata_json')) {
          db.exec('UPDATE tracks SET spotify_metadata_json = COALESCE(spotify_metadata_json, external_metadata_json) WHERE external_metadata_json IS NOT NULL')
        } else {
          db.exec('ALTER TABLE tracks RENAME COLUMN external_metadata_json TO spotify_metadata_json')
        }
      }

      // Colonnes d'artists : external_artist_id → spotify_artist_id
      if (hasColumn(db, 'artists', 'external_artist_id')) {
        if (hasColumn(db, 'artists', 'spotify_artist_id')) {
          db.exec('UPDATE artists SET spotify_artist_id = COALESCE(spotify_artist_id, external_artist_id) WHERE external_artist_id IS NOT NULL')
        } else {
          db.exec('ALTER TABLE artists RENAME COLUMN external_artist_id TO spotify_artist_id')
          db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_artists_spotify_id ON artists(spotify_artist_id) WHERE spotify_artist_id IS NOT NULL')
        }
      }

      // Tables plugin_external_* → plugin_spotify_*
      if (tableExists('plugin_external_oauth_tokens')) {
        if (tableExists('plugin_spotify_oauth_tokens')) {
          db.exec('INSERT OR IGNORE INTO plugin_spotify_oauth_tokens (provider, refresh_token, updated_at) SELECT provider, refresh_token, updated_at FROM plugin_external_oauth_tokens')
          db.exec('DROP TABLE plugin_external_oauth_tokens')
        } else {
          db.exec('ALTER TABLE plugin_external_oauth_tokens RENAME TO plugin_spotify_oauth_tokens')
        }
      }
      if (tableExists('plugin_external_download_queue')) {
        if (hasColumn(db, 'plugin_external_download_queue', 'external_track_id')) {
          db.exec('ALTER TABLE plugin_external_download_queue RENAME COLUMN external_track_id TO spotify_track_id')
        }
        if (tableExists('plugin_spotify_download_queue')) {
          db.exec('INSERT OR IGNORE INTO plugin_spotify_download_queue SELECT * FROM plugin_external_download_queue')
          db.exec('DROP TABLE plugin_external_download_queue')
        } else {
          db.exec('ALTER TABLE plugin_external_download_queue RENAME TO plugin_spotify_download_queue')
        }
      }
      if (tableExists('plugin_external_ignored_downloads')) {
        if (hasColumn(db, 'plugin_external_ignored_downloads', 'external_id')) {
          db.exec('ALTER TABLE plugin_external_ignored_downloads RENAME COLUMN external_id TO spotify_id')
        }
        if (tableExists('plugin_spotify_ignored_downloads')) {
          db.exec('INSERT OR IGNORE INTO plugin_spotify_ignored_downloads SELECT * FROM plugin_external_ignored_downloads')
          db.exec('DROP TABLE plugin_external_ignored_downloads')
        } else {
          db.exec('ALTER TABLE plugin_external_ignored_downloads RENAME TO plugin_spotify_ignored_downloads')
        }
      }

      // app_state : external_client_id → spotify_client_id.
      // Si spotify_client_id existe déjà (coexistence temporaire laissée par
      // une migration noyau antérieure), on le garde (le plus récent a priori)
      // et on supprime l'ancienne clé au lieu de la renommer — un UPDATE
      // échouerait sur la contrainte UNIQUE de app_state.key.
      const exists = db.prepare("SELECT 1 FROM app_state WHERE key = 'spotify_client_id'").get()
      if (exists) {
        db.exec("DELETE FROM app_state WHERE key = 'external_client_id'")
      } else {
        db.exec("UPDATE app_state SET key = 'spotify_client_id' WHERE key = 'external_client_id'")
      }
    },
  },
]

function hasColumn(database: Database.Database, table: string, column: string): boolean {
  const columns = database.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]
  return columns.some((c) => c.name === column)
}

export function activate(): void {
  const log = (msg: string) => console.log(`[plugin:spotify] ${msg}`)

  // Désenregistre tout handler IPC existant pour chaque canal du plugin —
  // les stubs posés par main.ts avant l'activation du profil (cf. le bloc
  // « Stubs IPC » dans main.ts) sont ainsi remplacés sans erreur
  // "Attempted to register a second handler", et une réactivation à chaud
  // (disablePlugin puis enablePlugin) est idempotente.
  ;[
    'auth:status',
    'auth:login',
    'auth:logout',
    'settings:getSpotifyClientId',
    'settings:setSpotifyClientId',
    'auth:validateClientId',
    'auth:getRedirectUri',
    'auth:openSpotifyDashboard',
    'library:importFromSpotify',
    'library:syncIncremental',
    'library:reconcileLikedTracks',
    'artist:syncAllDiscographies',
    'download:enqueueGhostTrack',
    'album:resolveSpotifyId',
    'library:getLocalSpotifyTrackIds',
    'download:enqueueAll',
    'download:status',
    'download:stop',
    'download:start',
    'download:retryFailed',
    'download:listFailed',
    'download:retryFailedTrack',
    'download:ignoreFailedTrack',
    'download:enqueueAndPrioritize',
    'download:track',
    'library:listPlaylists',
    'download:playlist',
    'download:pausePlaylist',
    'download:listPlaylistFailed',
  ].forEach((ch) => ipcMain.removeHandler(ch))

  // Les migrations de plugin dépendent de plugin_schema_versions pour
  // déterminer si elles ont déjà été exécutées — or la migration noyau v8
  // renomme ces tables (plugin_spotify_* → plugin_external_*) ce qui peut
  // laisser l'entrée de version orpheline sans les tables. On garantit ici
  // que les tables existent AVANT l'enregistrement des handlers, quel que
  // soit l'état de plugin_schema_versions.
  try {
    const db = getDb()
    db.exec('CREATE TABLE IF NOT EXISTS plugin_spotify_oauth_tokens (provider TEXT PRIMARY KEY, refresh_token TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT (datetime(\'now\')))')
    db.exec('CREATE TABLE IF NOT EXISTS plugin_spotify_download_queue (id INTEGER PRIMARY KEY AUTOINCREMENT, spotify_track_id TEXT NOT NULL UNIQUE, status TEXT NOT NULL DEFAULT \'pending\', attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT, created_at TEXT NOT NULL DEFAULT (datetime(\'now\')))')
    db.exec('CREATE TABLE IF NOT EXISTS plugin_spotify_ignored_downloads (spotify_id TEXT PRIMARY KEY, ignored_at TEXT NOT NULL DEFAULT (datetime(\'now\')))')
  } catch (err) {
    log(`Création des tables du plugin ignorée — ${err instanceof Error ? err.message : String(err)}`)
  }

  ipcMain.handle('auth:status', () => ({ connected: isConnected() }))

  ipcMain.handle('auth:login', async () => {
    try {
      await login()
      return { connected: isConnected() }
    } finally {
      const { BrowserWindow } = require('electron')
      const wins = BrowserWindow.getAllWindows()
      if (wins.length > 0) {
        const win = wins[0]
        if (win.isMinimized()) win.restore()
        win.focus()
      }
    }
  })

  ipcMain.handle('auth:logout', () => {
    logout()
    return { connected: isConnected() }
  })

  ipcMain.handle('settings:getSpotifyClientId', () => ({
    clientId: getSpotifyClientId() || null,
    stored: !!getStoredSpotifyClientId(),
  }))

  ipcMain.handle('settings:setSpotifyClientId', (_event, clientId: string) => {
    const result = validateClientIdFormat(String(clientId))
    if (!result.valid) throw new Error(result.message)
    setStoredSpotifyClientId(String(clientId))
  })

  ipcMain.handle('auth:validateClientId', (_event, clientId: string) => validateClientIdFormat(String(clientId)))
  ipcMain.handle('auth:getRedirectUri', () => REDIRECT_URI)

  ipcMain.handle('auth:openSpotifyDashboard', async () => {
    await shell.openExternal('https://developer.spotify.com/dashboard')
  })

  ipcMain.handle('library:importFromSpotify', () => importFromSpotify())
  ipcMain.handle('library:syncIncremental', () => syncIncremental())
  ipcMain.handle('library:reconcileLikedTracks', () => reconcileLikedTracks())

  ipcMain.handle('artist:syncAllDiscographies', () => {
    if (isDiscographySyncing()) {
      return Promise.resolve({ reason: 'already-running' as const, total: 0, synced: 0, skipped: 0 })
    }
    return syncAllArtistDiscographies()
  })

  ipcMain.handle('download:enqueueGhostTrack', (_event, spotifyTrackId: unknown) =>
    enqueueGhostTrackDownload(assertSpotifyId(spotifyTrackId, 'spotifyTrackId')),
  )

  ipcMain.handle('album:resolveSpotifyId', (_event, albumId: unknown) => resolveAlbumSpotifyId(assertId(albumId, 'albumId')))

  ipcMain.handle('library:getLocalSpotifyTrackIds', () => getLocalSpotifyTrackIds())

  ipcMain.handle('download:enqueueAll', () => ({ enqueued: enqueuePendingTracks() }))
  ipcMain.handle('download:status', () => ({ ...getQueueSummary(), isDownloading: isDownloading() }))
  ipcMain.handle('download:stop', () => { requestStop() })

  function startQueueProcessing(mainWindow: Electron.BrowserWindow | null): void {
    processQueue((progress) => {
      mainWindow?.webContents.send('download:progress', progress)
    }).then(
      (result) => { mainWindow?.webContents.send('download:finished', result) },
      (err) => {
        mainWindow?.webContents.send('download:finished', {
          reason: 'error',
          message: err instanceof Error ? err.message : String(err),
        })
      },
    )
  }

  ipcMain.handle('download:start', () => {
    if (isDownloading()) return { started: false }
    const { BrowserWindow } = require('electron')
    const wins = BrowserWindow.getAllWindows()
    startQueueProcessing(wins.length > 0 ? wins[0] : null)
    return { started: true }
  })

  ipcMain.handle('download:retryFailed', () => ({ retried: retryFailedTracks() }))
  ipcMain.handle('download:listFailed', () => getFailedTracks())

  ipcMain.handle('download:retryFailedTrack', (_event, spotifyId: string) => {
    if (typeof spotifyId !== 'string' || !spotifyId) return
    retryFailedTrack(spotifyId)
  })

  ipcMain.handle('download:ignoreFailedTrack', (_event, spotifyId: string) => {
    if (typeof spotifyId !== 'string' || !spotifyId) return
    ignoreFailedTrack(spotifyId)
  })

  ipcMain.handle('download:enqueueAndPrioritize', (_event, trackIds: number[]) => {
    const validIds = trackIds.filter((id) => Number.isInteger(id) && id > 0)
    if (validIds.length === 0 && trackIds.length > 0) {
      const { logError } = require('../../electron/lib/errorLog')
      logError('handled', new Error(`download:enqueueAndPrioritize: trackIds invalides rejetés : ${JSON.stringify(trackIds)}`))
    }
    const spotifyIds = getSpotifyIdsForTracks(validIds)
    const enqueued = enqueueAndPrioritize(spotifyIds)
    if (enqueued > 0 && !isDownloading()) {
      const { BrowserWindow } = require('electron')
      const wins = BrowserWindow.getAllWindows()
      startQueueProcessing(wins.length > 0 ? wins[0] : null)
    }
    return { enqueued }
  })

  ipcMain.handle('download:track', (_event, trackId: number) =>
    downloadSingleTrack(trackId, (progress) => {
      const { BrowserWindow } = require('electron')
      const wins = BrowserWindow.getAllWindows()
      wins[0]?.webContents.send('download:progress', progress)
    }),
  )

  ipcMain.handle('library:listPlaylists', () => listPlaylists())

  ipcMain.handle('download:playlist', (_event, playlistId: number) => {
    if (isPlaylistDownloading(playlistId)) return { started: false }
    const { BrowserWindow } = require('electron')
    const wins = BrowserWindow.getAllWindows()
    const mainWindow = wins.length > 0 ? wins[0] : null

    downloadPlaylist(playlistId, (progress) => {
      mainWindow?.webContents.send('playlist:progress', { playlistId, ...progress })
    }).then(
      (result) => { mainWindow?.webContents.send('playlist:finished', { playlistId, ...result }) },
      (err) => {
        mainWindow?.webContents.send('playlist:finished', {
          playlistId,
          copied: 0,
          failed: 0,
          newlyDownloaded: 0,
          stopReason: 'error',
          message: err instanceof Error ? err.message : String(err),
        })
      },
    )
    return { started: true }
  })

  ipcMain.handle('download:pausePlaylist', (_event, playlistId: number) => {
    requestPlaylistStop(playlistId)
  })

  ipcMain.handle('download:listPlaylistFailed', (_event, playlistId: number) => getPlaylistFailures(playlistId))

  registerRemoteCoverProvider(getSpotifyCoverFile)

  // Discographie (Phase 3, module 11/12) : artist:getDiscography,
  // album:getTracks et library:getTracksByExternalIds sont désormais des
  // canaux IPC NOYAU (main.ts) — le plugin ne les enregistre plus lui-même,
  // il s'enregistre comme fournisseur (retombe sur MusicBrainz côté noyau
  // pour un artiste sans lien Spotify, cf. electron/plugins/loader.ts).
  registerDiscographyProvider({
    async getArtistDiscography(artistId, forceRefresh) {
      try {
        const result = await getArtistDiscography(artistId, forceRefresh)
        return {
          ok: true,
          ...result,
          albums: result.albums.map((a) => ({ ...a, ...toPrimaryAndSecondaryTypes(a.album_type) })),
        }
      } catch (err) {
        if (err instanceof ArtistNotLinkedError) return { ok: false, reason: 'not-linked' }
        throw err
      }
    },
    getAlbumTracks: (albumExternalId, forceRefresh) =>
      getAlbumTracks(assertSpotifyId(albumExternalId, 'albumExternalId'), forceRefresh),
  })

  log('Plugin Spotify activé — handlers IPC enregistrés.')
}

export function deactivate(): void {
  const channels = [
    'auth:status', 'auth:login', 'auth:logout',
    'settings:getSpotifyClientId', 'settings:setSpotifyClientId',
    'auth:validateClientId', 'auth:getRedirectUri', 'auth:openSpotifyDashboard',
    'library:importFromSpotify', 'library:syncIncremental', 'library:reconcileLikedTracks',
    'library:getLocalSpotifyTrackIds',
    'artist:syncAllDiscographies', 'album:resolveSpotifyId',
    'download:enqueueGhostTrack', 'download:enqueueAll', 'download:status',
    'download:start', 'download:stop', 'download:retryFailed', 'download:listFailed',
    'download:retryFailedTrack', 'download:ignoreFailedTrack',
    'download:enqueueAndPrioritize', 'download:track',
    'download:playlist', 'download:pausePlaylist', 'download:listPlaylistFailed',
  ]
  for (const ch of channels) {
    ipcMain.removeHandler(ch)
  }
}

export async function onProfileActivate(): Promise<void> {
  resetAuthCache()
  resetQueueState()
  resetPlaylistDownloadState()
  await resetStaleDownloads()
}

export async function onProfileDeactivate(): Promise<void> {
  requestStop()
  requestAllPlaylistStops()
  killActiveSpotdlProcesses()

  const deadline = Date.now() + 15_000
  while ((isDownloading() || isAnyPlaylistDownloading()) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50))
  }

  resetAuthCache()
  resetQueueState()
  resetPlaylistDownloadState()
}

export function onAppQuit(): void {
  killActiveSpotdlProcesses()
}

const spotifyPlugin: PluginModule = {
  migrations,
  activate,
  deactivate,
  onProfileActivate,
  onProfileDeactivate,
  onAppQuit,
}

export default spotifyPlugin
