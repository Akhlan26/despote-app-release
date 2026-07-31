import { app, BrowserWindow, session, ipcMain, shell, protocol, dialog } from 'electron'
import path from 'node:path'
import fsSync from 'node:fs'
import { Readable } from 'node:stream'
import fs from 'node:fs/promises'
import { autoUpdater } from 'electron-updater'
import { getDb, closeDb, DatabaseKeyOrCorruptionError } from './db/connection'
import { MigrationFailedError } from './db/migrations'
import { runBackup, getBackupStatus, setBackupDir, getBackupDir, maybeAutoBackup } from './backup/export'
import { runRestore, type RestoreMode } from './backup/restore'
import {
  listSources,
  createSource,
  deleteSource,
  setHostKeyFingerprint,
  type SourceType,
  type SourceConfig,
} from './sources/sourceStore'
import { testSftpConnection, HostKeyMismatchError } from './sources/sftpConnector'
import { scanSource } from './sources/scanImport'
import {
  getTracks,
  getLyrics,
  getTrackCover,
  getTrackCoverFile,
  getPlaylistTrackList,
  deleteTrack,
  mergeTracks,
  getTracksByExternalIds,
  type TrackSortBy,
  type SortDir,
} from './library/tracks'
import { findDuplicates, dismissPair } from './library/dedup'
import {
  listArtists,
  setArtistCustomImage,
  removeArtistCustomImage,
  refreshArtistImage,
  getArtistImageCredit,
  getArtistImageFileFast,
  setUserArtistOverride,
  setUserAlbumOverride,
  syncAllArtistImages,
  isArtistImageSyncing,
  requestArtistImageSyncStop,
} from './library/artistAlbum'
import { fetchCoverArtArchive } from './library/coreMetadata'
import {
  getArtistDiscographyCore,
  getAlbumTracksCore,
  getLocalTracksForRecordingIds,
  getAlbumCoverCore,
  getAlbumSummaryCore,
} from './library/coreDiscography'
import { verifyArtistDiscography, ProprietarySourcesDisabledError, type DiscographyAlbumToVerify } from './library/discographyVerification'

// Pochettes d'album noyau (Cover Art Archive) servies via la route
// remote-cover existante : domaine ET forme d'URL épinglés (mbid = UUID),
// jamais un proxy générique — cf. le commentaire de la route dans createWindow.
const COVER_ART_ARCHIVE_URL_PATTERN =
  /^https:\/\/coverartarchive\.org\/release-group\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/front-500$/i
import { seedTrack, seedPlaylistWithTracks, seedExternalToken, seedManyTracks } from '../tests/testSeed'
import {
  createPlaylist,
  renamePlaylist,
  deletePlaylist,
  addTrackToPlaylist,
  removeTrackFromPlaylist,
  getPlaylistCoverTrackIds,
  setPlaylistCoverFromFile,
  removePlaylistCover,
  getPlaylistCoverFile,
  listPlaylists,
} from './library/playlists'
import { getAppState, setAppState, type AppStateKey } from './library/appState'
import {
  ensureLegacyProfileMigrated,
  listProfiles,
  createProfile,
  renameProfile,
  setProfilePin,
  verifyProfilePin,
  profileHasPin,
  setLastActiveProfile,
  getLastActiveProfileId,
  deleteProfile,
  getProfile,
  setProfilePictureFromFile,
  removeProfilePicture,
  getProfilePictureFile,
} from './profiles/profileStore'
import { setActiveProfile, setSwitchingProfile, getActiveProfile, hasActiveProfile } from './profiles/activeProfile'
import { resolveWithinRoot, isWithinRoot } from './lib/pathGuard'
import { moveFile } from './lib/atomicMove'
import { logError, getErrorLogPath } from './lib/errorLog'
import { EncryptionKeyUnavailableError } from './db/encryptionKey'
import { getMusicRoot } from './download/musicRoot'
import { initializePlugins, setCoreVersion, notifyPluginsProfileActivate, notifyPluginsProfileDeactivate, notifyPluginsAppQuit, getRemoteCoverFile, getDiscographyProvider, isPluginEnabled, getLoadedPlugins, enablePlugin, disablePlugin } from './plugins/loader'

// webSecurity reste activé (cf. createWindow) : Chromium bloque donc le
// chargement de file:// depuis une page dont l'origine n'est pas file:// —
// c'est le cas en dev (renderer servi par Vite sur http://localhost) et ça
// cassait silencieusement la lecture audio (chargement refusé sans erreur
// visible côté UI). Plutôt que de désactiver webSecurity (ce qui ouvrirait
// bien plus que la lecture de musique), on enregistre un protocole dédié,
// restreint au dossier de la bibliothèque : même en cas de faille XSS côté
// renderer, seul ce dossier est atteignable, jamais le reste du disque
// (contrairement à file:// qui autoriserait n'importe quel chemin absolu).
// Doit être appelé avant l'événement 'ready' de l'app.
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'despote-media',
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: false },
  },
])

// Sans ce handler, une exception non rattrapée dans le main process (ex.
// hors d'un ipcMain.handle) crashe tout le process Electron en silence, sans
// aucune trace exploitable. console.error reste le filet immédiat (visible
// en dev) ; logError (electron/lib/errorLog.ts) ajoute maintenant une trace
// persistante sur disque (userData/logs/error-log.json) — un fichier local
// simple, pas de service externe (pas de Sentry), lisible depuis Réglages →
// "Voir les logs d'erreurs". Écriture synchrone et déjà protégée par son
// propre try/catch : ne peut pas transformer un crash en un second crash.
process.on('uncaughtException', (err) => {
  console.error('Exception non capturée dans le main process :', err)
  logError('uncaughtException', err)
})
process.on('unhandledRejection', (reason) => {
  console.error('Rejet de promesse non géré dans le main process :', reason)
  logError('unhandledRejection', reason)
})

const AUDIO_MIME_TYPES: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.flac': 'audio/flac',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
}

function mimeTypeFor(filePath: string): string {
  return AUDIO_MIME_TYPES[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream'
}

try {
  // Charge EXTERNAL_CLIENT_ID depuis .env (non versionné, cf. .env.example).
  // Absent en premier lancement tant que l'app du tableau de bord développeur n'est pas
  // créée : pas bloquant, isConfigured() le signale à l'usage plutôt que de
  // planter au démarrage.
  process.loadEnvFile()
} catch {
  // .env absent : normal avant configuration externe.
}

// En test E2E (electron.launch), app.getVersion() retourne la version
// d'Electron (ex. 43.2.0) plutôt que celle de l'app (0.4.1), ce qui casse le
// check coreVersionRange des plugins ("v0.4.1" vs "^0.4.0"). Lecture explicite
// du package.json applicatif plutôt que de faire confiance à app.getVersion().
let APP_VERSION = '0.0.0'
try {
  APP_VERSION = JSON.parse(fsSync.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf-8')).version
} catch {
  APP_VERSION = app.getVersion()
}

// En dev, Vite sert le renderer sur ce serveur ; en prod on charge le build statique.
const VITE_DEV_SERVER_URL = process.env.VITE_DEV_SERVER_URL

let mainWindow: BrowserWindow | null = null
// 'close' est intercepté une fois pour laisser le renderer persister l'état
// de lecture (reprise au prochain lancement) avant la vraie fermeture — sans
// ça, ipcRenderer.invoke('app:setState', ...) déclenché depuis un handler
// 'beforeunload' n'a pas le temps d'aboutir : le renderer est détruit avant
// que l'appel IPC asynchrone ne revienne, et rien n'est jamais écrit en base
// (vérifié en pratique : la sauvegarde périodique suffisait rarement à
// capturer l'état juste avant une fermeture).
let readyToClose = false
// Filet de sécurité sur ce handshake : si le renderer ne répond jamais (plus
// de listener 'app:beforeQuit' actif — ex. son profil actif vient d'être
// supprimé pendant qu'il tournait encore, cf. profiles:delete, ce qui
// démonte <App> sans jamais envoyer app:confirmQuit — ou crash du renderer),
// la fenêtre ne doit jamais rester bloquée indéfiniment. Découvert en E2E
// (tests/app.spec.ts) : sans ce filet, seul un taskkill externe débloquait
// la fermeture.
let closeHandshakeTimeout: ReturnType<typeof setTimeout> | null = null
const CLOSE_HANDSHAKE_TIMEOUT_MS = 3000

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 960,
    minHeight: 600,
    backgroundColor: '#121212',
    // En packagé, Windows affiche déjà l'icône embarquée dans l'exe (cf.
    // build.win.icon dans package.json) sans rien à préciser ici — utile
    // seulement en dev, où l'app tourne via l'electron.exe générique
    // (icône Electron par défaut) plutôt que l'exe packagé.
    icon: path.join(__dirname, '../build/icon.png'),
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

  mainWindow.on('close', (event) => {
    if (readyToClose) return
    event.preventDefault()
    mainWindow?.webContents.send('app:beforeQuit')

    if (closeHandshakeTimeout) clearTimeout(closeHandshakeTimeout)
    closeHandshakeTimeout = setTimeout(() => {
      readyToClose = true
      mainWindow?.close()
    }, CLOSE_HANDSHAKE_TIMEOUT_MS)
  })

  mainWindow.on('closed', () => {
    mainWindow = null
  })
}

// Canal IPC de test : prouve que le renderer (sandboxé, sans Node) peut
// obtenir une information uniquement via le pont contextBridge + ipcMain,
// jamais par accès direct. Sera remplacé par les vrais canaux (auth, library,
// download) dans les étapes suivantes.
ipcMain.handle('app:getVersion', () => app.getVersion())

// Canaux "profils" (usage partagé sur une même session Windows, plusieurs
// personnes) : tous utilisables AVANT qu'un profil ne soit actif — ils ne
// touchent que le manifeste profiles.json (profileStore.ts), jamais
// getDb()/getMusicRoot() qui exigent un profil actif. C'est justement ce qui
// permet d'afficher le sélecteur de profil avant d'ouvrir la moindre base.
ipcMain.handle('profiles:list', () => listProfiles())

ipcMain.handle('profiles:getLastActive', () => getLastActiveProfileId())

// Config de pré-activation générique — accessible AVANT activation d'un
// profil (l'OnboardingWizard l'appelle à l'écran d'accueil). Lit/écrit
// app_state avec la clé 'plugin_config:<pluginId>:<key>'. Sans profil actif,
// get renvoie null (aucune DB à interroger).
// Remplace l'ancien settings:getExternalClientId/setExternalClientId qui
// lisait/écrivait 'plugin_client_id' en dur (module 16, étape 3).
ipcMain.handle('plugins:getPreActivationConfig', (_event, pluginId: unknown, key: unknown) => {
  if (typeof pluginId !== 'string' || typeof key !== 'string') throw new Error('pluginId et key doivent être des chaînes')
  try {
    const db = getDb()
    const row = db.prepare('SELECT value FROM app_state WHERE key = ?').get(`plugin_config:${pluginId}:${key}`) as
      | { value: string }
      | undefined
    return row?.value ?? null
  } catch {
    return null
  }
})

ipcMain.handle('plugins:setPreActivationConfig', (_event, pluginId: unknown, key: unknown, value: unknown) => {
  if (typeof pluginId !== 'string' || typeof key !== 'string') throw new Error('pluginId et key doivent être des chaînes')
  if (typeof value !== 'string') throw new Error('value doit être une chaîne')
  const k = `plugin_config:${pluginId}:${key}`
  getDb().prepare('INSERT INTO app_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, value)
})

// URI de redirection OAuth — constante, pas de dépendance DB. Enregistrée ici
// (main.ts) plutôt que dans le plugin pour être disponible avant
// l'initialisation du plugin (l'OnboardingWizard l'appelle à l'écran
// d'accueil, avant qu'aucun profil ne soit actif).
// removeHandler() rend l'enregistrement idempotent : en dev (hot-reload Vite
// de main.ts), le plugin a déjà posé son propre handler — sans removeHandler,
// ce ipcMain.handle() lèverait "Attempted to register a second handler".
ipcMain.removeHandler('auth:getRedirectUri')
ipcMain.handle('auth:getRedirectUri', () => 'http://127.0.0.1:42813/callback')

// Stubs pour les handlers d'un plugin externe — enregistrés ici pour que le
// renderer ne reçoive pas "No handler registered" avant l'activation du
// plugin (qui n'a lieu qu'après profiles:activate). removeHandler() avant
// chaque handle() rend ces stubs idempotents : le plugin les remplace via
// removeHandler + handle dans son activate(), et un hot-reload de main.ts ne
// lèvera pas de "second handler" si le plugin est déjà actif.
ipcMain.removeHandler('auth:status')
ipcMain.handle('auth:status', () => ({ connected: false }))
ipcMain.removeHandler('download:status')
ipcMain.handle('download:status', () => ({ enqueued: 0, active: 0, paused: 0, completed: 0, failed: 0, pausedQueue: false, isDownloading: false }))
ipcMain.removeHandler('download:listFailed')
ipcMain.handle('download:listFailed', () => [])
ipcMain.removeHandler('library:listPlaylists')
ipcMain.handle('library:listPlaylists', () => listPlaylists())

ipcMain.handle('profiles:hasPin', (_event, profileId: string) => profileHasPin(profileId))

ipcMain.handle('profiles:create', (_event, name: string, pin: string | null) => createProfile(name, pin))

ipcMain.handle('profiles:rename', (_event, profileId: string, currentPin: string | null, name: string) =>
  renameProfile(profileId, currentPin, name),
)

ipcMain.handle(
  'profiles:setPin',
  (_event, profileId: string, currentPin: string | null, newPin: string | null) =>
    setProfilePin(profileId, currentPin, newPin),
)

// wasActive calculé AVANT deleteProfile() : la suppression retire l'entrée
// de profiles.json mais ne touche jamais au pointeur en mémoire de
// profiles/activeProfile.ts (le même comportement que profiles:switchProfile,
// qui ne le vide pas non plus — c'est au renderer de réactiver un profil
// ensuite). Le hook beforeFileRemoval ferme la DB avant que deleteProfile()
// ne supprime le dossier du profil (cf. son commentaire dans
// profileStore.ts) ; l'événement profiles:activeDeleted, envoyé une fois la
// suppression terminée, fait sortir le renderer de <App> vers le sélecteur
// de profil AVANT que la moindre fermeture de fenêtre ne soit demandée —
// sans lui, <App> restait monté (timer de sauvegarde périodique compris)
// pour un profil qui n'existe plus sur le disque.
ipcMain.handle('profiles:delete', async (_event, profileId: string, currentPin: string | null) => {
  const wasActive = hasActiveProfile() && getActiveProfile().id === profileId
  await deleteProfile(profileId, currentPin, wasActive ? shutdownActiveProfileState : undefined)
  if (wasActive) mainWindow?.webContents.send('profiles:activeDeleted')
})

// Photo de profil : même principe que 'library:setPlaylistCover' plus bas —
// le sélecteur de fichier tourne dans le main process (dialog.showOpenDialog),
// le renderer ne fournit jamais de chemin lui-même, seulement l'id du profil
// + le code déjà tapé côté picker (revérifié dans setProfilePictureFromFile,
// cf. son commentaire dans profileStore.ts). Utilisable AVANT qu'un profil ne
// soit actif : le picker permet de changer la photo depuis son écran de
// gestion, qui précède l'activation.
ipcMain.handle('profiles:setPicture', async (_event, profileId: string, currentPin: string | null) => {
  if (!mainWindow) return { updated: false }
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Choisir une photo de profil',
    properties: ['openFile'],
    filters: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif'] }],
  })
  if (result.canceled || result.filePaths.length === 0) return { updated: false }
  await setProfilePictureFromFile(profileId, currentPin, result.filePaths[0])
  return { updated: true }
})

ipcMain.handle('profiles:removePicture', (_event, profileId: string, currentPin: string | null) =>
  removeProfilePicture(profileId, currentPin),
)

// Anti brute-force léger sur le PIN : au bout de 5 échecs consécutifs pour un
// même profil, impose une pause de 30s avant de réessayer. Dissuasif contre
// un essai systématique des ~10 000 combinaisons à 4 chiffres, sans
// verrouillage définitif ni compte de récupération à gérer — proportionné à
// la menace réelle (accès physique par une personne de confiance relative
// partageant la même session Windows, pas un attaquant déterminé, cf.
// CLAUDE.md). Suivi en mémoire (pas persisté) : redémarrer l'app réinitialise
// le compteur, ce qui est un choix assumé pour rester simple plutôt qu'une
// vraie protection contre un attaquant qui contrôlerait déjà le process.
//
// Partagée entre 'profiles:unlock' (vérification à l'écran de code, avant de
// gérer un profil) ET 'profiles:activate' (le VRAI verrou) : au départ seul
// 'unlock' vérifiait quoi que ce soit, et 'activate' faisait confiance à
// l'UI pour ne l'appeler qu'après un déverrouillage réussi. Comme
// window.despote.activateProfile est appelable directement (cf. preload.ts),
// ça revenait à n'avoir AUCUNE protection réelle sur l'action la plus
// sensible — ouvrir la bibliothèque et la session externe de quelqu'un
// d'autre. Corrigé : 'activate' revérifie lui-même, avec le même
// anti-brute-force.
const pinAttempts = new Map<string, { failCount: number; lockedUntil: number }>()
const PIN_MAX_ATTEMPTS = 5
const PIN_LOCKOUT_MS = 30_000

async function verifyPinWithThrottle(
  profileId: string,
  pin: string,
): Promise<{ ok: boolean; lockedForSeconds?: number }> {
  const state = pinAttempts.get(profileId)
  if (state && state.lockedUntil > Date.now()) {
    return { ok: false, lockedForSeconds: Math.ceil((state.lockedUntil - Date.now()) / 1000) }
  }

  const valid = await verifyProfilePin(profileId, pin)
  if (valid) {
    pinAttempts.delete(profileId)
    return { ok: true }
  }

  const failCount = (state?.failCount ?? 0) + 1
  if (failCount >= PIN_MAX_ATTEMPTS) {
    pinAttempts.set(profileId, { failCount: 0, lockedUntil: Date.now() + PIN_LOCKOUT_MS })
    return { ok: false, lockedForSeconds: PIN_LOCKOUT_MS / 1000 }
  }
  pinAttempts.set(profileId, { failCount, lockedUntil: 0 })
  return { ok: false }
}

ipcMain.handle('profiles:unlock', (_event, profileId: string, pin: string) => verifyPinWithThrottle(profileId, pin))

// Étape finale du picker : bascule le profil actif pour tout le reste du
// process (cf. profiles/activeProfile.ts) puis rattrape ce que
// app.whenReady() faisait auparavant sans condition (resetStaleDownloads),
// impossible avant qu'un profil — donc une base — ne soit choisi.
//
// Renvoie un résultat discriminé plutôt que de lever une exception pour un
// mauvais code : un throw traversant l'IPC ne conserve fiablement que le
// message côté renderer (Electron ne sérialise pas les propriétés
// personnalisées d'une Error), ce qui aurait perdu lockedForSeconds — lever
// une exception reste réservé aux vraies erreurs (profil introuvable). Même
// raisonnement pour `reason: 'encryption-key-unavailable'` : resetStaleDownloads()
// ouvre la base pour la première fois pour ce profil (getDb() ->
// getOrCreateEncryptionKey(), cf. electron/db/encryptionKey.ts) — un échec
// du trousseau Windows à ce stade doit remonter comme un résultat distinct
// de "code incorrect", pour que le renderer propose "Réessayer" plutôt que
// de rejeter silencieusement la promesse (cf. DESPOTE_PHASE1.md §5bis).
ipcMain.handle('profiles:activate', async (_event, profileId: string, pin: string | null) => {
  const profile = await getProfile(profileId)
  if (!profile) throw new Error('Profil introuvable.')

  if (profile.hasPin) {
    if (pin === null) return { ok: false as const }
    const result = await verifyPinWithThrottle(profileId, pin)
    if (!result.ok) return { ok: false as const, lockedForSeconds: result.lockedForSeconds }
  }

  setActiveProfile({ id: profile.id, name: profile.name })
  await setLastActiveProfile(profile.id)

  try {
    await notifyPluginsProfileActivate()
  } catch (err) {
    if (err instanceof EncryptionKeyUnavailableError) {
      return { ok: false as const, reason: 'encryption-key-unavailable' as const }
    }
    if (err instanceof DatabaseKeyOrCorruptionError) {
      return { ok: false as const, reason: 'database-key-or-corruption' as const }
    }
    if (err instanceof MigrationFailedError) {
      return { ok: false as const, reason: 'migration-failed' as const }
    }
    throw err
  }

  // Module 06 — sauvegarde auto silencieuse si la dernière date de plus de
  // 7 jours. Volontairement PAS attendue : ne doit jamais retarder
  // l'activation du profil pour une écriture disque en tâche de fond. Même
  // point d'accroche que resetStaleDownloads() ci-dessus (nécessite getDb(),
  // donc un profil déjà actif).
  maybeAutoBackup().catch((err) => logError('handled', err instanceof Error ? err : new Error(String(err))))

  const pluginRoot = path.join(__dirname, '..', 'plugins')
  setCoreVersion(APP_VERSION)
  initializePlugins(getDb(), pluginRoot, getMusicRoot(), APP_VERSION, (msg: string) => console.log(msg))

  return { ok: true as const, id: profile.id, name: profile.name }
})

// Arrête tout téléchargement en cours et ferme la connexion DB du profil
// actif — préalable commun à profiles:switchProfile (changement volontaire,
// SANS jamais redémarrer le process : une première version appelait
// app.relaunch()/fermait la fenêtre, ça provoquait un plantage constaté en
// pratique) ET à profiles:delete quand le profil supprimé est celui
// actuellement actif (suppression déclenchée directement via IPC sans passer
// par "Changer de profil" d'abord — cf. tests/app.spec.ts, où ça laissait le
// renderer croire sa base encore valide). Dans les deux cas, l'état en
// mémoire du profil précédent (token externe en cache, file de
// téléchargement, process de téléchargement actifs) ne doit jamais "fuiter" vers la
// suite — qu'il s'agisse du profil suivant ou de rien du tout.
//
// Ordre important : on arrête TOUT téléchargement en cours (queue + chaque
// playlist active) et on ATTEND que ça soit vraiment fini (pas juste
// "demandé") avant de fermer la connexion — une seule connexion getDb()
// partagée dans ce process (cf. db/connection.ts) ; si un worker écrivait
// encore pendant la fermeture, l'écriture échouerait ou irait dans la
// mauvaise base une fois un nouveau profil activé. Le délai de 15s est une
// limite de sécurité, pas une attente normale : killActiveDownloadProcesses()
// devrait faire redescendre isDownloading()/isAnyPlaylistDownloading() à
// false en quelques centaines de ms dans l'immense majorité des cas.
//
// setSwitchingProfile(true) posé AVANT requestStop() et retiré seulement à
// la toute fin (finally) : ferme la fenêtre de course trouvée lors de
// l'audit du 17/07/2026 — sans lui, un download:enqueueAndPrioritize
// déclenché par un simple changement de titre en lecture pendant l'arrêt
// pouvait relancer processQueue() (qui réinitialise stopRequested à son
// démarrage), annulant l'arrêt déjà demandé et risquant une écriture sur la
// connexion DB en train de se fermer. processQueue()/downloadPlaylist()
// consultent ce drapeau et refusent de démarrer tant qu'il est actif.
async function shutdownActiveProfileState(): Promise<void> {
  setSwitchingProfile(true)
  try {
    await notifyPluginsProfileDeactivate()
    closeDb()
  } finally {
    setSwitchingProfile(false)
  }
}

// Changer de profil SANS jamais redémarrer le process — cf. le commentaire
// de shutdownActiveProfileState pour le raisonnement complet.
ipcMain.handle('profiles:switchProfile', async () => {
  await shutdownActiveProfileState()
  return { ok: true }
})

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

// Canal IPC de l'étape 5 : bibliothèque "Tous les titres" avec tri et
// recherche appliqués côté SQL (pas de filtrage/tri côté renderer sur
// potentiellement des milliers de titres).
ipcMain.handle(
  'library:getTracks',
  (_event, options: { search?: string; sortBy?: TrackSortBy; sortDir?: SortDir; limit?: number; offset?: number }) =>
    getTracks(options),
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

// Module 14 — sauvegarde des paroles .lrc éditées. Écriture atomique via le
// pattern déjà en place pour les fichiers audio (rename + repli copie sur
// EXDEV), puis mise à jour de tracks.lyrics_path si c'était NULL.
ipcMain.handle('lyrics:save', async (_event, trackId: number, content: string) => {
  const db = getDb()
  const row = db.prepare('SELECT file_path AS filePath, lyrics_path AS lyricsPath FROM tracks WHERE id = ?').get(trackId) as
    | { filePath: string | null; lyricsPath: string | null }
    | undefined
  if (!row?.filePath) throw new Error('Titre sans fichier audio')
  const musicRoot = getMusicRoot()
  if (!(await isWithinRoot(row.filePath, musicRoot))) throw new Error('Fichier audio hors racine musicale')
  const lrcPath = row.lyricsPath ?? row.filePath.replace(/\.[^./]+$/, '') + '.lrc'
  if (!(await isWithinRoot(lrcPath, musicRoot))) throw new Error('Chemin .lrc hors racine musicale')
  const tmpDir = path.join(musicRoot, '.tmp')
  await fs.mkdir(tmpDir, { recursive: true })
  const tmpPath = path.join(tmpDir, `.lyrics-${trackId}-${Date.now()}.tmp`)
  await fs.writeFile(tmpPath, content, 'utf-8')
  await moveFile(tmpPath, lrcPath)
  if (!row.lyricsPath) {
    db.prepare('UPDATE tracks SET lyrics_path = ? WHERE id = ?').run(lrcPath, trackId)
  }
})

// Module 15 — Gamification (15_GAMIFICATION.md). play_history est noyau : aucun
// plugin ne peut y écrire, seule la lecture réelle via usePlayback.ts l'alimente.
ipcMain.handle('playback:recordPlay', (_event, trackId: unknown, playDurationSeconds: unknown) => {
  const tid = Number(trackId)
  const dur = Number(playDurationSeconds)
  if (!Number.isInteger(tid) || tid <= 0 || !Number.isInteger(dur) || dur < 0) return
  getDb().prepare('INSERT INTO play_history (track_id, play_duration_seconds) VALUES (?, ?)').run(tid, dur)
})

// Lecture seule — dérivée UNIQUEMENT de play_history + tracks + l'activité .lrc
// (tracks.lyrics_path). Aucun appel réseau, aucune notification, aucun minuteur.
ipcMain.handle('playback:getStats', () => {
  const db = getDb()
  const fullListens = (
    db
      .prepare(
        `SELECT COUNT(DISTINCT ph.track_id) AS count
         FROM play_history ph
         WHERE ph.play_duration_seconds >= 30`,
      )
      .get() as { count: number }
  ).count
  const totalPlays = (
    db.prepare('SELECT COUNT(*) AS count FROM play_history').get() as { count: number }
  ).count
  const totalListeningSeconds = (
    db
      .prepare('SELECT COALESCE(SUM(play_duration_seconds), 0) AS total FROM play_history')
      .get() as { total: number }
  ).total
  const distinctArtists = (
    db
      .prepare(
        `SELECT COUNT(DISTINCT t.artist_id) AS count
         FROM play_history ph
         JOIN tracks t ON t.id = ph.track_id
         WHERE ph.play_duration_seconds >= 30`,
      )
      .get() as { count: number }
  ).count
  const lrcEdited = (
    db.prepare('SELECT COUNT(*) AS count FROM tracks WHERE lyrics_path IS NOT NULL').get() as { count: number }
  ).count
  const firstListenAt = (
    db.prepare('SELECT MIN(played_at) AS first FROM play_history').get() as { first: string | null }
  ).first
  return { fullListens, totalPlays, totalListeningSeconds, distinctArtists, lrcEdited, firstListenAt }
})

// Suppression d'un titre depuis n'importe quelle liste (menu déroulant de
// TrackMenu) : supprime le fichier audio/paroles s'il était téléchargé, et la
// ligne SQL elle-même (cf. le commentaire de deleteTrack, tracks.ts).
ipcMain.handle('library:deleteTrack', (_event, trackId: number) => deleteTrack(trackId))

// Étape 8 : playlists créées localement (mêmes tables que l'import externe,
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

// Étape "mosaïque de pochettes" (PlaylistsGrid) : jusqu'à 4 ids de titres
// téléchargés pris au hasard dans la playlist, cf. le commentaire de
// getPlaylistCoverTrackIds.
ipcMain.handle('library:getPlaylistCoverTrackIds', (_event, playlistId: number) =>
  getPlaylistCoverTrackIds(playlistId),
)

// Pochette personnalisée de playlist : le sélecteur de fichier tourne dans le
// main process (dialog.showOpenDialog) — le renderer ne fournit jamais de
// chemin de fichier lui-même, seulement l'id de la playlist. `filters`
// restreint l'affichage aux images côté UI système ; setPlaylistCoverFromFile
// copie ensuite le fichier choisi dans userData, jamais de référence directe
// vers son emplacement d'origine.
ipcMain.handle('library:setPlaylistCover', async (_event, playlistId: number) => {
  if (!mainWindow) return { updated: false }
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Choisir une pochette de playlist',
    properties: ['openFile'],
    filters: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif'] }],
  })
  if (result.canceled || result.filePaths.length === 0) return { updated: false }
  await setPlaylistCoverFromFile(playlistId, result.filePaths[0])
  return { updated: true }
})

ipcMain.handle('library:removePlaylistCover', (_event, playlistId: number) => removePlaylistCover(playlistId))

// Module 01 — dédoublonnage. Ces canaux n'échangent que des id numériques et
// un enum fermé ('trash' | 'keep') : le renderer ne fournit jamais de chemin de
// fichier ni de requête libre (cf. doc §3). Validation à l'exécution (assertId)
// et pas seulement au typage TS — le renderer sandboxé pourrait invoquer ces
// canaux avec n'importe quoi ; un id non entier est rejeté avant d'atteindre le
// moteur ou une transaction de fusion (irréversible).
const assertId = (v: unknown, label: string): number => {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) throw new Error(`${label} invalide : ${String(v)}`)
  return v
}

// Lecture seule : détecte les paires candidates, refus déjà retirés. Ne
// fusionne rien (la décision reste humaine, doc §1).
ipcMain.handle('dedup:find', () => findDuplicates())

// "Pas un doublon" : mémorise le refus pour que la paire ne réapparaisse plus.
ipcMain.handle('dedup:dismiss', (_event, idA: unknown, idB: unknown) =>
  dismissPair(assertId(idA, 'idA'), assertId(idB, 'idB')),
)

// Fusion validée par l'utilisateur. fileAction contraint à l'enum fermé : toute
// valeur autre que 'trash' est traitée comme 'keep' (aucune suppression de
// fichier), défaut sûr en cas d'entrée inattendue.
ipcMain.handle('dedup:merge', (_event, keepId: unknown, dropId: unknown, fileAction: unknown) =>
  mergeTracks(assertId(keepId, 'keepId'), assertId(dropId, 'dropId'), fileAction === 'trash' ? 'trash' : 'keep'),
)

// Portrait custom : l'utilisateur choisit un fichier image local.
ipcMain.handle('artist:setCustomImage', async (_event, artistId: unknown) => {
  const id = Number(artistId)
  if (!Number.isInteger(id) || id <= 0) return { ok: false as const }
  const result = await dialog.showOpenDialog({
    properties: ['openFile'],
    filters: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif'] }],
  })
  if (result.canceled || !result.filePaths[0]) return { ok: false as const }
  await setArtistCustomImage(id, result.filePaths[0])
  return { ok: true as const }
})

ipcMain.handle('artist:removeCustomImage', async (_event, artistId: unknown) => {
  const id = Number(artistId)
  if (!Number.isInteger(id) || id <= 0) return { ok: false as const }
  await removeArtistCustomImage(id)
  return { ok: true as const }
})

// Rafraîchit le portrait d'un artiste : vide les caches et relance le pipeline.
ipcMain.handle('artist:refreshImage', async (_event, artistId: unknown) => {
  const id = Number(artistId)
  if (!Number.isInteger(id) || id <= 0) return { ok: false as const }
  const found = await refreshArtistImage(id)
  return { ok: true as const, found }
})

// Override utilisateur pour le portrait d'un artiste. Ouvre un sélecteur de
// fichier natif (jamais un chemin tapé à la main par le renderer), copie le
// fichier dans user-overrides/artists/<artistId>.img (+ .meta).
ipcMain.handle('artist:setOverrideImage', async (_event, artistId: unknown) => {
  const id = Number(artistId)
  if (!Number.isInteger(id) || id <= 0) return { ok: false as const }
  const result = await dialog.showOpenDialog({
    properties: ['openFile'],
    filters: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp'] }],
  })
  if (result.canceled || !result.filePaths[0]) return { ok: false as const }
  await setUserArtistOverride(id, result.filePaths[0])
  return { ok: true as const }
})

// Override utilisateur pour la pochette d'un album.
ipcMain.handle('album:setOverrideImage', async (_event, albumId: unknown) => {
  const id = Number(albumId)
  if (!Number.isInteger(id) || id <= 0) return { ok: false as const }
  const result = await dialog.showOpenDialog({
    properties: ['openFile'],
    filters: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp'] }],
  })
  if (result.canceled || !result.filePaths[0]) return { ok: false as const }
  await setUserAlbumOverride(id, result.filePaths[0])
  return { ok: true as const }
})

// Passage groupé de résolution des portraits. Ne bloque pas la promesse IPC
// pendant toute la durée (une bibliothèque de 1300 artistes prend un moment) :
// la progression est poussée par événement, comme le téléchargement.
ipcMain.handle('artist:syncAllImages', async () => {
  if (isArtistImageSyncing()) return { reason: 'already-running' as const }
  const result = await syncAllArtistImages((progress) => {
    mainWindow?.webContents.send('artistImages:progress', progress)
  })
  mainWindow?.webContents.send('artistImages:finished', result)
  return result
})

ipcMain.handle('artist:stopImageSync', () => {
  requestArtistImageSyncStop()
})

ipcMain.handle('artist:isImageSyncing', () => isArtistImageSyncing())

// Crédits (auteur + licence) du portrait servi. Lecture seule d'un fichier du
// cache déjà écrit par le main process — aucune entrée utilisateur en jeu.
ipcMain.handle('artist:getImageCredit', async (_event, artistId: unknown) => {
  const id = Number(artistId)
  if (!Number.isInteger(id) || id <= 0) return null
  return getArtistImageCredit(id)
})

ipcMain.handle('artist:list', () => listArtists())

// Discographie (Phase 3, module 12/11) : canaux NOYAU — un plugin catalogue
// enregistré (registerDiscographyProvider, cf. plugins/loader.ts) est appelé
// en priorité pour un artiste qu'il connaît ; sinon (aucun plugin, ou
// l'artiste n'a aucun lien vers son catalogue) on retombe sur la
// discographie noyau (MusicBrainz release-groups, coreDiscography.ts). Un
// artiste avec un mbid affiche donc toujours une vraie discographie, même
// avec le dossier plugins/ physiquement absent (00_PHASE3_INDEX.md §E).
const RECORDING_MBID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

ipcMain.handle('artist:getDiscography', async (_event, artistId: unknown, forceRefresh?: unknown) => {
  const id = Number(artistId)
  if (!Number.isInteger(id) || id <= 0) throw new Error('artistId invalide')
  const refresh = forceRefresh === true

  const provider = getDiscographyProvider()
  if (provider) {
    try {
      const result = await provider.getArtistDiscography(id, refresh)
      if (result.ok) return result
    } catch {
      // Le fournisseur (plugin) a échoué : on retombe sur le noyau plutôt que
      // de bloquer l'affichage — même principe que le repli croisé du module 12.
    }
  }
  return getArtistDiscographyCore(id, refresh)
})

ipcMain.handle('album:getTracks', async (_event, albumExternalId: unknown, forceRefresh?: unknown) => {
  const id = String(albumExternalId)
  const refresh = forceRefresh === true
  if (RECORDING_MBID_SHAPE.test(id)) return getAlbumTracksCore(id, refresh)

  const provider = getDiscographyProvider()
  if (!provider) throw new Error("Aucun fournisseur de discographie actif pour cet identifiant d'album")
  return provider.getAlbumTracks(id, refresh)
})

// Résolution paresseuse total_tracks + date précise (module 12, §5) : noyau
// uniquement — un album externe a déjà total_tracks via fetchArtistAlbums,
// rien à résoudre (null, pas une erreur : cf. contrat côté preload.ts).
ipcMain.handle('album:getSummary', (_event, albumExternalId: unknown) => {
  const id = String(albumExternalId)
  if (!RECORDING_MBID_SHAPE.test(id)) return null
  return getAlbumSummaryCore(id)
})

ipcMain.handle('library:getTracksByExternalIds', (_event, externalIds: unknown) => {
  if (!Array.isArray(externalIds)) throw new Error('externalIds invalide')
  const ids = externalIds.map(String)
  const mbids = ids.filter((id) => RECORDING_MBID_SHAPE.test(id))
  const others = ids.filter((id) => !RECORDING_MBID_SHAPE.test(id))
  const coreMatches = getLocalTracksForRecordingIds(mbids)
  const pluginMatches = others.length > 0 ? getTracksByExternalIds(others) : []
  return [...coreMatches, ...pluginMatches]
})

// Vérification croisée (module 12, extension) : compare la discographie déjà
// affichée à l'utilisateur (quelle que soit sa source) à iTunes/Deezer — les
// albums à vérifier sont fournis par le renderer (déjà chargés, aucun second
// appel de discographie ici). Validation légère des entrées : pas une
// frontière de sécurité (aucun accès fichier/process), juste éviter un crash
// sur une forme inattendue.
ipcMain.handle('artist:verifyDiscography', async (_event, artistId: unknown, albums: unknown) => {
  const id = Number(artistId)
  if (!Number.isInteger(id) || id <= 0) throw new Error('artistId invalide')
  if (!Array.isArray(albums)) throw new Error('albums invalide')

  const row = getDb().prepare('SELECT name FROM artists WHERE id = ?').get(id) as { name: string } | undefined
  if (!row) throw new Error('Artiste introuvable')

  const parsed: DiscographyAlbumToVerify[] = albums
    .filter(
      (a): a is Record<string, unknown> =>
        typeof a === 'object' && a !== null && typeof (a as Record<string, unknown>).id === 'string',
    )
    .map((a) => ({
      id: String(a.id),
      name: String(a.name ?? ''),
      release_date: String(a.release_date ?? ''),
      total_tracks: Number(a.total_tracks) || 0,
    }))

  try {
    return { ok: true as const, ...(await verifyArtistDiscography(row.name, parsed)) }
  } catch (err) {
    if (err instanceof ProprietarySourcesDisabledError) {
      return { ok: false as const, reason: 'proprietary-sources-disabled' as const }
    }
    throw err
  }
})

// Réglage des sources propriétaires (Deezer/iTunes). La valeur écrite est
// contrainte à 'on'/'off' ici plutôt que de laisser passer ce que le renderer
// envoie : app_state est une whitelist de clés, pas de valeurs.
ipcMain.handle('artist:getProprietarySources', () => getAppState('artistImageProprietarySources') !== 'off')

ipcMain.handle('artist:setProprietarySources', (_event, enabled: unknown) => {
  setAppState('artistImageProprietarySources', enabled === true ? 'on' : 'off')
})

// Canaux de seed E2E (Playwright, tests/dedup.spec.ts) : créent des titres/
// playlists synthétiques pour tester dédoublonnage/fusion sans vrai import
// externe (OAuth indisponible en test). Double garde : app.isPackaged est
// TOUJOURS true dans un build livré à un ami (electron-builder), donc cette
// branche n'existe pas dans un exécutable réel ; DESPOTE_E2E_SEED doit en
// plus être positionné explicitement, donc un `npm run dev` normal n'expose
// jamais ce canal non plus — il faut le vouloir des deux côtés à la fois.
// Entrées validées dans testSeed.ts (jamais de SQL libre acceptée du renderer).
if (!app.isPackaged && process.env.DESPOTE_E2E_SEED === '1') {
  ipcMain.handle('test:seedTrack', (_event, input: unknown) => seedTrack(input))
  ipcMain.handle('test:seedPlaylist', (_event, name: unknown, trackIds: unknown) =>
    seedPlaylistWithTracks(name, trackIds),
  )
  ipcMain.handle('test:seedExternalToken', (_event, token: unknown) => seedExternalToken(token))
  ipcMain.handle('test:seedManyTracks', (_event, count: unknown) => seedManyTracks(count))
}

// Étape 10 : reprise de la dernière lecture au lancement + préférences
// d'apparence (thème). Valeur toujours sérialisée en JSON côté renderer — le
// main process ne connaît pas la forme exacte de l'état persisté, juste une
// clé/valeur texte (cf. library/appState.ts). Vérification à l'exécution (pas
// seulement le typage TS, qui n'est qu'une contrainte de compilation côté
// renderer) : une clé hors whitelist est rejetée plutôt que d'ouvrir un
// stockage clé/valeur arbitraire.
// 'artistImageProprietarySources' est volontairement ABSENTE de cette liste :
// elle n'accepte que 'on'/'off' et dispose de ses propres handlers
// (artist:getProprietarySources / artist:setProprietarySources) qui
// contraignent la valeur. L'exposer via le canal générique app:setState
// laisserait le renderer y écrire une chaîne quelconque — sans gravité, mais
// sans raison non plus.
const APP_STATE_KEYS: readonly AppStateKey[] = ['playback', 'theme', 'onboardingSource']

function assertAppStateKey(key: unknown): AppStateKey {
  if (typeof key !== 'string' || !APP_STATE_KEYS.includes(key as AppStateKey)) {
    throw new Error(`Clé app_state inconnue : ${String(key)}`)
  }
  return key as AppStateKey
}

ipcMain.handle('app:getState', (_event, key: unknown) => getAppState(assertAppStateKey(key)))
ipcMain.handle('app:setState', (_event, key: unknown, value: string) =>
  setAppState(assertAppStateKey(key), value),
)

// Module 06 — sauvegarde/restauration (06_MODULE_SAUVEGARDE.md). Export JSON
// sans aucun secret (jamais oauth_tokens, cf. backup/export.ts) ; le
// sélecteur de fichier de restauration tourne dans le main process, comme
// partout ailleurs dans ce fichier — le renderer ne fournit jamais un chemin
// de fichier lui-même, seulement un booléen de confirmation.
ipcMain.handle('backup:create', () => runBackup())
ipcMain.handle('backup:status', () => getBackupStatus())
ipcMain.handle('backup:chooseDestination', async () => {
  if (!mainWindow) return { chosen: false as const }
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Choisir un dossier de sauvegarde',
    properties: ['openDirectory', 'createDirectory'],
  })
  if (result.canceled || result.filePaths.length === 0) return { chosen: false as const }
  setBackupDir(result.filePaths[0])
  return { chosen: true as const, path: result.filePaths[0] }
})
ipcMain.handle('backup:openFolder', async () => {
  const dir = getBackupDir()
  await fs.mkdir(dir, { recursive: true })
  const error = await shell.openPath(dir)
  if (error) throw new Error(error)
})
// Premier appel avec mode=null et sans filePath : ouvre le sélecteur, renvoie
// 'needs-confirmation' avec le message de runRestore (nomme le profil
// d'origine s'il diffère de l'actif — finding #3 du rituel des 5 failles,
// 06_MODULE_SAUVEGARDE.md) sans rien écraser. Le renderer affiche le choix
// Fusionner/Remplacer/Annuler puis rappelle avec le mode choisi ET le
// filePath reçu, pour ne rouvrir le sélecteur qu'une seule fois. mode reste
// revalidé côté main ci-dessous, jamais pris au mot seul (même principe que
// profiles:activate qui revérifie le PIN).
ipcMain.handle('backup:restore', async (_event, modeInput: unknown, filePath?: unknown) => {
  const mode: RestoreMode | null = modeInput === 'overwrite' || modeInput === 'merge' ? modeInput : null
  let file: string
  if (typeof filePath === 'string') {
    file = filePath
  } else {
    if (!mainWindow) return { success: false as const, error: 'Fenêtre indisponible.' }
    const picked = await dialog.showOpenDialog(mainWindow, {
      title: 'Choisir une sauvegarde à restaurer',
      properties: ['openFile'],
      filters: [{ name: 'Sauvegarde Déspote Hi-Fi', extensions: ['json'] }],
    })
    if (picked.canceled || picked.filePaths.length === 0) return { success: false as const, canceled: true as const }
    file = picked.filePaths[0]
  }
  const outcome = await runRestore(file, mode, getActiveProfile().name)
  return { ...outcome, filePath: file }
})

// Module 03 (sources légitimes) — cf. 03_MODULE_SOURCES_LEGITIMES.md.
ipcMain.handle('sources:list', () => listSources())

ipcMain.handle('sources:chooseFolder', async () => {
  if (!mainWindow) return { chosen: false as const }
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Choisir un dossier à importer',
    properties: ['openDirectory'],
  })
  if (result.canceled || result.filePaths.length === 0) return { chosen: false as const }
  return { chosen: true as const, path: result.filePaths[0] }
})

// Première étape de la création d'une source SFTP (TOFU, §3 du doc) : teste
// la connexion, renvoie l'empreinte rencontrée SANS RIEN STOCKER. Le renderer
// l'affiche pour validation utilisateur avant d'appeler sources:create avec
// cette même empreinte — jamais de stockage automatique ici.
ipcMain.handle(
  'sources:testSftp',
  async (
    _event,
    config: { host: string; port: number; username: string; remotePath: string },
    password: string,
  ) => {
    try {
      const fingerprint = await testSftpConnection(config, password)
      return { ok: true as const, fingerprint }
    } catch (err) {
      return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
    }
  },
)

ipcMain.handle(
  'sources:create',
  (
    _event,
    type: SourceType,
    label: string,
    config: SourceConfig,
    password: string | null,
    hostKeyFingerprint: string | null,
  ) => {
    try {
      const id = createSource(getDb(), type, label, config, password)
      if (type === 'sftp' && hostKeyFingerprint) setHostKeyFingerprint(id, hostKeyFingerprint)
      return { ok: true as const, id }
    } catch (err) {
      return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
    }
  },
)

ipcMain.handle('sources:delete', (_event, id: number) => deleteSource(id))

ipcMain.handle('sources:scan', async (_event, id: number) => {
  try {
    const summary = await scanSource(id, (progress) => {
      mainWindow?.webContents.send('sources:scanProgress', progress)
    })
    return { ok: true as const, summary }
  } catch (err) {
    // HostKeyMismatchError.message est déjà le texte d'alerte complet (§3 du
    // doc) — pas de traitement spécial nécessaire au-delà d'un message clair,
    // mais listé explicitement pour que ce cas ne se confonde jamais avec une
    // simple erreur réseau dans les logs (cf. logError déjà fait dans
    // scanImport.ts pour les échecs par fichier).
    const message = err instanceof HostKeyMismatchError ? err.message : err instanceof Error ? err.message : String(err)
    return { ok: false as const, error: message }
  }
})

// Phase 3 — plugins. Interroge l'état activé/désactivé d'un plugin depuis le
// renderer (par ex. pour décider d'afficher ou non l'entrée du plugin à l'écran
// d'accueil). Ne dépend pas de getDb() — la Map plugins est en mémoire.
ipcMain.handle('plugins:isEnabled', (_event, pluginId: string) => isPluginEnabled(pluginId))

ipcMain.handle('plugins:list', () =>
  getLoadedPlugins().map((p) => ({
    id: p.manifest.id,
    version: p.manifest.version,
    displayName: p.manifest.displayName ?? null,
    description: p.manifest.description ?? null,
    enabled: p.enabled,
  })),
)

ipcMain.handle('plugins:enable', (_event, pluginId: string) =>
  enablePlugin(pluginId, (msg: string) => console.log(msg)),
)

ipcMain.handle('plugins:disable', (_event, pluginId: string) =>
  disablePlugin(pluginId, (msg: string) => console.log(msg)),
)

// Ouvre le dossier de la bibliothèque dans l'explorateur Windows. shell.openPath
// est l'API Electron dédiée à ça (pas de spawn manuel d'explorer.exe) ; le
// dossier est créé au besoin s'il n'existe pas encore (avant tout téléchargement).
ipcMain.handle('download:openMusicFolder', async () => {
  const musicRoot = getMusicRoot()
  await fs.mkdir(musicRoot, { recursive: true })
  const error = await shell.openPath(musicRoot)
  if (error) throw new Error(error)
})

// Ouvre le journal d'erreurs (electron/lib/errorLog.ts) dans l'éditeur texte
// par défaut de Windows — même mécanisme que download:openMusicFolder.
// Crée un fichier vide s'il n'existe pas encore (aucune erreur enregistrée) :
// évite un état "rien à afficher" à gérer séparément côté UI, shell.openPath
// s'attend à un fichier réel.
ipcMain.handle('app:openErrorLog', async () => {
  const filePath = getErrorLogPath()
  if (!fsSync.existsSync(filePath)) {
    await fs.mkdir(path.dirname(filePath), { recursive: true })
    await fs.writeFile(filePath, '', 'utf-8')
  }
  const error = await shell.openPath(filePath)
  if (error) throw new Error(error)
})

// Mise à jour automatique (electron-updater) : vérifie despote-app-release,
// un second repo GitHub PUBLIC qui ne contient QUE les .exe compilés +
// leur fichier de contrôle d'intégrité (latest.yml, SHA512) — jamais le code
// source, qui reste dans despote-app (privé). Aucun jeton n'est nécessaire ni
// embarqué côté client : un repo public se lit sans authentification (cf.
// scripts/release et le README de despote-app-release pour la publication).
//
// electron-updater vérifie le SHA512 de l'installeur téléchargé contre celui
// annoncé dans latest.yml avant de l'accepter — protège contre un fichier
// corrompu ou modifié en transit. Ça ne remplace PAS une signature Authenticode
// (l'exe reste non signé, cf. DESPOTE_PHASE1.md §7, SmartScreen assumé) : ça
// garantit l'intégrité du téléchargement, pas l'identité de l'éditeur.
//
// Jamais actif hors build packagé : en dev il n'existe pas de app-update.yml
// (généré par electron-builder uniquement dans le build final), autoUpdater
// lèverait une erreur non pertinente à chaque lancement de `npm run dev`.
function sendUpdateStatus(status: unknown): void {
  mainWindow?.webContents.send('update:status', status)
}

if (app.isPackaged) {
  autoUpdater.autoDownload = true
  autoUpdater.autoInstallOnAppQuit = true

  autoUpdater.on('checking-for-update', () => sendUpdateStatus({ state: 'checking' }))
  autoUpdater.on('update-available', (info) => sendUpdateStatus({ state: 'available', version: info.version }))
  autoUpdater.on('update-not-available', () => sendUpdateStatus({ state: 'not-available' }))
  autoUpdater.on('download-progress', (progress) =>
    sendUpdateStatus({ state: 'downloading', percent: Math.round(progress.percent) }),
  )
  autoUpdater.on('update-downloaded', (info) => sendUpdateStatus({ state: 'downloaded', version: info.version }))
  autoUpdater.on('error', (err) => {
    logError('handled', err)
    sendUpdateStatus({ state: 'error', message: err.message })
  })
}

ipcMain.handle('update:check', async () => {
  if (!app.isPackaged) return
  await autoUpdater.checkForUpdates()
})

// quitAndInstall() appelle app.quit() en interne : le handshake 'close' plus
// haut (sauvegarde de l'état de lecture) se déclenche donc normalement avant
// le vrai redémarrage, comme pour toute fermeture classique.
ipcMain.on('update:install', () => {
  if (!app.isPackaged) return
  autoUpdater.quitAndInstall()
})

// Réponse du renderer à 'app:beforeQuit' une fois la sauvegarde terminée
// (l'appel setAppState lui-même a déjà abouti à ce moment, cf. commentaire
// --- Audio Focus Monitor ---
// de readyToClose) : on peut fermer la fenêtre pour de vrai maintenant.
ipcMain.on('app:confirmQuit', () => {
  if (closeHandshakeTimeout) {
    clearTimeout(closeHandshakeTimeout)
    closeHandshakeTimeout = null
  }
  readyToClose = true
  mainWindow?.close()
})

app.whenReady().then(async () => {
  // Associe les notifications Windows à l'icône de l'application dans le
  // centre de notifications (sans ça, les notifications apparaissent avec
  // une icône générique). API Windows-only, no-op sur macOS/Linux.
  if (process.platform === 'win32') app.setAppUserModelId('com.despotehifi.app')

  // Premier lancement après l'introduction du multi-profil : si une
  // despote.db à l'ancien emplacement fixe existe déjà, l'enregistre comme
  // profil "legacy" sans rien déplacer ni rechiffrer (cf. profileStore.ts).
  // Idempotent, donc sûr à appeler à chaque démarrage.
  await ensureLegacyProfileMigrated()

  // Contrairement à avant, resetStaleDownloads() n'est PAS appelé ici : il a
  // besoin de getDb(), qui exige un profil actif (cf. profiles/
  // activeProfile.ts) — impossible avant que l'utilisateur n'ait choisi son
  // profil dans le sélecteur affiché au lancement. Reporté dans le handler
  // IPC 'profiles:activate', juste après que le profil soit choisi.

  // Content-Security-Policy stricte appliquée à toutes les réponses.
  // 'self' uniquement : aucun script/style/media externe ne doit charger
  // depuis le renderer. Les appels réseau (externe, téléchargement...) passent tous
  // par le main process, jamais par une requête initiée dans la page.
  //
  // En dev, Vite/React Fast Refresh injecte un script "preamble" inline dans
  // index.html et communique via un websocket HMR — ça exige 'unsafe-inline'
  // et un connect-src local. Ce relâchement ne concerne que le serveur Vite
  // de développement : le build packagé (branche prod ci-dessous, celle
  // livrée à l'utilisateur final) reste sur la CSP strict sans 'unsafe-inline'.
  const csp = VITE_DEV_SERVER_URL
    ? "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: despote-media:; media-src 'self' despote-media:; connect-src 'self' ws://localhost:* http://localhost:*;"
    : "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: despote-media:; media-src 'self' despote-media:; connect-src 'self';"

  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [csp],
      },
    })
  })

  // Sert les fichiers audio locaux au renderer via un chemin distinct de
  // file:// (cf. commentaire de registerSchemesAsPrivileged ci-dessus).
  // Toute requête dont le chemin résolu sort de musicRoot est rejetée — ça
  // bloque en particulier "..\\" et les liens symboliques pointant ailleurs.
  //
  // musicRoot est résolu À CHAQUE REQUÊTE (pas une fois ici, hors de la
  // fonction) : getMusicRoot() dépend maintenant du profil actif (cf.
  // downloadManager.ts), qui n'est pas encore connu au moment où ce
  // protocole est enregistré (avant le choix du profil dans le sélecteur).
  // Le coût — recalculer un join/resolve de chaîne — est négligeable face à
  // la lecture du fichier lui-même qui suit juste après.
  protocol.handle('despote-media', async (request) => {
    try {
      const url = new URL(request.url)

      // Route pochettes : despote-media://cover/<trackId>. Sert la vignette
      // depuis le cache disque (cf. getTrackCoverFile), extraite à la première
      // demande. Traitée AVANT la validation musicRoot ci-dessous car le cache
      // vit dans userData, pas dans le dossier musique — aucun risque de
      // traversée : trackId est un entier, le chemin est construit par nos soins.
      if (url.host === 'cover') {
        const trackId = Number(url.pathname.replace(/^\//, ''))
        if (!Number.isInteger(trackId)) return new Response('Introuvable', { status: 404 })
        const cover = await getTrackCoverFile(trackId)
        if (!cover) return new Response('Introuvable', { status: 404 })
        const stream = fsSync.createReadStream(cover.path)
        return new Response(Readable.toWeb(stream) as unknown as ReadableStream, {
          status: 200,
          headers: { 'Content-Type': cover.contentType },
        })
      }

      // Route pochette de playlist : despote-media://playlist-cover/<id>?v=...
      // Le paramètre "v" (mtime, cf. getPlaylistCoverVersion) n'est là que
      // pour forcer le renderer à recharger l'image après un changement de
      // pochette — jamais lu ici, seul le pathname (l'id) compte.
      if (url.host === 'playlist-cover') {
        const playlistId = Number(url.pathname.replace(/^\//, ''))
        if (!Number.isInteger(playlistId)) return new Response('Introuvable', { status: 404 })
        const cover = await getPlaylistCoverFile(playlistId)
        if (!cover) return new Response('Introuvable', { status: 404 })
        const stream = fsSync.createReadStream(cover.path)
        return new Response(Readable.toWeb(stream) as unknown as ReadableStream, {
          status: 200,
          headers: { 'Content-Type': cover.contentType },
        })
      }

      // Route pochette distante : despote-media://remote-cover/x?src=<url-encodee>.
      // L'URL source vit dans le query param 'src' (cf. RemoteCover.tsx) — le
      // pathname est un littéral "/x" sans signification, jamais l'URL elle-même.
      // Cache et sert une pochette distante via son URL source (cf. discography.ts).
      if (url.host === 'remote-cover') {
        const srcUrl = url.searchParams.get('src')
        if (!srcUrl) return new Response('Introuvable', { status: 404 })

        // Pochette d'album noyau (Cover Art Archive, coreDiscography.ts) :
        // domaine + forme d'URL fixes, aucune surface SSRF nouvelle (même
        // discipline que REMOTE_IMAGE_URL_PATTERN côté plugin) — traitée
        // avant le registre plugin, qui ne connaît pas ce domaine.
        const coreCoverArt = COVER_ART_ARCHIVE_URL_PATTERN.exec(srcUrl)
        if (coreCoverArt) {
          // Chaîne de repli complète (module 12 §4/§4bis : override > CAA >
          // pochette locale > portrait artiste) quand l'appelant fournit le
          // contexte artiste/titre (cf. RemoteCoverProps.coreAlbumContext,
          // ArtistView.tsx/AlbumView.tsx) ; sinon repli sur le fetch direct
          // Cover Art Archive seul (rétrocompatible, jamais d'erreur).
          const coreArtistId = Number(url.searchParams.get('artistId'))
          const coreAlbumTitle = url.searchParams.get('title')
          const file =
            Number.isInteger(coreArtistId) && coreArtistId > 0 && coreAlbumTitle
              ? await getAlbumCoverCore(coreCoverArt[1], coreArtistId, coreAlbumTitle)
              : await fetchCoverArtArchive(coreCoverArt[1])
          if (!file) return new Response('Introuvable', { status: 404 })
          const stream = fsSync.createReadStream(file.path)
          return new Response(Readable.toWeb(stream) as unknown as ReadableStream, {
            status: 200,
            headers: { 'Content-Type': file.contentType },
          })
        }

        const pending = getRemoteCoverFile(srcUrl)
        if (!pending) return new Response('Introuvable', { status: 404 })
        const file = await pending
        if (!file) return new Response('Introuvable', { status: 404 })
        const stream = fsSync.createReadStream(file.path)
        return new Response(Readable.toWeb(stream) as unknown as ReadableStream, {
          status: 200,
          headers: { 'Content-Type': file.contentType },
        })
      }

      // Route portrait d'artiste (complément externe, TheAudioDB) :
      // despote-media://artist-image/<artistId>. Résolution + cache disque
      // gérés par getArtistImageFile (cf. artistAlbum.ts) — même schéma que
      // la route 'cover' ci-dessus.
      if (url.host === 'artist-image') {
        const artistId = Number(url.pathname.replace(/^\//, ''))
        if (!Number.isInteger(artistId) || artistId <= 0) return new Response('Introuvable', { status: 404 })
        // Voie RAPIDE (disque seul, jamais le réseau) : une grille de 1300+
        // artistes émet autant de requêtes sur cette route, et la résolution
        // complète est sérialisée à 1,1 s par artiste par la politique
        // MusicBrainz — l'appeler ici laissait l'écran blanc pendant des
        // dizaines de minutes. La résolution réseau a lieu ailleurs, dans le
        // passage groupé syncAllArtistImages (Réglages).
        const image = await getArtistImageFileFast(artistId)
        if (!image) return new Response('Introuvable', { status: 404 })
        const stream = fsSync.createReadStream(image.path)
        return new Response(Readable.toWeb(stream) as unknown as ReadableStream, {
          status: 200,
          headers: { 'Content-Type': image.contentType },
        })
      }

      // Route photo de profil : despote-media://profile-picture/<id>?v=...
      // (id = string, pas un entier — cf. profileId en UUID, contrairement
      // aux ids de titre/playlist). Utilisable AVANT qu'un profil ne soit
      // actif : getProfilePictureFile ne dépend jamais de getActiveProfile()
      // (cf. son commentaire dans profileStore.ts), donc le picker peut
      // afficher la photo de CHAQUE profil listé, pas seulement celui activé.
      if (url.host === 'profile-picture') {
        const profileId = url.pathname.replace(/^\//, '')
        if (!profileId) return new Response('Introuvable', { status: 404 })
        const picture = await getProfilePictureFile(profileId)
        if (!picture) return new Response('Introuvable', { status: 404 })
        const stream = fsSync.createReadStream(picture.path)
        return new Response(Readable.toWeb(stream) as unknown as ReadableStream, {
          status: 200,
          headers: { 'Content-Type': picture.contentType },
        })
      }

      // Même vérification (realpath + comparaison insensible à la casse sur
      // Windows + préfixe avec séparateur) que library/tracks.ts et
      // library/playlists.ts utilisent déjà via isWithinRoot — cf. son
      // commentaire dans lib/pathGuard.ts pour le détail complet (dossier
      // "Despote Hi-Fi Voisin", casse NTFS...). Un seul endroit à corriger si
      // cette logique doit un jour changer, plutôt que deux copies à tenir
      // en synchronisation.
      let requestedPath = decodeURIComponent(url.pathname)
      if (/^\/[a-zA-Z]:/.test(requestedPath)) requestedPath = requestedPath.slice(1)
      const resolved = await resolveWithinRoot(requestedPath, getMusicRoot())
      if (!resolved) {
        return new Response('Interdit', { status: 403 })
      }

      const stat = await fs.stat(resolved)
      const contentType = mimeTypeFor(resolved)
      const range = request.headers.get('range')

      if (range) {
        const match = /bytes=(\d+)-(\d*)/.exec(range)
        const start = match ? Number(match[1]) : 0
        const end = match?.[2] ? Number(match[2]) : stat.size - 1
        const stream = fsSync.createReadStream(resolved, { start, end })
        return new Response(Readable.toWeb(stream) as unknown as ReadableStream, {
          status: 206,
          headers: {
            'Content-Range': `bytes ${start}-${end}/${stat.size}`,
            'Accept-Ranges': 'bytes',
            'Content-Length': String(end - start + 1),
            'Content-Type': contentType,
          },
        })
      }

      const stream = fsSync.createReadStream(resolved)
      return new Response(Readable.toWeb(stream) as unknown as ReadableStream, {
        status: 200,
        headers: {
          'Content-Length': String(stat.size),
          'Accept-Ranges': 'bytes',
          'Content-Type': contentType,
        },
      })
    } catch (err) {
      logError('handled', err instanceof Error ? err : new Error(String(err)))
      return new Response('Introuvable', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } })
    }
  })

  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })

  // Vérification silencieuse au lancement (en plus du bouton manuel dans
  // Réglages) : erreur réseau possible (pas de connexion, repo pas encore
  // créé) — c'est justement à ça que sert l'écouteur 'error' plus haut,
  // jamais une exception qui remonterait jusqu'à uncaughtException.
  if (app.isPackaged) autoUpdater.checkForUpdates().catch(() => {})
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

// Tue les process de téléchargement encore actifs avant de quitter pour de bon — sans
// ça, un enfant Windows non détaché peut survivre à la fermeture de l'app
// (cf. commentaire de killActiveDownloadProcesses dans le runner de téléchargement).
app.on('before-quit', () => {
  notifyPluginsAppQuit()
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
