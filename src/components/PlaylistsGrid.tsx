import { useEffect, useRef, useState } from 'react'
import { CheckCircle2, CircleDashed, Download, ImageOff, ImagePlus, LayoutGrid, MoreVertical, Pause, Pencil, Plus, Trash2 } from 'lucide-react'
import type { PlaylistInfo } from '../lib/types'
import PlaylistCover from './PlaylistCover'

interface PlaylistsGridProps {
  playlists: PlaylistInfo[]
  onSelectPlaylist: (id: number) => void

  newPlaylistName: string
  onNewPlaylistNameChange: (v: string) => void
  onCreatePlaylist: () => void

  playlistDownloadingNow: Record<number, { title: string; artist: string }[]>
  onDownloadPlaylist: (id: number) => void
  onPausePlaylist: (id: number) => void

  renamingPlaylistId: number | null
  renameValue: string
  onRenameValueChange: (v: string) => void
  onStartRename: (id: number, currentName: string) => void
  onConfirmRename: (id: number) => void
  onCancelRename: () => void
  onDeletePlaylist: (id: number) => void

  onChangeCover: (id: number) => void
  onRemoveCover: (id: number) => void
}

function DownloadStatus({ trackCount, downloadedCount }: { trackCount: number; downloadedCount: number }) {
  if (trackCount === 0) return null
  if (downloadedCount === 0) {
    return (
      <span className="small-text playlist-dl-status">
        <CircleDashed size={14} /> Non téléchargée
      </span>
    )
  }
  if (downloadedCount === trackCount) {
    return (
      <span className="small-text playlist-dl-status downloaded">
        <CheckCircle2 size={14} /> Téléchargée
      </span>
    )
  }
  return (
    <span className="small-text playlist-dl-status">
      <Download size={14} /> {downloadedCount}/{trackCount}
    </span>
  )
}

// Menu "..." par carte (renommer/supprimer/pochette) : même logique
// d'ouverture/fermeture au clic extérieur que TrackMenu.tsx, dupliquée ici
// plutôt que partagée — actions différentes (pas de file d'attente/playlist
// cible pour une playlist elle-même), l'abstraction commune n'apporterait rien.
function PlaylistCardMenu({
  hasCustomCover,
  onRename,
  onDelete,
  onChangeCover,
  onRemoveCover,
}: {
  hasCustomCover: boolean
  onRename: () => void
  onDelete: () => void
  onChangeCover: () => void
  onRemoveCover: () => void
}) {
  const [open, setOpen] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    function handleClickOutside(e: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setOpen(false)
    }
    // Échap : cf. le même ajout dans TrackMenu.tsx (même limite — items
    // atteints par Tab, pas de fermeture clavier sans ça).
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', handleClickOutside)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('mousedown', handleClickOutside)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [open])

  function act(action: () => void) {
    action()
    setOpen(false)
  }

  return (
    <div ref={menuRef} className="menu-popover-wrap">
      <button onClick={() => setOpen((v) => !v)} title="Plus d'options" aria-haspopup="menu" aria-expanded={open}>
        <MoreVertical size={16} />
      </button>
      {open && (
        <div role="menu" className="card menu-popover">
          <button role="menuitem" onClick={() => act(onRename)} className="menu-popover-item">
            <Pencil size={14} /> <span className="menu-popover-item-label">Renommer</span>
          </button>
          <button role="menuitem" onClick={() => act(onChangeCover)} className="menu-popover-item">
            <ImagePlus size={14} /> <span className="menu-popover-item-label">Changer la pochette</span>
          </button>
          {hasCustomCover && (
            <button role="menuitem" onClick={() => act(onRemoveCover)} className="menu-popover-item">
              <ImageOff size={14} /> <span className="menu-popover-item-label">Retirer la pochette</span>
            </button>
          )}
          <button role="menuitem" onClick={() => act(onDelete)} className="menu-popover-item menu-popover-item-danger">
            <Trash2 size={14} /> <span className="menu-popover-item-label">Supprimer</span>
          </button>
        </div>
      )}
    </div>
  )
}

// Grille standard (étape 10) : remplace l'ancienne liste exhaustive de
// playlists dans la sidebar. Toutes les actions qui vivaient auparavant dans
// Réglages (créer, renommer, supprimer, télécharger) sont désormais
// directement ici, au plus près de la playlist concernée.
export default function PlaylistsGrid({
  playlists,
  onSelectPlaylist,
  newPlaylistName,
  onNewPlaylistNameChange,
  onCreatePlaylist,
  playlistDownloadingNow,
  onDownloadPlaylist,
  onPausePlaylist,
  renamingPlaylistId,
  renameValue,
  onRenameValueChange,
  onStartRename,
  onConfirmRename,
  onCancelRename,
  onDeletePlaylist,
  onChangeCover,
  onRemoveCover,
}: PlaylistsGridProps) {
  const realPlaylists = playlists.filter((p) => p.id !== 0)

  // Mosaïque de pochettes (PlaylistCover) : une sélection aléatoire par
  // playlist, demandée une seule fois par playlist tant que cette grille
  // reste montée (requestedIds), pas à chaque rafraîchissement de la liste
  // (renommer/supprimer une playlist ne doit pas faire "sauter" les
  // pochettes des autres) — une nouvelle sélection n'arrive qu'en rouvrant
  // la page (remontage du composant), comme demandé. Ignore les playlists
  // ayant déjà une pochette personnalisée : la mosaïque ne serait de toute
  // façon pas affichée pour elles, inutile de la demander.
  const [coverTrackIds, setCoverTrackIds] = useState<Record<number, number[]>>({})
  const requestedIds = useRef(new Set<number>())

  useEffect(() => {
    const missing = playlists
      .filter((p) => p.coverVersion === null)
      .map((p) => p.id)
      .filter((id) => !requestedIds.current.has(id))
    if (missing.length === 0) return
    missing.forEach((id) => requestedIds.current.add(id))
    Promise.all(
      missing.map((id) => window.despote.getPlaylistCoverTrackIds(id).then((ids) => [id, ids] as const)),
    ).then((entries) => {
      setCoverTrackIds((prev) => {
        const next = { ...prev }
        for (const [id, ids] of entries) next[id] = ids
        return next
      })
    })
  }, [playlists])

  return (
    <>
      <div className="playlist-create-bar card">
        <label htmlFor="playlist-create-name" className="sr-only">
          Nom de la nouvelle playlist
        </label>
        <input
          id="playlist-create-name"
          type="text"
          placeholder="Nom de la nouvelle playlist"
          value={newPlaylistName}
          onChange={(e) => onNewPlaylistNameChange(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && onCreatePlaylist()}
        />
        <button className="btn-primary" onClick={onCreatePlaylist} disabled={!newPlaylistName.trim()}>
          <Plus size={16} /> Créer une playlist
        </button>
      </div>

      <div className="playlists-grid">
        {realPlaylists.length === 0 && (
          <div className="empty-state">
            <LayoutGrid size={40} opacity={0.25} />
            <p className="small-text">Aucune playlist — importe depuis une source externe ou crée-en une ci-dessus.</p>
          </div>
        )}
        {realPlaylists.map((p) => {
          const isRenaming = renamingPlaylistId === p.id
          const isDownloading = (playlistDownloadingNow[p.id]?.length ?? 0) > 0

          return (
            <div key={p.id} className="card playlist-card">
              {isRenaming ? (
                <>
                  <PlaylistCover playlistId={p.id} coverVersion={p.coverVersion} trackIds={coverTrackIds[p.id] ?? []} />
                  <label htmlFor={`playlist-rename-${p.id}`} className="sr-only">
                    Renommer la playlist
                  </label>
                  <input
                    id={`playlist-rename-${p.id}`}
                    type="text"
                    value={renameValue}
                    onChange={(e) => onRenameValueChange(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && onConfirmRename(p.id)}
                    autoFocus
                  />
                  <div className="playlist-card-actions">
                    <button onClick={() => onConfirmRename(p.id)}>OK</button>
                    <button onClick={onCancelRename}>Annuler</button>
                  </div>
                </>
              ) : (
                <>
                  <button className="playlist-card-main" onClick={() => onSelectPlaylist(p.id)}>
                    <PlaylistCover playlistId={p.id} coverVersion={p.coverVersion} trackIds={coverTrackIds[p.id] ?? []} />
                    <p className="playlist-card-name">{p.name}</p>
                    <DownloadStatus trackCount={p.trackCount} downloadedCount={p.downloadedCount} />
                  </button>
                  <div className="playlist-card-actions">
                    <button
                      onClick={() => (isDownloading ? onPausePlaylist(p.id) : onDownloadPlaylist(p.id))}
                      title={isDownloading ? 'Mettre en pause' : 'Télécharger'}
                    >
                      {isDownloading ? <Pause size={16} /> : <Download size={16} />}
                    </button>
                    <PlaylistCardMenu
                      hasCustomCover={p.coverVersion !== null}
                      onRename={() => onStartRename(p.id, p.name)}
                      onDelete={() => onDeletePlaylist(p.id)}
                      onChangeCover={() => onChangeCover(p.id)}
                      onRemoveCover={() => onRemoveCover(p.id)}
                    />
                  </div>
                </>
              )}
            </div>
          )
        })}
      </div>
    </>
  )
}
