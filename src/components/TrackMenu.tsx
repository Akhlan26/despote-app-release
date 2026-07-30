import { useEffect, useRef, useState } from 'react'
import { Download, ListPlus, MoreVertical, Plus, Trash2 } from 'lucide-react'
import type { LibraryTrack, PlaylistOption } from '../lib/types'

interface TrackMenuProps {
  track: LibraryTrack
  playlists: PlaylistOption[]
  spotifyEnabled: boolean
  onAddToQueue: (track: LibraryTrack) => void
  onAddToPlaylist: (playlistId: number, trackId: number) => void
  // Présent uniquement quand on parcourt une playlist précise (pas la
  // bibliothèque générale ni "Tous les titres") — retirer n'a de sens que là.
  onRemoveFromPlaylist?: () => void
  // Téléchargement d'un seul titre (prioritaire dans la queue, cf.
  // App.tsx::handleDownloadTrack) — masqué si déjà téléchargé, rien à faire.
  onDownload: () => void
  // Suppression définitive du titre (fichier + ligne SQL, cf.
  // electron/library/tracks.ts::deleteTrack) — distinct de
  // onRemoveFromPlaylist, qui ne retire qu'un lien playlist_tracks.
  onDelete: () => void
}

// Remplace l'ancien menu déroulant "+ Playlist..." toujours visible par un
// bouton discret (⋮, comme les "..." de le fournisseur) qui ouvre un petit menu avec
// toutes les actions sur un titre — moins de bruit visuel dans la liste.
export default function TrackMenu({
  track,
  playlists,
  spotifyEnabled,
  onAddToQueue,
  onAddToPlaylist,
  onRemoveFromPlaylist,
  onDownload,
  onDelete,
}: TrackMenuProps) {
  const [open, setOpen] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)
  const realPlaylists = playlists.filter((p) => p.id !== 0)

  useEffect(() => {
    if (!open) return
    function handleClickOutside(e: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setOpen(false)
    }
    // Échap : seule façon de fermer le menu au clavier (les items sont des
    // <button> normaux atteints par Tab, pas de navigation flèches façon
    // menu ARIA complet — sans Échap, un utilisateur clavier n'a aucun moyen
    // de le refermer sans la souris).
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

  return (
    <div ref={menuRef} className="menu-popover-wrap">
      <button
        className="track-row-icon-btn"
        onClick={() => setOpen((v) => !v)}
        title="Plus d'options"
        aria-haspopup="menu"
        aria-expanded={open}
      >
        <MoreVertical size={16} />
      </button>

      {open && (
        <div role="menu" className="card menu-popover">
          <button
            role="menuitem"
            className="menu-popover-item"
            onClick={() => {
              onAddToQueue(track)
              setOpen(false)
            }}
          >
            <Plus size={14} /> <span className="menu-popover-item-label">Ajouter à la file</span>
          </button>

          {spotifyEnabled && !track.downloaded && (
            <button
              role="menuitem"
              className="menu-popover-item"
              onClick={() => {
                onDownload()
                setOpen(false)
              }}
            >
              <Download size={14} /> <span className="menu-popover-item-label">Télécharger ce titre</span>
            </button>
          )}

          {onRemoveFromPlaylist && (
            <button
              role="menuitem"
              className="menu-popover-item"
              onClick={() => {
                onRemoveFromPlaylist()
                setOpen(false)
              }}
            >
              <Trash2 size={14} /> <span className="menu-popover-item-label">Retirer de cette playlist</span>
            </button>
          )}

          <button
            role="menuitem"
            className="menu-popover-item menu-popover-item-danger"
            onClick={() => {
              onDelete()
              setOpen(false)
            }}
          >
            <Trash2 size={14} /> <span className="menu-popover-item-label">Supprimer ce titre</span>
          </button>

          {realPlaylists.length > 0 && (
            <>
              <hr className="menu-popover-divider" />
              <p
                className="sidebar-section-title"
                style={{ margin: '0 0.6em 0.3em', display: 'flex', alignItems: 'center', gap: '0.35em' }}
              >
                <ListPlus size={12} /> Ajouter à une playlist
              </p>
              <div className="menu-popover-scroll">
                {realPlaylists.map((p) => (
                  <button
                    key={p.id}
                    role="menuitem"
                    className="menu-popover-item"
                    title={p.name}
                    onClick={() => {
                      onAddToPlaylist(p.id, track.id)
                      setOpen(false)
                    }}
                  >
                    <span className="menu-popover-item-label">{p.name}</span>
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  )
}
