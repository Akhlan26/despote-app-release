import type { PlaylistInfo } from '../lib/types'

export type ViewMode = 'library' | 'playlist' | 'settings'

interface SidebarProps {
  playlists: PlaylistInfo[]
  viewMode: ViewMode
  viewPlaylistId: number | null
  onSelectLibrary: () => void
  onSelectPlaylist: (id: number) => void
  onSelectSettings: () => void
}

export default function Sidebar({
  playlists,
  viewMode,
  viewPlaylistId,
  onSelectLibrary,
  onSelectPlaylist,
  onSelectSettings,
}: SidebarProps) {
  const liked = playlists.find((p) => p.id === 0)
  const realPlaylists = playlists.filter((p) => p.id !== 0)

  return (
    <nav className="sidebar">
      <h1>Déspote Hi-Fi</h1>

      <div className="sidebar-section">
        <button
          className={`sidebar-item${viewMode === 'library' ? ' active' : ''}`}
          onClick={onSelectLibrary}
        >
          Tous les titres
        </button>
        {liked && (
          <button
            className={`sidebar-item${viewMode === 'playlist' && viewPlaylistId === 0 ? ' active' : ''}`}
            onClick={() => onSelectPlaylist(0)}
          >
            Titres likés
          </button>
        )}
      </div>

      {realPlaylists.length > 0 && (
        <div className="sidebar-section">
          <p className="sidebar-section-title">Playlists</p>
          {realPlaylists.map((p) => (
            <button
              key={p.id}
              className={`sidebar-item${viewMode === 'playlist' && viewPlaylistId === p.id ? ' active' : ''}`}
              onClick={() => onSelectPlaylist(p.id)}
              title={p.name}
            >
              {p.name}
            </button>
          ))}
        </div>
      )}

      <div className="sidebar-section" style={{ marginTop: 'auto' }}>
        <button
          className={`sidebar-item${viewMode === 'settings' ? ' active' : ''}`}
          onClick={onSelectSettings}
        >
          Réglages
        </button>
      </div>
    </nav>
  )
}
