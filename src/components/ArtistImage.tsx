import { useState } from 'react'
import { Mic2 } from 'lucide-react'

interface ArtistImageProps {
  artistId: number
  size?: number
  alt?: string
}

// Portrait d'artiste (complément non-Spotify, TheAudioDB) — sert via le
// protocole despote-media (route 'artist-image', cf. main.ts) qui
// résout+cache l'image côté main process : même raisonnement que
// SpotifyCover.tsx (jamais d'appel réseau direct depuis le renderer).
// onError couvre le cas normal "artiste introuvable sur TheAudioDB", pas une
// erreur exceptionnelle — reste sur l'icône générique dans ce cas.
export default function ArtistImage({ artistId, size = 160, alt = '' }: ArtistImageProps) {
  const [failed, setFailed] = useState(false)

  if (failed) {
    return (
      <div className="cover-art playlist-cover-placeholder" style={{ width: size, height: size }} aria-hidden>
        <Mic2 size={Math.round(size * 0.35)} />
      </div>
    )
  }

  return (
    <img
      className="cover-art"
      loading="lazy"
      width={size}
      height={size}
      src={`despote-media://artist-image/${artistId}`}
      onError={() => setFailed(true)}
      alt={alt}
    />
  )
}
