import { useState } from 'react'
import { Music } from 'lucide-react'

interface RemoteCoverProps {
  images: { url: string }[]
  size?: number
  alt?: string
}

// Pochette artiste/album (module 04) — sert via le protocole despote-media
// (route 'remote-cover', cf. main.ts) qui fetch+cache l'image cote main
// process : un <img src> direct vers i.scdn.co serait bloque par la CSP du
// renderer (img-src 'self' data: despote-media: seulement) et contredirait
// l'invariant "tout appel reseau externe passe par le main process". Le
// fournisseur trie deja ses tableaux `images` du plus grand au plus petit —
// le premier element est toujours la meilleure resolution disponible.
export default function RemoteCover({ images, size = 160, alt = '' }: RemoteCoverProps) {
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
      src={`despote-media://remote-cover/x?src=${encodeURIComponent(url)}`}
      onError={() => setFailed(true)}
      alt={alt}
    />
  )
}
