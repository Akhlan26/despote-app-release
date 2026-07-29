import { ListMusic } from 'lucide-react'

interface PlaylistCoverProps {
  playlistId: number
  // mtime du fichier (cf. PlaylistInfo.coverVersion) : null tant qu'aucune
  // pochette personnalisée n'a été importée, auquel cas on retombe sur la
  // mosaïque automatique ci-dessous.
  coverVersion: number | null
  trackIds: number[]
}

// Pochette de playlist : une image importée par l'utilisateur si elle
// existe, sinon une mosaïque façon standard (4 quadrants, chacun une pochette
// d'un titre téléchargé pris au hasard dans la playlist — cf.
// getPlaylistCoverTrackIds côté main process, qui filtre déjà aux titres
// avec pochette extractible). Repris en boucle (modulo) si la playlist a
// moins de 4 titres téléchargés, pour ne jamais laisser de case vide.
//
// Dimensionné en pourcentage (pas de taille en pixels codée en dur) : la
// carte parente (PlaylistsGrid) est une colonne de grille flexible (1fr), la
// pochette doit remplir toute sa largeur quelle que soit la taille de
// l'écran plutôt que de rester figée à une taille fixe avec du vide autour.
export default function PlaylistCover({ playlistId, coverVersion, trackIds }: PlaylistCoverProps) {
  if (coverVersion !== null) {
    return (
      <img
        className="cover-art playlist-cover-custom"
        src={`despote-media://playlist-cover/${playlistId}?v=${coverVersion}`}
        alt=""
      />
    )
  }

  if (trackIds.length === 0) {
    return (
      <div className="cover-art playlist-cover-placeholder">
        <ListMusic size={36} />
      </div>
    )
  }

  return (
    <div className="cover-art playlist-cover-mosaic">
      {[0, 1, 2, 3].map((i) => (
        <img key={i} src={`despote-media://cover/${trackIds[i % trackIds.length]}`} alt="" />
      ))}
    </div>
  )
}
