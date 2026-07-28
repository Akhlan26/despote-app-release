import { useEffect, useState } from 'react'
import { ArrowLeft, CheckCircle2, Download, ImageOff, ImagePlus, Pause, Pencil, Trash2, XCircle } from 'lucide-react'
import { ProgressBar, Spinner } from '../components/Indicators'
import PlaylistCover from '../components/PlaylistCover'
import TrackTable from '../components/TrackTable'
import { formatDuration } from '../lib/format'
import type { LibraryTrack, PlaylistInfo, PlaylistOption } from '../lib/types'

interface PlaylistProgressInfo {
  title: string
  artist: string
  status: 'copied' | 'failed' | 'up-to-date'
  error?: string
  remaining: number
}

interface FailedTrack {
  title: string
  artist: string
  error: string
}

interface PlaylistViewProps {
  playlistInfo: PlaylistInfo
  // false pour "Titres likés" (id 0) : pas une vraie playlist en base, donc
  // ni renommable ni supprimable — seul le téléchargement s'applique.
  canManage: boolean
  // Retour vers la grille des playlists. Absent pour "Titres likés" (id 0),
  // atteint depuis la sidebar, pas depuis la grille.
  onBack?: () => void
  tracks: LibraryTrack[]
  currentTrackId: number | null
  isPlaying: boolean
  playlists: PlaylistOption[]
  onPlay: (trackId: number) => void
  onTogglePlay: () => void
  onAddToQueue: (track: LibraryTrack) => void
  onAddToPlaylist: (playlistId: number, trackId: number) => void
  onRemoveFromPlaylist?: (trackId: number) => void
  onDownloadTrack: (trackId: number) => void
  onDeleteTrack: (trackId: number) => void
  onOpenArtist: (artistId: number, artistName: string) => void
  onOpenAlbum: (albumId: number, albumName: string) => void

  isDownloading: boolean
  downloadingNow: { title: string; artist: string }[]
  progress?: PlaylistProgressInfo
  errorMessage?: string
  failures: FailedTrack[]
  onDownload: () => void
  onPause: () => void

  isRenaming: boolean
  renameValue: string
  onRenameValueChange: (v: string) => void
  onStartRename: () => void
  onConfirmRename: () => void
  onCancelRename: () => void
  onDelete: () => void

  onChangeCover: () => void
  onRemoveCover: () => void
}

// Vue d'une playlist ouverte (ou des titres likés) : header avec nom/actions
// + suivi du téléchargement + liste des titres. Toutes les actions qui
// vivaient auparavant dans Réglages ("Playlists — dossiers dédiés" et une
// partie de "Playlists locales") sont ici, au plus près de la playlist
// réellement affichée — plus besoin de sélectionner la playlist dans un menu
// déroulant séparé, App.tsx connaît déjà celle qu'on regarde (viewPlaylistId).
export default function PlaylistView({
  playlistInfo,
  canManage,
  onBack,
  tracks,
  currentTrackId,
  isPlaying,
  playlists,
  onPlay,
  onTogglePlay,
  onAddToQueue,
  onAddToPlaylist,
  onRemoveFromPlaylist,
  onDownloadTrack,
  onDeleteTrack,
  onOpenArtist,
  onOpenAlbum,
  isDownloading,
  downloadingNow,
  progress,
  errorMessage,
  failures,
  onDownload,
  onPause,
  isRenaming,
  renameValue,
  onRenameValueChange,
  onStartRename,
  onConfirmRename,
  onCancelRename,
  onDelete,
  onChangeCover,
  onRemoveCover,
}: PlaylistViewProps) {
  // Échantillon pour la mosaïque de repli (PlaylistCover), propre à cette vue
  // — inutile de le demander si une pochette personnalisée est déjà définie
  // (elle prime de toute façon). Une seule playlist ici, contrairement à
  // PlaylistsGrid : pas besoin du dédoublonnage par lot fait là-bas.
  const [coverTrackIds, setCoverTrackIds] = useState<number[]>([])
  useEffect(() => {
    if (playlistInfo.coverVersion !== null) return
    let cancelled = false
    window.despote.getPlaylistCoverTrackIds(playlistInfo.id).then((ids) => {
      if (!cancelled) setCoverTrackIds(ids)
    })
    return () => {
      cancelled = true
    }
  }, [playlistInfo.id, playlistInfo.coverVersion])

  // Reflète l'état persisté (downloadedCount/trackCount) par défaut — pas
  // seulement la progression de la session en cours (`progress.remaining`
  // n'existe qu'une fois qu'un téléchargement a réellement tourné depuis
  // l'ouverture de l'app) : sans ce repli, la barre affichait 0% pour une
  // playlist déjà entièrement téléchargée lors d'une session précédente.
  const percent =
    playlistInfo.trackCount > 0
      ? progress
        ? (100 * (playlistInfo.trackCount - progress.remaining)) / playlistInfo.trackCount
        : (100 * playlistInfo.downloadedCount) / playlistInfo.trackCount
      : 0

  const totalSeconds = tracks.reduce((acc, t) => acc + (t.duration ?? 0), 0)

  return (
    <>
      {onBack && (
        <button className="view-back" onClick={onBack}>
          <ArrowLeft size={16} /> Playlists
        </button>
      )}
      <div className="playlist-hero">
        {canManage && (
          <div className="playlist-hero-cover">
            <PlaylistCover playlistId={playlistInfo.id} coverVersion={playlistInfo.coverVersion} trackIds={coverTrackIds} />
          </div>
        )}

        <div className="playlist-hero-body">
          {isRenaming ? (
            <div className="playlist-view-rename-row">
              <label htmlFor="playlist-view-rename" className="sr-only">
                Renommer la playlist
              </label>
              <input
                id="playlist-view-rename"
                type="text"
                value={renameValue}
                onChange={(e) => onRenameValueChange(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && onConfirmRename()}
                autoFocus
              />
              <button onClick={onConfirmRename}>OK</button>
              <button onClick={onCancelRename}>Annuler</button>
            </div>
          ) : (
            <h2 className="playlist-hero-title">{playlistInfo.name}</h2>
          )}
          <p className="small-text">
            {tracks.length} titre{tracks.length > 1 ? 's' : ''} • {formatDuration(totalSeconds)}
          </p>

          <div className="playlist-hero-actions">
            {isDownloading ? (
              <button onClick={onPause}>
                <Pause size={16} /> Mettre en pause
              </button>
            ) : (
              <button className="btn-primary" onClick={onDownload}>
                <Download size={16} /> Télécharger
              </button>
            )}
            {canManage && !isRenaming && (
              <>
                <button onClick={onStartRename} title="Renommer">
                  <Pencil size={14} />
                </button>
                <button onClick={onChangeCover} title="Changer la pochette">
                  <ImagePlus size={14} />
                </button>
                {playlistInfo.coverVersion !== null && (
                  <button onClick={onRemoveCover} title="Retirer la pochette">
                    <ImageOff size={14} />
                  </button>
                )}
              </>
            )}
            {canManage && (
              <button onClick={onDelete} title="Supprimer la playlist">
                <Trash2 size={16} />
              </button>
            )}
          </div>
        </div>
      </div>

      {playlistInfo.trackCount > 0 && <ProgressBar percent={percent} label={`${Math.round(percent)}%`} />}

      {errorMessage && (
        <p className="error-text">
          Le téléchargement s'est arrêté à cause d'une erreur inattendue : {errorMessage}
        </p>
      )}

      {(downloadingNow.length > 0 || progress) && (
        <div className="playlist-view-status">
          {downloadingNow.map((t, i) => (
            <p key={i} className="small-text">
              <Spinner />
              {t.artist} — {t.title}
            </p>
          ))}

          {progress && (
            <p className="small-text">
              {progress.status === 'up-to-date' ? (
                <>
                  <CheckCircle2 size={14} /> Dossier playlist à jour
                </>
              ) : progress.status === 'copied' ? (
                <>
                  <CheckCircle2 size={14} /> {progress.artist} — {progress.title}
                </>
              ) : (
                <>
                  <XCircle size={14} /> {progress.artist} — {progress.title} ({progress.error})
                </>
              )}
            </p>
          )}
        </div>
      )}

      {failures.length > 0 && (
        <>
          <button onClick={onDownload}>Réessayer les échecs ({failures.length})</button>
          <div className="scroll-box playlist-view-failures-box">
            {failures.map((f, i) => (
              <div key={i}>
                {f.artist} — {f.title} : {f.error}
              </div>
            ))}
          </div>
        </>
      )}

      <TrackTable
        tracks={tracks}
        currentTrackId={currentTrackId}
        isPlaying={isPlaying}
        playlists={playlists}
        onPlay={onPlay}
        onTogglePlay={onTogglePlay}
        onAddToQueue={onAddToQueue}
        onAddToPlaylist={onAddToPlaylist}
        onRemoveFromPlaylist={onRemoveFromPlaylist}
        onDownloadTrack={onDownloadTrack}
        onDeleteTrack={onDeleteTrack}
        onOpenArtist={onOpenArtist}
        onOpenAlbum={onOpenAlbum}
      />
    </>
  )
}
