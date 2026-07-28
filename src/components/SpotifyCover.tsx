import { useState } from 'react'
import { Music } from 'lucide-react'

interface SpotifyCoverProps {
  images: { url: string }[]
  size?: number
  alt?: string
}

// Pochette artiste/album (module 04) — sert via le protocole despote-media
// (route 'spotify-cover', cf. main.ts) qui fetch+cache l'image côté main
// process : un <img src> direct vers i.scdn.co serait bloqué par la CSP du
// renderer (img-src 'self' data: despote-media: seulement) et contredirait
// l'invariant "tout appel réseau externe passe par le main process". Spotify
// trie déjà ses tableaux `images` du plus grand au plus petit — le premier
// élément est toujours la meilleure résolution disponible.
export default function SpotifyCover({ images, size = 160, alt = '' }: SpotifyCoverProps) {
  const [failed, setFailed] = useState(false)
  const url = images[0]?.url

  if (!url || failed) {
    return (
      <div className="cover-art track-cover-placeholder" style={{ width: size, height: size }} aria-hidden>
        <Music size={Math.round(size * 0.35)} />
      </div>
    )
  }

  return (
    <img
      className="cover-art"
      loading="lazy"
      width={size}
      height={size}
      src={`despote-media://spotify-cover/x?src=${encodeURIComponent(url)}`}
      onError={() => setFailed(true)}
      alt={alt}
    />
  )
}
