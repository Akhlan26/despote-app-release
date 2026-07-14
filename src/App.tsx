import { useEffect, useState } from 'react'

export default function App() {
  const [electronVersion, setElectronVersion] = useState<string | null>(null)

  useEffect(() => {
    window.despote.getVersion().then(setElectronVersion)
  }, [])

  return (
    <div className="app-shell">
      <h1>Déspote Hi-Fi</h1>
      <p>Socle Electron sécurisé — Étape 0</p>
      <p>
        Version app (obtenue via IPC contextBridge) :{' '}
        {electronVersion ?? '...'}
      </p>
    </div>
  )
}
