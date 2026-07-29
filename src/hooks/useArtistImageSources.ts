import { useEffect, useState } from 'react'

// Autorise ou non les sources de portraits d'artiste dont les CGU encadrent
// l'usage commercial (Deezer, iTunes) — cf. artistAlbum.ts::
// fetchArtistImageUrl et appState.ts. Activé par défaut, contrairement au
// réglage des cookies YouTube : sans ces sources, la couverture mesurée le
// 29/07/2026 sur 49 artistes réels tombe de ~100 % à 65 %.
//
// Canaux IPC dédiés plutôt que le app:getState/app:setState générique : la
// valeur n'accepte que 'on'/'off' et le main process la contraint lui-même
// (cf. le commentaire d'APP_STATE_KEYS dans main.ts).
export interface ArtistImageSyncProgress {
  done: number
  total: number
  found: number
  currentArtist: string
}

export function useArtistImageSources() {
  const [proprietaryEnabled, setEnabledState] = useState(true)
  const [loaded, setLoaded] = useState(false)
  const [sync, setSync] = useState<ArtistImageSyncProgress | null>(null)

  useEffect(() => {
    window.despote
      .getArtistImageProprietarySources()
      .then((enabled) => {
        setEnabledState(enabled)
        setLoaded(true)
      })
      .catch(() => setLoaded(true))
  }, [])

  // Un passage peut être en cours au montage (l'utilisateur a quitté puis
  // rouvert les Réglages) : on se rebranche dessus au lieu d'afficher un
  // bouton inactif alors que le travail tourne toujours.
  useEffect(() => {
    window.despote
      .isArtistImageSyncing()
      .then((running) => {
        if (running) setSync((prev) => prev ?? { done: 0, total: 0, found: 0, currentArtist: '' })
      })
      .catch(() => undefined)

    const offProgress = window.despote.onArtistImagesProgress((progress) => setSync(progress))
    const offFinished = window.despote.onArtistImagesFinished(() => setSync(null))
    return () => {
      offProgress()
      offFinished()
    }
  }, [])

  function setProprietaryEnabled(next: boolean) {
    setEnabledState(next)
    void window.despote.setArtistImageProprietarySources(next)
  }

  function startSync() {
    setSync({ done: 0, total: 0, found: 0, currentArtist: '' })
    window.despote.syncAllArtistImages().catch(() => setSync(null))
  }

  function stopSync() {
    void window.despote.stopArtistImageSync()
  }

  return { proprietaryEnabled, loaded, setProprietaryEnabled, sync, startSync, stopSync }
}
