import { useEffect, useState } from 'react'

export default function App() {
  const [electronVersion, setElectronVersion] = useState<string | null>(null)
  const [dbHealth, setDbHealth] = useState<
    { encrypted: boolean; tables: string[]; trackCount: number } | 'error' | null
  >(null)
  const [connected, setConnected] = useState(false)
  const [authError, setAuthError] = useState<string | null>(null)
  const [loggingIn, setLoggingIn] = useState(false)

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
    </div>
  )
}
