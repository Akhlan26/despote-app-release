import { ProgressBar, Spinner } from '../components/Indicators'
import type { PlaylistInfo } from '../lib/types'

interface DownloadProgressInfo {
  title: string
  artist: string
  status: 'downloading' | 'completed' | 'failed'
  error?: string
}

interface PlaylistProgressInfo {
  title: string
  artist: string
  status: 'copied' | 'failed'
  error?: string
  remaining: number
}

interface FailedTrack {
  title: string
  artist: string
  error: string
}

interface SettingsViewProps {
  electronVersion: string | null
  dbHealth: { encrypted: boolean; tables: string[]; trackCount: number } | 'error' | null

  connected: boolean
  authError: string | null
  loggingIn: boolean
  onLogin: () => void
  onLogout: () => void

  importing: boolean
  importResult: {
    playlistsImported: number
    playlistsSkipped: { name: string; reason: string }[]
    totalTracksInLibrary: number
  } | null
  importError: string | null
  onImport: () => void

  downloadStatus: {
    pending: number
    failed: number
    totalTracks: number
    downloadedTracks: number
    isDownloading: boolean
  } | null
  lastProgress: DownloadProgressInfo | null
  finishedReason: string | null
  failedTracks: FailedTrack[]
  downloadingNow: Record<number, { title: string; artist: string }>
  onEnqueue: () => void
  onStartDownloads: () => void
  onStopDownloads: () => void
  onOpenMusicFolder: () => void
  onRetryFailed: () => void

  playlists: PlaylistInfo[]
  selectedPlaylistId: number | null
  onSelectPlaylistForDownload: (id: number | null) => void
  onDownloadPlaylist: (id: number) => void
  onPausePlaylist: (id: number) => void
  playlistProgress: Record<number, PlaylistProgressInfo>
  playlistDownloadingNow: Record<number, { title: string; artist: string }[]>
  playlistFailedTracks: Record<number, FailedTrack[]>

  newPlaylistName: string
  onNewPlaylistNameChange: (v: string) => void
  onCreatePlaylist: () => void
  renamingPlaylistId: number | null
  renameValue: string
  onRenameValueChange: (v: string) => void
  onStartRename: (id: number, currentName: string) => void
  onConfirmRename: (id: number) => void
  onCancelRename: () => void
  onDeletePlaylist: (id: number) => void
}

export default function SettingsView(props: SettingsViewProps) {
  const {
    electronVersion,
    dbHealth,
    connected,
    authError,
    loggingIn,
    onLogin,
    onLogout,
    importing,
    importResult,
    importError,
    onImport,
    downloadStatus,
    lastProgress,
    finishedReason,
    failedTracks,
    downloadingNow,
    onEnqueue,
    onStartDownloads,
    onStopDownloads,
    onOpenMusicFolder,
    onRetryFailed,
    playlists,
    selectedPlaylistId,
    onSelectPlaylistForDownload,
    onDownloadPlaylist,
    onPausePlaylist,
    playlistProgress,
    playlistDownloadingNow,
    playlistFailedTracks,
    newPlaylistName,
    onNewPlaylistNameChange,
    onCreatePlaylist,
    renamingPlaylistId,
    renameValue,
    onRenameValueChange,
    onStartRename,
    onConfirmRename,
    onCancelRename,
    onDeletePlaylist,
  } = props

  const selectedPlaylist = playlists.find((p) => p.id === selectedPlaylistId)
  const selectedProgress = selectedPlaylistId !== null ? playlistProgress[selectedPlaylistId] : undefined
  const selectedActive = selectedPlaylistId !== null ? playlistDownloadingNow[selectedPlaylistId] ?? [] : []
  const selectedFailures = selectedPlaylistId !== null ? playlistFailedTracks[selectedPlaylistId] ?? [] : []

  return (
    <>
      <h2>Compte &amp; bibliothèque</h2>
      <div className="card">
        <p className="small-text">
          Version app : {electronVersion ?? '...'}
          {dbHealth && dbHealth !== 'error' && ` — base chiffrée : ${dbHealth.encrypted ? 'oui' : 'non'} — ${dbHealth.trackCount} titres en base`}
          {dbHealth === 'error' && ' — erreur d\'ouverture de la base'}
        </p>

        <p>Spotify : {connected ? 'connecté' : 'non connecté'}</p>
        {connected ? (
          <button onClick={onLogout}>Se déconnecter</button>
        ) : (
          <button onClick={onLogin} disabled={loggingIn}>
            {loggingIn ? 'Connexion en cours (voir le navigateur)...' : 'Se connecter à Spotify'}
          </button>
        )}
        {authError && <p className="error-text">Erreur : {authError}</p>}

        {connected && (
          <>
            <div style={{ marginTop: '0.8em' }}>
              <button onClick={onImport} disabled={importing}>
                {importing ? 'Import en cours (peut prendre plusieurs minutes)...' : 'Importer playlists + titres likés'}
              </button>
            </div>
            {importResult && (
              <ul className="small-text">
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
            {importError && <p className="error-text">Erreur : {importError}</p>}
          </>
        )}
      </div>

      <h2>Téléchargement de la bibliothèque</h2>
      <div className="card">
        {downloadStatus && (
          <>
            <ul className="small-text">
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
        <button onClick={onEnqueue}>Mettre en file les titres non téléchargés</button>{' '}
        {downloadStatus?.isDownloading ? (
          <button onClick={onStopDownloads}>Mettre en pause (après le titre en cours)</button>
        ) : (
          <button onClick={onStartDownloads}>Démarrer le téléchargement</button>
        )}{' '}
        <button onClick={onOpenMusicFolder}>Ouvrir le dossier des musiques</button>{' '}
        {failedTracks.length > 0 && (
          <button onClick={onRetryFailed}>Réessayer les échecs ({failedTracks.length})</button>
        )}
        {Object.values(downloadingNow).map((t, i) => (
          <p key={i} className="small-text" style={{ margin: '0.3em 0' }}>
            <Spinner />
            {t.artist} — {t.title}
          </p>
        ))}
        {failedTracks.length > 0 && (
          <div className="scroll-box" style={{ marginTop: '0.4em' }}>
            {failedTracks.map((f, i) => (
              <div key={i}>
                {f.artist} — {f.title} : {f.error}
              </div>
            ))}
          </div>
        )}
        {lastProgress && (
          <p className="small-text">
            {lastProgress.status === 'completed' && `✓ ${lastProgress.artist} — ${lastProgress.title}`}
            {lastProgress.status === 'failed' &&
              `✗ ${lastProgress.artist} — ${lastProgress.title} (${lastProgress.error})`}
          </p>
        )}
        {finishedReason === 'circuit-breaker' && (
          <p className="error-text">
            Arrêté après plusieurs échecs consécutifs — vérifie ta connexion réseau puis relance.
          </p>
        )}
        {finishedReason === 'empty' && <p className="small-text">File d'attente terminée.</p>}
      </div>

      <h2>Playlists — dossiers dédiés</h2>
      <div className="card">
        <p className="small-text">
          Télécharge une playlist (ou les titres likés) indépendamment du reste : les titres déjà en
          bibliothèque sont simplement copiés (pas retéléchargés) dans un dossier dédié.
        </p>
        <select
          value={selectedPlaylistId ?? ''}
          onChange={(e) => onSelectPlaylistForDownload(e.target.value ? Number(e.target.value) : null)}
        >
          <option value="">Choisir une playlist...</option>
          {playlists.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name} ({p.downloadedCount}/{p.trackCount})
            </option>
          ))}
        </select>{' '}
        <button
          onClick={() => selectedPlaylistId !== null && onDownloadPlaylist(selectedPlaylistId)}
          disabled={selectedPlaylistId === null}
        >
          Télécharger
        </button>{' '}
        {selectedPlaylistId !== null && (
          <button onClick={() => onPausePlaylist(selectedPlaylistId)}>Mettre en pause</button>
        )}
        {selectedPlaylistId !== null && selectedPlaylist && (
          <>
            {selectedActive.map((t, i) => (
              <p key={i} className="small-text" style={{ margin: '0.3em 0' }}>
                <Spinner />
                {t.artist} — {t.title}
              </p>
            ))}
            {selectedProgress && (
              <p className="small-text">
                {selectedProgress.status === 'copied'
                  ? `✓ ${selectedProgress.artist} — ${selectedProgress.title}`
                  : `✗ ${selectedProgress.artist} — ${selectedProgress.title} (${selectedProgress.error})`}
              </p>
            )}
            <ProgressBar
              percent={
                selectedProgress && selectedPlaylist.trackCount > 0
                  ? (100 * (selectedPlaylist.trackCount - selectedProgress.remaining)) / selectedPlaylist.trackCount
                  : 0
              }
            />
            {selectedFailures.length > 0 && (
              <>
                <button onClick={() => onDownloadPlaylist(selectedPlaylistId)}>
                  Réessayer les échecs ({selectedFailures.length})
                </button>
                <div className="scroll-box" style={{ marginTop: '0.4em' }}>
                  {selectedFailures.map((f, i) => (
                    <div key={i}>
                      {f.artist} — {f.title} : {f.error}
                    </div>
                  ))}
                </div>
              </>
            )}
          </>
        )}
      </div>

      <h2>Playlists locales</h2>
      <div className="card">
        <input
          type="text"
          placeholder="Nom de la nouvelle playlist"
          value={newPlaylistName}
          onChange={(e) => onNewPlaylistNameChange(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && onCreatePlaylist()}
        />{' '}
        <button onClick={onCreatePlaylist} disabled={!newPlaylistName.trim()}>
          Créer
        </button>
        <ul className="small-text">
          {playlists
            .filter((p) => p.id !== 0)
            .map((p) => (
              <li key={p.id} style={{ margin: '0.3em 0' }}>
                {renamingPlaylistId === p.id ? (
                  <>
                    <input
                      type="text"
                      value={renameValue}
                      onChange={(e) => onRenameValueChange(e.target.value)}
                      onKeyDown={(e) => e.key === 'Enter' && onConfirmRename(p.id)}
                      autoFocus
                    />{' '}
                    <button onClick={() => onConfirmRename(p.id)}>OK</button>{' '}
                    <button onClick={onCancelRename}>Annuler</button>
                  </>
                ) : (
                  <>
                    {p.name} ({p.trackCount} titres){' '}
                    <button onClick={() => onStartRename(p.id, p.name)}>Renommer</button>{' '}
                    <button onClick={() => onDeletePlaylist(p.id)}>Supprimer</button>
                  </>
                )}
              </li>
            ))}
        </ul>
      </div>
    </>
  )
}
