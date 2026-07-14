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

  useEffect(() => {
    window.despote.getVersion().then(setElectronVersion)
    window.despote.dbHealth().then(setDbHealth).catch(() => setDbHealth('error'))
    window.despote.authStatus().then((s) => setConnected(s.connected))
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
    </div>
  )
}
