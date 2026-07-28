import { useEffect, useRef, useState } from 'react'
import { Download, ListPlus, MoreVertical, Plus, Trash2 } from 'lucide-react'
import type { LibraryTrack, PlaylistOption } from '../lib/types'

interface TrackMenuProps {
  track: LibraryTrack
  playlists: PlaylistOption[]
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
// bouton discret (⋮, comme les "..." de Spotify) qui ouvre un petit menu avec
// toutes les actions sur un titre — moins de bruit visuel dans la liste.
export default function TrackMenu({
  track,
  playlists,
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
    <div ref={menuRef} style={{ position: 'relative', display: 'inline-block' }}>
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
        <div
          role="menu"
          className="card"
          style={{
            position: 'absolute',
            top: '100%',
            right: 0,
            zIndex: 10,
            minWidth: 170,
            padding: '0.4em',
            marginTop: '0.2em',
          }}
        >
          <button
            role="menuitem"
            onClick={() => {
              onAddToQueue(track)
              setOpen(false)
            }}
            style={{ display: 'flex', alignItems: 'center', gap: '0.5em', width: '100%', textAlign: 'left', border: 'none', background: 'none', padding: '0.3em 0.5em' }}
          >
            <Plus size={14} /> Ajouter à la file
          </button>

          {!track.downloaded && (
            <button
              role="menuitem"
              onClick={() => {
                onDownload()
                setOpen(false)
              }}
              style={{ display: 'flex', alignItems: 'center', gap: '0.5em', width: '100%', textAlign: 'left', border: 'none', background: 'none', padding: '0.3em 0.5em' }}
            >
              <Download size={14} /> Télécharger ce titre
            </button>
          )}

          {onRemoveFromPlaylist && (
            <button
              role="menuitem"
              onClick={() => {
                onRemoveFromPlaylist()
                setOpen(false)
              }}
              style={{ display: 'flex', alignItems: 'center', gap: '0.5em', width: '100%', textAlign: 'left', border: 'none', background: 'none', padding: '0.3em 0.5em' }}
            >
              <Trash2 size={14} /> Retirer de cette playlist
            </button>
          )}

          <button
            role="menuitem"
            onClick={() => {
              onDelete()
              setOpen(false)
            }}
            style={{ display: 'flex', alignItems: 'center', gap: '0.5em', width: '100%', textAlign: 'left', border: 'none', background: 'none', color: 'var(--danger)', padding: '0.3em 0.5em' }}
          >
            <Trash2 size={14} /> Supprimer ce titre
          </button>

          {realPlaylists.length > 0 && (
            <>
              <p className="small-text" style={{ margin: '0.4em 0.5em 0.2em', display: 'flex', alignItems: 'center', gap: '0.4em' }}>
                <ListPlus size={14} /> Ajouter à une playlist
              </p>
              <div style={{ maxHeight: '10em', overflowY: 'auto' }}>
                {realPlaylists.map((p) => (
                  <button
                    key={p.id}
                    role="menuitem"
                    onClick={() => {
                      onAddToPlaylist(p.id, track.id)
                      setOpen(false)
                    }}
                    style={{ display: 'block', width: '100%', textAlign: 'left', border: 'none', background: 'none', padding: '0.3em 0.5em', paddingLeft: '1.6em' }}
                  >
                    {p.name}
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
