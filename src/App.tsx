import { useEffect, useState } from 'react'
import Player from './Player'
import { formatDuration } from './lib/format'

interface LibraryTrack {
  id: number
  title: string
  artist: string
  album: string | null
  duration: number | null
  addedAt: string
  downloaded: boolean
  filePath: string | null
}

function ProgressBar({ percent }: { percent: number }) {
  const clamped = Math.min(100, Math.max(0, percent))
  return (
    <div style={{ background: '#333', borderRadius: 4, height: 8, width: '100%', margin: '0.3em 0' }}>
      <div
        style={{
          background: '#4ade80',
          borderRadius: 4,
          height: '100%',
          width: `${clamped}%`,
          transition: 'width 0.3s',
        }}
      />
    </div>
  )
}

// Roue de progression indéterminée : spotDL ne donne pas de pourcentage par
// titre, seulement "en cours" / "terminé" — un spinner honnête plutôt qu'une
// fausse barre de progression par titre qu'on ne sait pas calculer.
function Spinner() {
  return (
    <span
      style={{
        display: 'inline-block',
        width: '0.9em',
        height: '0.9em',
        border: '2px solid #555',
        borderTopColor: '#4ade80',
        borderRadius: '50%',
        animation: 'despote-spin 0.8s linear infinite',
        marginRight: '0.4em',
        verticalAlign: 'middle',
      }}
    />
  )
}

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
  const [failedTracks, setFailedTracks] = useState<{ title: string; artist: string; error: string }[]>([])
  // Plusieurs titres à la fois (CONCURRENT_DOWNLOADS=3 côté main process) :
  // une roue par titre réellement en cours, pas un seul indicateur global.
  const [downloadingNow, setDownloadingNow] = useState<Record<number, { title: string; artist: string }>>({})

  const [playlists, setPlaylists] = useState<
    { id: number; name: string; trackCount: number; downloadedCount: number }[]
  >([])
  const [selectedPlaylistId, setSelectedPlaylistId] = useState<number | null>(null)
  const [playlistProgress, setPlaylistProgress] = useState<
    Record<
      number,
      { title: string; artist: string; status: 'copied' | 'failed'; error?: string; remaining: number }
    >
  >({})
  const [playlistDownloadingNow, setPlaylistDownloadingNow] = useState<
    Record<number, { title: string; artist: string }[]>
  >({})
  const [playlistFailedTracks, setPlaylistFailedTracks] = useState<
    Record<number, { title: string; artist: string; error: string }[]>
  >({})
  const [newPlaylistName, setNewPlaylistName] = useState('')
  const [renamingPlaylistId, setRenamingPlaylistId] = useState<number | null>(null)
  const [renameValue, setRenameValue] = useState('')

  function refreshDownloadStatus() {
    window.despote.downloadStatus().then(setDownloadStatus)
  }

  function refreshFailedTracks() {
    window.despote.listFailedDownloads().then(setFailedTracks)
  }

  function refreshPlaylists() {
    window.despote.listPlaylists().then(setPlaylists)
  }

  function refreshPlaylistFailedTracks(playlistId: number) {
    window.despote
      .listPlaylistFailed(playlistId)
      .then((tracks) => setPlaylistFailedTracks((prev) => ({ ...prev, [playlistId]: tracks })))
  }

  const [libraryTracks, setLibraryTracks] = useState<LibraryTrack[]>([])
  const [currentTrackId, setCurrentTrackId] = useState<number | null>(null)
  const [queue, setQueue] = useState<LibraryTrack[]>([])
  const [librarySearch, setLibrarySearch] = useState('')
  const [librarySortBy, setLibrarySortBy] = useState<'added_at' | 'title' | 'artist' | 'album'>('added_at')
  const [librarySortDir, setLibrarySortDir] = useState<'asc' | 'desc'>('desc')

  function refreshLibraryTracks(search: string, sortBy: typeof librarySortBy, sortDir: typeof librarySortDir) {
    window.despote.getTracks({ search, sortBy, sortDir }).then(setLibraryTracks)
  }

  useEffect(() => {
    window.despote.getVersion().then(setElectronVersion)
    window.despote.dbHealth().then(setDbHealth).catch(() => setDbHealth('error'))
    window.despote.authStatus().then((s) => setConnected(s.connected))
    refreshDownloadStatus()
    refreshFailedTracks()
    refreshPlaylists()
    refreshLibraryTracks('', 'added_at', 'desc')

    const unsubProgress = window.despote.onDownloadProgress((progress) => {
      setDownloadingNow((prev) => {
        const next = { ...prev }
        if (progress.status === 'downloading') {
          next[progress.trackId] = { title: progress.title, artist: progress.artist }
        } else {
          delete next[progress.trackId]
        }
        return next
      })
      if (progress.status !== 'downloading') setLastProgress(progress)
      refreshDownloadStatus()
      if (progress.status === 'failed') refreshFailedTracks()
    })
    const unsubFinished = window.despote.onDownloadFinished(({ reason }) => {
      setFinishedReason(reason)
      setDownloadingNow({})
      refreshDownloadStatus()
      refreshFailedTracks()
    })
    const unsubPlaylistProgress = window.despote.onPlaylistProgress((progress) => {
      const { playlistId, title, artist } = progress
      setPlaylistDownloadingNow((prev) => {
        const list = prev[playlistId] ?? []
        if (progress.status === 'downloading') {
          return { ...prev, [playlistId]: [...list, { title, artist }] }
        }
        return {
          ...prev,
          [playlistId]: list.filter((t) => t.title !== title || t.artist !== artist),
        }
      })
      if (progress.status === 'copied' || progress.status === 'failed') {
        const finished = { title, artist, status: progress.status, error: progress.error, remaining: progress.remaining }
        setPlaylistProgress((prev) => ({ ...prev, [playlistId]: finished }))
        if (progress.status === 'failed') refreshPlaylistFailedTracks(playlistId)
      }
    })
    const unsubPlaylistFinished = window.despote.onPlaylistFinished(({ playlistId }) => {
      setPlaylistDownloadingNow((prev) => ({ ...prev, [playlistId]: [] }))
      refreshPlaylists()
      refreshPlaylistFailedTracks(playlistId)
    })

    return () => {
      unsubProgress()
      unsubFinished()
      unsubPlaylistProgress()
      unsubPlaylistFinished()
    }
  }, [])

  // Léger debounce : évite un appel IPC par frappe pendant la saisie de la
  // recherche (le tri seul déclenche un refresh immédiat, sans intérêt à
  // attendre puisqu'il ne change pas à chaque frappe).
  useEffect(() => {
    const timeout = setTimeout(() => {
      refreshLibraryTracks(librarySearch, librarySortBy, librarySortDir)
    }, 200)
    return () => clearTimeout(timeout)
  }, [librarySearch, librarySortBy, librarySortDir])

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

  async function handleRetryFailed() {
    await window.despote.retryFailedDownloads()
    refreshDownloadStatus()
    refreshFailedTracks()
  }

  async function handleDownloadPlaylist(playlistId: number) {
    setPlaylistFailedTracks((prev) => ({ ...prev, [playlistId]: [] }))
    await window.despote.downloadPlaylist(playlistId)
  }

  async function handlePausePlaylist(playlistId: number) {
    await window.despote.pausePlaylistDownload(playlistId)
  }

  async function handleCreatePlaylist() {
    if (!newPlaylistName.trim()) return
    await window.despote.createPlaylist(newPlaylistName)
    setNewPlaylistName('')
    refreshPlaylists()
  }

  async function handleConfirmRename(playlistId: number) {
    if (!renameValue.trim()) return
    await window.despote.renamePlaylist(playlistId, renameValue)
    setRenamingPlaylistId(null)
    refreshPlaylists()
  }

  async function handleDeletePlaylist(playlistId: number) {
    await window.despote.deletePlaylist(playlistId)
    if (selectedPlaylistId === playlistId) setSelectedPlaylistId(null)
    refreshPlaylists()
  }

  async function handleAddTrackToPlaylist(playlistId: number, trackId: number) {
    await window.despote.addTrackToPlaylist(playlistId, trackId)
    refreshPlaylists()
  }

  function addToQueue(track: LibraryTrack) {
    setQueue((q) => [...q, track])
  }

  function removeFromQueue(index: number) {
    setQueue((q) => q.filter((_, i) => i !== index))
  }

  function moveInQueue(index: number, direction: -1 | 1) {
    setQueue((q) => {
      const target = index + direction
      if (target < 0 || target >= q.length) return q
      const copy = [...q]
      ;[copy[index], copy[target]] = [copy[target], copy[index]]
      return copy
    })
  }

  function clearQueue() {
    setQueue([])
  }

  // Bouton ⏭ et fin de lecture naturelle : la file d'attente est prioritaire
  // sur la simple navigation dans la liste affichée (comportement attendu
  // d'une vraie file, type lecteur Spotify/Navidrome).
  function playNext() {
    if (queue.length > 0) {
      const [next, ...rest] = queue
      setQueue(rest)
      setCurrentTrackId(next.id)
      return
    }
    const downloaded = libraryTracks.filter((t) => t.filePath)
    const pos = downloaded.findIndex((t) => t.id === currentTrackId)
    const next = downloaded[pos + 1]
    if (next) setCurrentTrackId(next.id)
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
        <>
          <ul>
            <li>
              Téléchargés : {downloadStatus.downloadedTracks} / {downloadStatus.totalTracks}
            </li>
            <li>En attente : {downloadStatus.pending}</li>
            <li>Échecs définitifs : {downloadStatus.failed}</li>
          </ul>
          <ProgressBar
            percent={
              downloadStatus.totalTracks > 0
                ? (100 * downloadStatus.downloadedTracks) / downloadStatus.totalTracks
                : 0
            }
          />
        </>
      )}
      <button onClick={handleEnqueue}>Mettre en file les titres non téléchargés</button>{' '}
      {downloadStatus?.isDownloading ? (
        <button onClick={handleStopDownloads}>Mettre en pause (après le titre en cours)</button>
      ) : (
        <button onClick={handleStartDownloads}>Démarrer le téléchargement</button>
      )}{' '}
      <button onClick={handleOpenMusicFolder}>Ouvrir le dossier des musiques</button>{' '}
      {failedTracks.length > 0 && <button onClick={handleRetryFailed}>Réessayer les échecs ({failedTracks.length})</button>}
      {Object.values(downloadingNow).map((t, i) => (
        <p key={i} style={{ fontSize: '0.85em', margin: '0.2em 0' }}>
          <Spinner />
          {t.artist} — {t.title}
        </p>
      ))}
      {failedTracks.length > 0 && (
        <div
          style={{
            maxHeight: '6em',
            overflowY: 'auto',
            fontSize: '0.8em',
            border: '1px solid #444',
            borderRadius: 4,
            padding: '0.4em 0.6em',
            marginTop: '0.4em',
          }}
        >
          {failedTracks.map((f, i) => (
            <div key={i}>
              {f.artist} — {f.title} : {f.error}
            </div>
          ))}
        </div>
      )}
      {lastProgress && (
        <p>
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

      <h2>Playlists — dossiers dédiés</h2>
      <p>
        Télécharge une playlist (ou les titres likés) indépendamment du reste : les titres déjà en
        bibliothèque sont simplement copiés (pas retéléchargés) dans un dossier dédié.
      </p>
      <select
        value={selectedPlaylistId ?? ''}
        onChange={(e) => setSelectedPlaylistId(e.target.value ? Number(e.target.value) : null)}
      >
        <option value="">Choisir une playlist...</option>
        {playlists.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name} ({p.downloadedCount}/{p.trackCount})
          </option>
        ))}
      </select>{' '}
      <button
        onClick={() => selectedPlaylistId !== null && handleDownloadPlaylist(selectedPlaylistId)}
        disabled={selectedPlaylistId === null}
      >
        Télécharger
      </button>{' '}
      {selectedPlaylistId !== null && (
        <button onClick={() => handlePausePlaylist(selectedPlaylistId)}>Mettre en pause</button>
      )}
      {selectedPlaylistId !== null &&
        (() => {
          const playlist = playlists.find((p) => p.id === selectedPlaylistId)
          const progress = playlistProgress[selectedPlaylistId]
          const active = playlistDownloadingNow[selectedPlaylistId] ?? []
          const failures = playlistFailedTracks[selectedPlaylistId] ?? []
          if (!playlist) return null
          return (
            <>
              {active.map((t, i) => (
                <p key={i} style={{ fontSize: '0.85em', margin: '0.2em 0' }}>
                  <Spinner />
                  {t.artist} — {t.title}
                </p>
              ))}
              {progress && (
                <p style={{ fontSize: '0.85em' }}>
                  {progress.status === 'copied'
                    ? `✓ ${progress.artist} — ${progress.title}`
                    : `✗ ${progress.artist} — ${progress.title} (${progress.error})`}
                </p>
              )}
              <ProgressBar
                percent={
                  progress && playlist.trackCount > 0
                    ? (100 * (playlist.trackCount - progress.remaining)) / playlist.trackCount
                    : 0
                }
              />
              {failures.length > 0 && (
                <>
                  <button onClick={() => handleDownloadPlaylist(selectedPlaylistId)}>
                    Réessayer les échecs ({failures.length})
                  </button>
                  <div
                    style={{
                      maxHeight: '6em',
                      overflowY: 'auto',
                      fontSize: '0.8em',
                      border: '1px solid #444',
                      borderRadius: 4,
                      padding: '0.4em 0.6em',
                      marginTop: '0.4em',
                    }}
                  >
                    {failures.map((f, i) => (
                      <div key={i}>
                        {f.artist} — {f.title} : {f.error}
                      </div>
                    ))}
                  </div>
                </>
              )}
            </>
          )
        })()}

      <h2>Playlists locales — Étape 8</h2>
      <input
        type="text"
        placeholder="Nom de la nouvelle playlist"
        value={newPlaylistName}
        onChange={(e) => setNewPlaylistName(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && handleCreatePlaylist()}
      />{' '}
      <button onClick={handleCreatePlaylist} disabled={!newPlaylistName.trim()}>
        Créer
      </button>
      <ul style={{ fontSize: '0.85em' }}>
        {playlists
          .filter((p) => p.id !== 0)
          .map((p) => (
            <li key={p.id} style={{ margin: '0.2em 0' }}>
              {renamingPlaylistId === p.id ? (
                <>
                  <input
                    type="text"
                    value={renameValue}
                    onChange={(e) => setRenameValue(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && handleConfirmRename(p.id)}
                    autoFocus
                  />{' '}
                  <button onClick={() => handleConfirmRename(p.id)}>OK</button>{' '}
                  <button onClick={() => setRenamingPlaylistId(null)}>Annuler</button>
                </>
              ) : (
                <>
                  {p.name} ({p.trackCount} titres){' '}
                  <button
                    onClick={() => {
                      setRenamingPlaylistId(p.id)
                      setRenameValue(p.name)
                    }}
                  >
                    Renommer
                  </button>{' '}
                  <button onClick={() => handleDeletePlaylist(p.id)}>Supprimer</button>
                </>
              )}
            </li>
          ))}
      </ul>

      <h2>Lecteur — Étape 6</h2>
      <Player
        tracks={libraryTracks}
        currentTrackId={currentTrackId}
        onSelectTrack={setCurrentTrackId}
        onNext={playNext}
      />

      <h2>File d'attente — Étape 7</h2>
      {queue.length === 0 && <p style={{ opacity: 0.7, fontSize: '0.9em' }}>Vide — ajoute des titres depuis la bibliothèque.</p>}
      {queue.length > 0 && (
        <>
          <button onClick={clearQueue}>Vider la file</button>
          <ol style={{ fontSize: '0.85em', paddingLeft: '1.2em' }}>
            {queue.map((t, i) => (
              <li key={`${t.id}-${i}`} style={{ margin: '0.2em 0' }}>
                {t.artist} — {t.title}{' '}
                <button onClick={() => moveInQueue(i, -1)} disabled={i === 0} title="Monter">
                  ↑
                </button>{' '}
                <button onClick={() => moveInQueue(i, 1)} disabled={i === queue.length - 1} title="Descendre">
                  ↓
                </button>{' '}
                <button onClick={() => removeFromQueue(i)} title="Retirer">
                  ✕
                </button>
              </li>
            ))}
          </ol>
        </>
      )}

      <h2>Bibliothèque — Tous les titres</h2>
      <input
        type="text"
        placeholder="Rechercher un titre, artiste ou album..."
        value={librarySearch}
        onChange={(e) => setLibrarySearch(e.target.value)}
        style={{ width: '20em' }}
      />{' '}
      <select value={librarySortBy} onChange={(e) => setLibrarySortBy(e.target.value as typeof librarySortBy)}>
        <option value="added_at">Date d'ajout</option>
        <option value="title">Titre</option>
        <option value="artist">Artiste</option>
        <option value="album">Album</option>
      </select>{' '}
      <button onClick={() => setLibrarySortDir((d) => (d === 'asc' ? 'desc' : 'asc'))}>
        {librarySortDir === 'asc' ? '↑ Croissant' : '↓ Décroissant'}
      </button>
      <p style={{ fontSize: '0.85em', opacity: 0.8 }}>
        {libraryTracks.length} résultat{libraryTracks.length > 1 ? 's' : ''}
        {libraryTracks.length > 200 && ' (affichage limité aux 200 premiers — affine ta recherche pour le reste)'}
      </p>
      <div style={{ maxHeight: '24em', overflowY: 'auto', border: '1px solid #444', borderRadius: 4 }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.85em' }}>
          <thead>
            <tr style={{ position: 'sticky', top: 0, background: '#1a1a1a' }}>
              <th style={{ textAlign: 'left', padding: '0.3em 0.5em' }}>Titre</th>
              <th style={{ textAlign: 'left', padding: '0.3em 0.5em' }}>Artiste</th>
              <th style={{ textAlign: 'left', padding: '0.3em 0.5em' }}>Album</th>
              <th style={{ textAlign: 'right', padding: '0.3em 0.5em' }}>Durée</th>
              <th style={{ textAlign: 'center', padding: '0.3em 0.5em' }}>Téléchargé</th>
              <th style={{ padding: '0.3em 0.5em' }}></th>
            </tr>
          </thead>
          <tbody>
            {libraryTracks.slice(0, 200).map((t) => (
              <tr
                key={t.id}
                style={{ borderTop: '1px solid #333', background: t.id === currentTrackId ? '#1f2d24' : undefined }}
              >
                <td style={{ padding: '0.3em 0.5em' }}>{t.title}</td>
                <td style={{ padding: '0.3em 0.5em' }}>{t.artist}</td>
                <td style={{ padding: '0.3em 0.5em' }}>{t.album ?? '—'}</td>
                <td style={{ padding: '0.3em 0.5em', textAlign: 'right' }}>{formatDuration(t.duration)}</td>
                <td style={{ padding: '0.3em 0.5em', textAlign: 'center' }}>{t.downloaded ? '✓' : ''}</td>
                <td style={{ padding: '0.3em 0.5em' }}>
                  {t.downloaded && (
                    <>
                      <button onClick={() => setCurrentTrackId(t.id)} title="Lire">
                        ▶
                      </button>{' '}
                      <button onClick={() => addToQueue(t)} title="Ajouter à la file">
                        +
                      </button>{' '}
                    </>
                  )}
                  {playlists.filter((p) => p.id !== 0).length > 0 && (
                    <select
                      value=""
                      onChange={(e) => {
                        if (e.target.value) handleAddTrackToPlaylist(Number(e.target.value), t.id)
                      }}
                      title="Ajouter à une playlist"
                    >
                      <option value="">+ Playlist...</option>
                      {playlists
                        .filter((p) => p.id !== 0)
                        .map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                    </select>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
