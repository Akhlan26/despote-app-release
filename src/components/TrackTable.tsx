import { formatDuration } from '../lib/format'
import type { LibraryTrack, PlaylistInfo } from '../lib/types'

interface TrackTableProps {
  tracks: LibraryTrack[]
  currentTrackId: number | null
  playlists: PlaylistInfo[]
  onPlay: (trackId: number) => void
  onAddToQueue: (track: LibraryTrack) => void
  onAddToPlaylist: (playlistId: number, trackId: number) => void
}

// Réutilisé par la vue "Tous les titres" et par la vue d'une playlist (ou des
// titres likés) : même rendu, seule la source des données change côté appelant.
export default function TrackTable({
  tracks,
  currentTrackId,
  playlists,
  onPlay,
  onAddToQueue,
  onAddToPlaylist,
}: TrackTableProps) {
  const realPlaylists = playlists.filter((p) => p.id !== 0)

  return (
    <table className="track-table">
      <thead>
        <tr>
          <th>Titre</th>
          <th>Artiste</th>
          <th>Album</th>
          <th style={{ textAlign: 'right' }}>Durée</th>
          <th style={{ textAlign: 'center' }}>Téléchargé</th>
          <th></th>
        </tr>
      </thead>
      <tbody>
        {tracks.map((t) => (
          <tr key={t.id} className={t.id === currentTrackId ? 'active' : undefined}>
            <td>{t.title}</td>
            <td>{t.artist}</td>
            <td>{t.album ?? '—'}</td>
            <td style={{ textAlign: 'right' }}>{formatDuration(t.duration)}</td>
            <td style={{ textAlign: 'center' }}>{t.downloaded ? '✓' : ''}</td>
            <td>
              {t.downloaded && (
                <>
                  <button onClick={() => onPlay(t.id)} title="Lire">
                    ▶
                  </button>{' '}
                  <button onClick={() => onAddToQueue(t)} title="Ajouter à la file">
                    +
                  </button>{' '}
                </>
              )}
              {realPlaylists.length > 0 && (
                <select
                  value=""
                  onChange={(e) => {
                    if (e.target.value) onAddToPlaylist(Number(e.target.value), t.id)
                  }}
                  title="Ajouter à une playlist"
                >
                  <option value="">+ Playlist...</option>
                  {realPlaylists.map((p) => (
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
  )
}
