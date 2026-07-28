import { useEffect, useState } from 'react'
import { Mic2 } from 'lucide-react'
import { Spinner } from './Indicators'
import { formatIpcError } from '../lib/format'
import type { ArtistSummary } from '../../electron/library/artistAlbum'

interface ArtistsGridProps {
  onSelectArtist: (id: number, name: string) => void
}

type LoadState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; artists: ArtistSummary[] }

// Grille façon PlaylistsGrid (étape 10) pour parcourir les artistes de la
// bibliothèque (module 04). Se recharge elle-même à chaque montage (comme
// ArtistView/AlbumView) — lecture SQL locale, pas d'appel réseau ni de cache à
// invalider, donc pas besoin d'un état partagé dans App.tsx comme `playlists`.
// Pas de pochette (une mosaïque façon PlaylistCover coûterait un appel IPC par
// artiste affiché ici, contrairement à une seule playlist ouverte) : un simple
// avatar générique suffit pour une page de navigation.
export default function ArtistsGrid({ onSelectArtist }: ArtistsGridProps) {
  const [state, setState] = useState<LoadState>({ status: 'loading' })

  useEffect(() => {
    window.despote
      .listArtists()
      .then((artists) => setState({ status: 'ready', artists }))
      .catch((err) => setState({ status: 'error', message: formatIpcError(err) }))
  }, [])

  if (state.status === 'loading') {
    return (
      <div className="empty-state">
        <Spinner />
        <p className="small-text">Chargement des artistes...</p>
      </div>
    )
  }

  if (state.status === 'error') {
    return <p className="error-text">Erreur : {state.message}</p>
  }

  return (
    <div className="playlists-grid">
      {state.artists.length === 0 && (
        <div className="empty-state">
          <Mic2 size={40} opacity={0.25} />
          <p className="small-text">Aucun artiste — importe ta bibliothèque depuis Spotify ou une source.</p>
        </div>
      )}
      {state.artists.map((a) => (
        <div key={a.id} className="card playlist-card">
          <button className="playlist-card-main" onClick={() => onSelectArtist(a.id, a.name)}>
            <div className="cover-art playlist-cover-placeholder">
              <Mic2 size={36} />
            </div>
            <p className="playlist-card-name">{a.name}</p>
            <span className="small-text">
              {a.trackCount} titre{a.trackCount > 1 ? 's' : ''} • {a.downloadedCount} téléchargé
              {a.downloadedCount > 1 ? 's' : ''}
            </span>
          </button>
        </div>
      ))}
    </div>
  )
}
