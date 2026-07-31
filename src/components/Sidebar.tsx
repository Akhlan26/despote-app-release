import { Heart, LayoutGrid, Mic2, Music, PanelLeftClose, PanelLeftOpen, Settings, Trophy } from 'lucide-react'

// 'duplicates' : vue de gestion des doublons, atteinte depuis Réglages (pas
// d'entrée de sidebar dédiée), mais reste un viewMode à part entière côté App.
// 'album' (module 04) : atteint en cliquant un nom d'album déjà affiché
// (TrackTable) ou depuis 'artist'/'artists-grid', jamais depuis la sidebar
// directement — pas de grille "Albums" dédiée, contrairement à 'artist' qui
// a désormais sa propre entrée ("Artistes", sous "Playlists").
export type ViewMode =
  | 'library'
  | 'playlist'
  | 'playlists-grid'
  | 'artists-grid'
  | 'duplicates'
  | 'settings'
  | 'artist'
  | 'album'
  | 'achievements'

interface SidebarProps {
  viewMode: ViewMode
  viewPlaylistId: number | null
  collapsed: boolean
  onToggleCollapse: () => void
  onSelectLibrary: () => void
  onSelectLiked: () => void
  onSelectPlaylistsGrid: () => void
  onSelectArtistsGrid: () => void
  onSelectSettings: () => void
  onSelectAchievements: () => void
}

// Sidebar présentationnelle pilotée par le state `viewMode` d'App.tsx — pas de
// routeur (l'app est mono-fenêtre, la navigation est un simple changement
// d'état). Un seul bouton "Playlists" mène à la grille dédiée (PlaylistsGrid)
// au lieu de lister chaque playlist ici, ce qui grossissait sans limite avec
// la bibliothèque de l'utilisateur.
export default function Sidebar({
  viewMode,
  viewPlaylistId,
  collapsed,
  onToggleCollapse,
  onSelectLibrary,
  onSelectLiked,
  onSelectPlaylistsGrid,
  onSelectArtistsGrid,
  onSelectSettings,
  onSelectAchievements,
}: SidebarProps) {
  return (
    <nav className={`sidebar${collapsed ? ' collapsed' : ''}`}>
      <div className="sidebar-header">
        {!collapsed && (
          <>
            <img src="/icons/icon.png" alt="" className="sidebar-logo-img" width={32} height={32} />
            <h1 className="sidebar-logo">Déspote Hi-Fi</h1>
          </>
        )}
        <button
          onClick={onToggleCollapse}
          title={collapsed ? 'Déplier le menu' : 'Replier le menu'}
          className="sidebar-collapse-btn"
        >
          {collapsed ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}
        </button>
      </div>

      <div className="sidebar-section">
        <button
          className={`sidebar-item${viewMode === 'library' ? ' active' : ''}`}
          onClick={onSelectLibrary}
          title="Tous les titres"
        >
          <Music size={18} /> {!collapsed && 'Tous les titres'}
        </button>
        <button
          className={`sidebar-item${viewMode === 'playlist' && viewPlaylistId === 0 ? ' active' : ''}`}
          onClick={onSelectLiked}
          title="Titres likés"
        >
          <Heart size={18} /> {!collapsed && 'Titres likés'}
        </button>
        <button
          className={`sidebar-item${viewMode === 'playlists-grid' || (viewMode === 'playlist' && viewPlaylistId !== 0) ? ' active' : ''}`}
          onClick={onSelectPlaylistsGrid}
          title="Playlists"
        >
          <LayoutGrid size={18} /> {!collapsed && 'Playlists'}
        </button>
        <button
          className={`sidebar-item${viewMode === 'artists-grid' || viewMode === 'artist' ? ' active' : ''}`}
          onClick={onSelectArtistsGrid}
          title="Artistes"
        >
          <Mic2 size={18} /> {!collapsed && 'Artistes'}
        </button>
      </div>

      <div className="sidebar-section" style={{ marginTop: 'auto' }}>
        <button
          className={`sidebar-item${viewMode === 'achievements' ? ' active' : ''}`}
          onClick={onSelectAchievements}
          title="Succès"
        >
          <Trophy size={18} /> {!collapsed && 'Succès'}
        </button>
        <button
          className={`sidebar-item${viewMode === 'settings' || viewMode === 'duplicates' ? ' active' : ''}`}
          onClick={onSelectSettings}
          title="Réglages"
        >
          <Settings size={18} /> {!collapsed && 'Réglages'}
        </button>
      </div>
    </nav>
  )
}
