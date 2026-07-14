import { app, BrowserWindow, session, ipcMain } from 'electron'
import path from 'node:path'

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

app.whenReady().then(() => {
  // Content-Security-Policy stricte appliquée à toutes les réponses.
  // 'self' uniquement : aucun script/style/media externe ne doit charger
  // depuis le renderer. Les appels réseau (Spotify, spotDL...) passent tous
  // par le main process, jamais par une requête initiée dans la page.
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [
          "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: file:; media-src 'self' file:; connect-src 'self';",
        ],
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
