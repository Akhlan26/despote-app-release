import { useEffect, useState } from 'react'
import Sidebar, { type ViewMode } from './components/Sidebar'
import TrackTable from './components/TrackTable'
import PlayerBar from './components/PlayerBar'
import QueuePanel from './components/QueuePanel'
import SettingsView from './views/SettingsView'
import type { LibraryTrack, PlaylistInfo } from './lib/types'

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

  const [playlists, setPlaylists] = useState<PlaylistInfo[]>([])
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
  const [queueOpen, setQueueOpen] = useState(false)
  const [librarySearch, setLibrarySearch] = useState('')
  const [librarySortBy, setLibrarySortBy] = useState<'added_at' | 'title' | 'artist' | 'album'>('added_at')
  const [librarySortDir, setLibrarySortDir] = useState<'asc' | 'desc'>('desc')

  const [viewMode, setViewMode] = useState<ViewMode>('library')
  const [viewPlaylistId, setViewPlaylistId] = useState<number | null>(null)
  const [playlistViewTracks, setPlaylistViewTracks] = useState<LibraryTrack[]>([])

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

  // Contenu d'une playlist (ou des titres likés) affiché dans la vue
  // principale quand on clique dessus dans la sidebar — distinct de la
  // sélection utilisée pour le téléchargement vers un dossier (Réglages).
  useEffect(() => {
    if (viewMode === 'playlist' && viewPlaylistId !== null) {
      window.despote.getPlaylistTrackList(viewPlaylistId).then(setPlaylistViewTracks)
    }
  }, [viewMode, viewPlaylistId])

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
      refreshPlaylists()
      refreshLibraryTracks(librarySearch, librarySortBy, librarySortDir)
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
    if (viewMode === 'playlist' && viewPlaylistId === playlistId) setViewMode('library')
    refreshPlaylists()
  }

  async function handleAddTrackToPlaylist(playlistId: number, trackId: number) {
    await window.despote.addTrackToPlaylist(playlistId, trackId)
    refreshPlaylists()
    if (viewMode === 'playlist' && viewPlaylistId === playlistId) {
      window.despote.getPlaylistTrackList(playlistId).then(setPlaylistViewTracks)
    }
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

  const activePlaylistName = playlists.find((p) => p.id === viewPlaylistId)?.name ?? ''

  return (
    <div className="app-shell">
      <Sidebar
        playlists={playlists}
        viewMode={viewMode}
        viewPlaylistId={viewPlaylistId}
        onSelectLibrary={() => setViewMode('library')}
        onSelectPlaylist={(id) => {
          setViewMode('playlist')
          setViewPlaylistId(id)
        }}
        onSelectSettings={() => setViewMode('settings')}
      />

      <main className="main-content">
        {viewMode === 'library' && (
          <>
            <h2>Tous les titres</h2>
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
            <p className="small-text">
              {libraryTracks.length} résultat{libraryTracks.length > 1 ? 's' : ''}
              {libraryTracks.length > 200 && ' (affichage limité aux 200 premiers — affine ta recherche pour le reste)'}
            </p>
            <TrackTable
              tracks={libraryTracks.slice(0, 200)}
              currentTrackId={currentTrackId}
              playlists={playlists}
              onPlay={setCurrentTrackId}
              onAddToQueue={addToQueue}
              onAddToPlaylist={handleAddTrackToPlaylist}
            />
          </>
        )}

        {viewMode === 'playlist' && viewPlaylistId !== null && (
          <>
            <h2>{activePlaylistName}</h2>
            <p className="small-text">
              {playlistViewTracks.length} titre{playlistViewTracks.length > 1 ? 's' : ''}
            </p>
            <TrackTable
              tracks={playlistViewTracks}
              currentTrackId={currentTrackId}
              playlists={playlists}
              onPlay={setCurrentTrackId}
              onAddToQueue={addToQueue}
              onAddToPlaylist={handleAddTrackToPlaylist}
            />
          </>
        )}

        {viewMode === 'settings' && (
          <SettingsView
            electronVersion={electronVersion}
            dbHealth={dbHealth}
            connected={connected}
            authError={authError}
            loggingIn={loggingIn}
            onLogin={handleLogin}
            onLogout={handleLogout}
            importing={importing}
            importResult={importResult}
            importError={importError}
            onImport={handleImport}
            downloadStatus={downloadStatus}
            lastProgress={lastProgress}
            finishedReason={finishedReason}
            failedTracks={failedTracks}
            downloadingNow={downloadingNow}
            onEnqueue={handleEnqueue}
            onStartDownloads={handleStartDownloads}
            onStopDownloads={handleStopDownloads}
            onOpenMusicFolder={handleOpenMusicFolder}
            onRetryFailed={handleRetryFailed}
            playlists={playlists}
            selectedPlaylistId={selectedPlaylistId}
            onSelectPlaylistForDownload={setSelectedPlaylistId}
            onDownloadPlaylist={handleDownloadPlaylist}
            onPausePlaylist={handlePausePlaylist}
            playlistProgress={playlistProgress}
            playlistDownloadingNow={playlistDownloadingNow}
            playlistFailedTracks={playlistFailedTracks}
            newPlaylistName={newPlaylistName}
            onNewPlaylistNameChange={setNewPlaylistName}
            onCreatePlaylist={handleCreatePlaylist}
            renamingPlaylistId={renamingPlaylistId}
            renameValue={renameValue}
            onRenameValueChange={setRenameValue}
            onStartRename={(id, name) => {
              setRenamingPlaylistId(id)
              setRenameValue(name)
            }}
            onConfirmRename={handleConfirmRename}
            onCancelRename={() => setRenamingPlaylistId(null)}
            onDeletePlaylist={handleDeletePlaylist}
          />
        )}
      </main>

      <div className="player-bar" style={{ position: 'relative', display: 'flex', alignItems: 'center', gap: '1rem' }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <PlayerBar
            tracks={libraryTracks}
            currentTrackId={currentTrackId}
            onSelectTrack={setCurrentTrackId}
            onNext={playNext}
          />
        </div>
        <button onClick={() => setQueueOpen((v) => !v)}>File{queue.length > 0 ? ` (${queue.length})` : ''}</button>
        {queueOpen && (
          <div style={{ position: 'absolute', bottom: '100%', right: '1rem', marginBottom: '0.5em' }}>
            <QueuePanel queue={queue} onClear={clearQueue} onMove={moveInQueue} onRemove={removeFromQueue} />
          </div>
        )}
      </div>
    </div>
  )
}
