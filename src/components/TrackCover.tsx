import { useState } from 'react'
import { Check, Music } from 'lucide-react'

interface TrackCoverProps {
  trackId: number
  downloaded: boolean
  size?: number
  // Égaliseur animé (réutilise .player-bar-eq de PlayerBar.tsx) indiquant
  // "ça joue en ce moment" — à l'appelant de ne le passer à true que pour LE
  // titre réellement en cours de lecture (pas juste le titre courant en pause).
  playing?: boolean
}

// Vignette de pochette pour l'affichage en liste. Charge l'image via le
// protocole despote-media (cache disque côté main, cf. getTrackCoverFile) avec
// loading="lazy" : le navigateur ne réclame QUE les vignettes réellement
// visibles à l'écran et gère leur mémoire — indispensable pour une playlist de
// plusieurs milliers de titres. Repli sur un placeholder si le titre n'a pas
// de pochette embarquée (l'image renvoie alors 404, cas rare — géré via
// onError). `downloaded` évite même de tenter la requête pour un titre pas
// encore téléchargé : cas le plus fréquent tant que la bibliothèque n'est
// pas intégralement téléchargée, ça évitait un aller-retour IPC + un 404
// systématique pour rien (visible en masse dans la console DevTools).
export default function TrackCover({ trackId, downloaded, size = 36, playing = false }: TrackCoverProps) {
  const [failed, setFailed] = useState(false)

  return (
    <span className="track-cover-wrap">
      {!downloaded || failed ? (
        <div
          className="cover-art track-cover-placeholder"
          style={{ width: size, height: size }}
          aria-hidden
        >
          <Music size={Math.round(size * 0.45)} />
        </div>
      ) : (
        <img
          className="cover-art"
          loading="lazy"
          width={size}
          height={size}
          src={`despote-media://cover/${trackId}`}
          onError={() => setFailed(true)}
          alt=""
        />
      )}
      {playing && (
        <span className="player-bar-eq" aria-hidden>
          <i /><i /><i />
        </span>
      )}
      {downloaded && !playing && (
        <span className="track-cover-dl-check" aria-hidden>
          <Check size={10} />
        </span>
      )}
    </span>
  )
}
