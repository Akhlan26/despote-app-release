import { app, BrowserWindow, session, ipcMain, shell } from 'electron'
import path from 'node:path'
import fs from 'node:fs/promises'
import { getDb } from './db/connection'
import { login, logout, isConnected } from './auth/spotifyAuth'
import { importFromSpotify } from './import/spotifyImport'
import {
  enqueuePendingTracks,
  getQueueSummary,
  processQueue,
  requestStop,
  resetStaleDownloads,
  isDownloading,
  getMusicRoot,
  retryFailedTracks,
  getFailedTracks,
} from './download/downloadManager'
import {
  listPlaylists,
  downloadPlaylist,
  isPlaylistDownloading,
  requestPlaylistStop,
  getPlaylistFailures,
} from './download/playlistDownload'
import {
  getTracks,
  getLyrics,
  getTrackCover,
  getPlaylistTrackList,
  type TrackSortBy,
  type SortDir,
} from './library/tracks'
import {
  createPlaylist,
  renamePlaylist,
  deletePlaylist,
  addTrackToPlaylist,
  removeTrackFromPlaylist,
} from './library/playlists'

try {
  // Charge SPOTIFY_CLIENT_ID depuis .env (non versionné, cf. .env.example).
  // Absent en premier lancement tant que l'app Spotify Developer n'est pas
  // créée : pas bloquant, isConfigured() le signale à l'usage plutôt que de
  // planter au démarrage.
  process.loadEnvFile()
} catch {
  // .env absent : normal avant configuration Spotify.
}

// En dev, Vite sert le renderer sur ce serveur ; en prod on charge le build statique.
const VITE_DEV_SERVER_URL = process.env.VITE_DEV_SERVER_URL

let mainWindow: BrowserWindow | null = null

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 960,
    minHeight: 600,
    backgroundColor: '#121212',
    webPreferences: {
      // Isolation obligatoire : le renderer ne partage jamais son contexte JS
      // avec le preload/main. Sans ça, une injection côté renderer (ex. via
      // une réponse d'API tierce mal filtrée) pourrait atteindre l'API Node.
      contextIsolation: true,
      // nodeIntegration: false interdit tout accès direct à require()/fs/etc.
      // depuis le renderer, même en cas de faille XSS.
      nodeIntegration: false,
      // sandbox: true fait tourner le renderer dans le sandbox OS de Chromium
      // (comme un onglet Chrome classique) — défense en profondeur en plus
      // de contextIsolation.
      sandbox: true,
      // Aucune fonctionnalité expérimentale/web non nécessaire.
      webSecurity: true,
      preload: path.join(__dirname, 'preload.js'),
    },
    autoHideMenuBar: true,
    show: false,
  })

  mainWindow.once('ready-to-show', () => mainWindow?.show())

  if (VITE_DEV_SERVER_URL) { mainWindow.webContents.openDevTools() }
  
  if (VITE_DEV_SERVER_URL) {
    mainWindow.loadURL(VITE_DEV_SERVER_URL)
  } else {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'))
  }

  mainWindow.on('closed', () => {
    mainWindow = null
  })
}

// Canal IPC de test : prouve que le renderer (sandboxé, sans Node) peut
// obtenir une information uniquement via le pont contextBridge + ipcMain,
// jamais par accès direct. Sera remplacé par les vrais canaux (auth, library,
// download) dans les étapes suivantes.
ipcMain.handle('app:getVersion', () => app.getVersion())

// Canal IPC de test pour l'étape 1 : ouvre (ou crée) la base SQLCipher et
// renvoie la liste des tables + le nombre de titres, sans jamais exposer la
// clé de chiffrement ni l'instance de base au renderer.
ipcMain.handle('db:health', () => {
  const db = getDb()
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
    .all() as { name: string }[]
  const trackCount = (
    db.prepare('SELECT count(*) AS count FROM tracks').get() as { count: number }
  ).count
  return { encrypted: true, tables: tables.map((t) => t.name), trackCount }
})

// Canaux IPC de l'étape 2 : le renderer ne voit jamais de token, seulement un
// statut booléen et des erreurs textuelles. Le flow OAuth (PKCE, serveur de
// callback local, échange de code) tourne entièrement dans le main process.
ipcMain.handle('auth:status', () => ({ connected: isConnected() }))

ipcMain.handle('auth:login', async () => {
  await login()
  return { connected: isConnected() }
})

ipcMain.handle('auth:logout', () => {
  logout()
  return { connected: isConnected() }
})

// Canal IPC de l'étape 3 : import des playlists + titres likés depuis
// Spotify (métadonnées uniquement, pas de téléchargement audio — ça viendra
// à l'étape 4). Toute la logique réseau + écriture SQLite tourne dans le
// main process.
ipcMain.handle('library:importFromSpotify', () => importFromSpotify())

// Canal IPC de l'étape 5 : bibliothèque "Tous les titres" avec tri et
// recherche appliqués côté SQL (pas de filtrage/tri côté renderer sur
// potentiellement des milliers de titres).
ipcMain.handle(
  'library:getTracks',
  (_event, options: { search?: string; sortBy?: TrackSortBy; sortDir?: SortDir }) => getTracks(options),
)

// Étape 9 : navigation sidebar → contenu d'une playlist (ou titres likés,
// LIKED_SONGS_ID=0), distinct du téléchargement (playlistDownload.ts) qui ne
// s'occupe que de copier des fichiers vers un dossier.
ipcMain.handle('library:getPlaylistTrackList', (_event, playlistId: number) => getPlaylistTrackList(playlistId))

// Étape 6 : le lecteur ne lit ni le fichier .lrc ni les tags audio lui-même
// (pas d'accès fs côté renderer) — le main process lit et renvoie le texte
// brut / une data URL, jamais un chemin de fichier arbitraire à ouvrir.
ipcMain.handle('library:getLyrics', (_event, trackId: number) => getLyrics(trackId))
ipcMain.handle('library:getTrackCover', (_event, trackId: number) => getTrackCover(trackId))

// Étape 8 : playlists créées localement (mêmes tables que l'import Spotify,
// cf. playlists.ts). Chaque appel renvoie/lève une erreur explicite plutôt
// que d'échouer silencieusement (nom vide, etc.).
ipcMain.handle('library:createPlaylist', (_event, name: string) => ({ id: createPlaylist(name) }))
ipcMain.handle('library:renamePlaylist', (_event, playlistId: number, name: string) =>
  renamePlaylist(playlistId, name),
)
ipcMain.handle('library:deletePlaylist', (_event, playlistId: number) => deletePlaylist(playlistId))
ipcMain.handle('library:addTrackToPlaylist', (_event, playlistId: number, trackId: number) =>
  addTrackToPlaylist(playlistId, trackId),
)
ipcMain.handle('library:removeTrackFromPlaylist', (_event, playlistId: number, trackId: number) =>
  removeTrackFromPlaylist(playlistId, trackId),
)

// Canaux IPC de l'étape 4 : téléchargement audio (wrapper spotDL) + tags +
// paroles. Le téléchargement d'une bibliothèque complète peut prendre des
// heures — 'download:start' ne bloque donc pas en attendant la fin, il lance
// le traitement et pousse la progression via un événement, plutôt qu'une
// seule grosse promesse IPC qui bloquerait le renderer.
ipcMain.handle('download:enqueueAll', () => ({ enqueued: enqueuePendingTracks() }))

ipcMain.handle('download:status', () => ({ ...getQueueSummary(), isDownloading: isDownloading() }))

ipcMain.handle('download:stop', () => {
  requestStop()
})

ipcMain.handle('download:start', () => {
  if (isDownloading()) return { started: false }

  processQueue((progress) => {
    mainWindow?.webContents.send('download:progress', progress)
  }).then((reason) => {
    mainWindow?.webContents.send('download:finished', { reason })
  })

  return { started: true }
})

// Réessaie les titres définitivement échoués : ils repartent en pending avec
// des tentatives fraîches (cf. retryFailedTracks). Le petit panneau d'échecs
// (getFailedTracks) donne juste titre/artiste/raison, sans détail technique.
ipcMain.handle('download:retryFailed', () => ({ retried: retryFailedTracks() }))

ipcMain.handle('download:listFailed', () => getFailedTracks())

// Canaux playlist : téléchargement indépendant de la queue principale, dans
// Musique/Despote Hi-Fi/Playlists/<nom>/. Un titre déjà en bibliothèque est
// simplement copié, jamais retéléchargé (cf. playlistDownload.ts).
ipcMain.handle('library:listPlaylists', () => listPlaylists())

ipcMain.handle('download:playlist', (_event, playlistId: number) => {
  if (isPlaylistDownloading(playlistId)) return { started: false }

  downloadPlaylist(playlistId, (progress) => {
    mainWindow?.webContents.send('playlist:progress', { playlistId, ...progress })
  }).then((result) => {
    mainWindow?.webContents.send('playlist:finished', { playlistId, ...result })
  })

  return { started: true }
})

ipcMain.handle('download:pausePlaylist', (_event, playlistId: number) => {
  requestPlaylistStop(playlistId)
})

ipcMain.handle('download:listPlaylistFailed', (_event, playlistId: number) => getPlaylistFailures(playlistId))

// Ouvre le dossier de la bibliothèque dans l'explorateur Windows. shell.openPath
// est l'API Electron dédiée à ça (pas de spawn manuel d'explorer.exe) ; le
// dossier est créé au besoin s'il n'existe pas encore (avant tout téléchargement).
ipcMain.handle('download:openMusicFolder', async () => {
  const musicRoot = getMusicRoot()
  await fs.mkdir(musicRoot, { recursive: true })
  const error = await shell.openPath(musicRoot)
  if (error) throw new Error(error)
})

app.whenReady().then(async () => {
  // Toute ligne encore "downloading" vient d'un crash/coupure survenu pendant
  // un téléchargement précédent — on la remet en pending avant que l'UI ne
  // permette de relancer la queue (test CLAUDE.md #7).
  await resetStaleDownloads()

  // Content-Security-Policy stricte appliquée à toutes les réponses.
  // 'self' uniquement : aucun script/style/media externe ne doit charger
  // depuis le renderer. Les appels réseau (Spotify, spotDL...) passent tous
  // par le main process, jamais par une requête initiée dans la page.
  //
  // En dev, Vite/React Fast Refresh injecte un script "preamble" inline dans
  // index.html et communique via un websocket HMR — ça exige 'unsafe-inline'
  // et un connect-src local. Ce relâchement ne concerne que le serveur Vite
  // de développement : le build packagé (branche prod ci-dessous, celle
  // livrée à l'utilisateur final) reste sur la CSP strict sans 'unsafe-inline'.
  const csp = VITE_DEV_SERVER_URL
    ? "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: file:; media-src 'self' file:; connect-src 'self' ws://localhost:* http://localhost:*;"
    : "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: file:; media-src 'self' file:; connect-src 'self';"

  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [csp],
      },
    })
  })

  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

// Défense en profondeur : bloque toute tentative d'ouvrir une nouvelle
// fenêtre ou de naviguer hors de l'app depuis le renderer.
app.on('web-contents-created', (_event, contents) => {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-navigate', (navigationEvent, url) => {
    if (!VITE_DEV_SERVER_URL || !url.startsWith(VITE_DEV_SERVER_URL)) {
      navigationEvent.preventDefault()
    }
  })
})
