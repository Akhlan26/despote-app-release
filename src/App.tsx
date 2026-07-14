import { useEffect, useState } from 'react'

export default function App() {
  const [electronVersion, setElectronVersion] = useState<string | null>(null)
  const [dbHealth, setDbHealth] = useState<
    { encrypted: boolean; tables: string[]; trackCount: number } | 'error' | null
  >(null)
  const [connected, setConnected] = useState(false)
  const [authError, setAuthError] = useState<string | null>(null)
  const [loggingIn, setLoggingIn] = useState(false)
  const [importing, setImporting] = useState(false)
  const [importResult, setImportResult] = useState<{
    playlistsImported: number
    playlistsSkipped: { name: string; reason: string }[]
    totalTracksInLibrary: number
  } | null>(null)
  const [importError, setImportError] = useState<string | null>(null)

  const [downloadStatus, setDownloadStatus] = useState<{
    pending: number
    failed: number
    totalTracks: number
    downloadedTracks: number
    isDownloading: boolean
  } | null>(null)
  const [lastProgress, setLastProgress] = useState<{
    title: string
    artist: string
    status: 'downloading' | 'completed' | 'failed'
    error?: string
  } | null>(null)
  const [finishedReason, setFinishedReason] = useState<string | null>(null)

  function refreshDownloadStatus() {
    window.despote.downloadStatus().then(setDownloadStatus)
  }

  useEffect(() => {
    window.despote.getVersion().then(setElectronVersion)
    window.despote.dbHealth().then(setDbHealth).catch(() => setDbHealth('error'))
    window.despote.authStatus().then((s) => setConnected(s.connected))
    refreshDownloadStatus()

    const unsubProgress = window.despote.onDownloadProgress((progress) => {
      setLastProgress(progress)
      refreshDownloadStatus()
    })
    const unsubFinished = window.despote.onDownloadFinished(({ reason }) => {
      setFinishedReason(reason)
      refreshDownloadStatus()
    })

    return () => {
      unsubProgress()
      unsubFinished()
    }
  }, [])

  async function handleLogin() {
    setAuthError(null)
    setLoggingIn(true)
    try {
      const status = await window.despote.authLogin()
      setConnected(status.connected)
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoggingIn(false)
    }
  }

  async function handleLogout() {
    const status = await window.despote.authLogout()
    setConnected(status.connected)
  }

  async function handleImport() {
    setImportError(null)
    setImporting(true)
    try {
      const result = await window.despote.importFromSpotify()
      setImportResult(result)
    } catch (err) {
      setImportError(err instanceof Error ? err.message : String(err))
    } finally {
      setImporting(false)
    }
  }

  async function handleEnqueue() {
    await window.despote.enqueueDownloads()
    refreshDownloadStatus()
  }

  async function handleStartDownloads() {
    setFinishedReason(null)
    await window.despote.startDownloads()
    refreshDownloadStatus()
  }

  async function handleStopDownloads() {
    await window.despote.stopDownloads()
  }

  async function handleOpenMusicFolder() {
    await window.despote.openMusicFolder()
  }

  return (
    <div className="app-shell">
      <h1>Déspote Hi-Fi</h1>
      <p>Socle Electron sécurisé — Étape 0</p>
      <p>
        Version app (obtenue via IPC contextBridge) :{' '}
        {electronVersion ?? '...'}
      </p>
      <h2>Base de données — Étape 1</h2>
      {dbHealth === null && <p>Chargement...</p>}
      {dbHealth === 'error' && <p>Erreur : la base n'a pas pu s'ouvrir.</p>}
      {dbHealth && dbHealth !== 'error' && (
        <ul>
          <li>Chiffrée (SQLCipher) : {dbHealth.encrypted ? 'oui' : 'non'}</li>
          <li>Tables : {dbHealth.tables.join(', ')}</li>
          <li>Titres en base : {dbHealth.trackCount}</li>
        </ul>
      )}

      <h2>Connexion Spotify — Étape 2</h2>
      <p>Statut : {connected ? 'connecté' : 'non connecté'}</p>
      {connected ? (
        <button onClick={handleLogout}>Se déconnecter</button>
      ) : (
        <button onClick={handleLogin} disabled={loggingIn}>
          {loggingIn ? 'Connexion en cours (voir le navigateur)...' : 'Se connecter à Spotify'}
        </button>
      )}
      {authError && <p style={{ color: '#f87171' }}>Erreur : {authError}</p>}

      {connected && (
        <>
          <h2>Import Spotify — Étape 3</h2>
          <button onClick={handleImport} disabled={importing}>
            {importing ? 'Import en cours (peut prendre plusieurs minutes)...' : 'Importer playlists + titres likés'}
          </button>
          {importResult && (
            <ul>
              <li>Playlists importées : {importResult.playlistsImported}</li>
              {importResult.playlistsSkipped.length > 0 && (
                <li>
                  Playlists ignorées (inaccessibles via l'API, ex. playlists de marque) :{' '}
                  {importResult.playlistsSkipped.map((p) => p.name).join(', ')}
                </li>
              )}
              <li>Titres dans la bibliothèque : {importResult.totalTracksInLibrary}</li>
            </ul>
          )}
          {importError && <p style={{ color: '#f87171' }}>Erreur : {importError}</p>}
        </>
      )}

      <h2>Téléchargement — Étape 4</h2>
      {downloadStatus && (
        <ul>
          <li>
            Téléchargés : {downloadStatus.downloadedTracks} / {downloadStatus.totalTracks}
          </li>
          <li>En attente : {downloadStatus.pending}</li>
          <li>Échecs définitifs : {downloadStatus.failed}</li>
        </ul>
      )}
      <button onClick={handleEnqueue}>Mettre en file les titres non téléchargés</button>{' '}
      {downloadStatus?.isDownloading ? (
        <button onClick={handleStopDownloads}>Arrêter (après le titre en cours)</button>
      ) : (
        <button onClick={handleStartDownloads}>Démarrer le téléchargement</button>
      )}{' '}
      <button onClick={handleOpenMusicFolder}>Ouvrir le dossier des musiques</button>
      {lastProgress && (
        <p>
          {lastProgress.status === 'downloading' && `Téléchargement : ${lastProgress.artist} — ${lastProgress.title}`}
          {lastProgress.status === 'completed' && `✓ ${lastProgress.artist} — ${lastProgress.title}`}
          {lastProgress.status === 'failed' &&
            `✗ ${lastProgress.artist} — ${lastProgress.title} (${lastProgress.error})`}
        </p>
      )}
      {finishedReason === 'circuit-breaker' && (
        <p style={{ color: '#f87171' }}>
          Arrêté après plusieurs échecs consécutifs — vérifie ta connexion réseau puis relance.
        </p>
      )}
      {finishedReason === 'empty' && <p>File d'attente terminée.</p>}
    </div>
  )
}
