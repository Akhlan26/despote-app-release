import { useState } from 'react'
import { Music } from 'lucide-react'

interface RemoteCoverProps {
  images: { url: string }[]
  size?: number
  alt?: string
  // Contexte album noyau (module 12, §4/§4bis) : quand fourni, la route
  // despote-media applique la chaîne de repli complète côté main process
  // (override utilisateur > Cover Art Archive > pochette locale > portrait
  // artiste) plutôt que de servir directement l'image distante — cf. main.ts,
  // route 'remote-cover'. Sans effet pour une pochette Spotify (l'URL ne
  // correspond alors pas au domaine Cover Art Archive épinglé côté main.ts).
  coreAlbumContext?: { artistId: number; albumTitle: string }
}

// Pochette artiste/album (module 04) — sert via le protocole despote-media
// (route 'remote-cover', cf. main.ts) qui fetch+cache l'image cote main
// process : un <img src> direct vers i.scdn.co serait bloque par la CSP du
// renderer (img-src 'self' data: despote-media: seulement) et contredirait
// l'invariant "tout appel reseau externe passe par le main process". Le
// fournisseur trie deja ses tableaux `images` du plus grand au plus petit —
// le premier element est toujours la meilleure resolution disponible.
export default function RemoteCover({ images, size = 160, alt = '', coreAlbumContext }: RemoteCoverProps) {
  const [failed, setFailed] = useState(false)
  const url = images[0]?.url

  if (!url || failed) {
    return (
      <div className="cover-art track-cover-placeholder" style={{ width: size, height: size }} aria-hidden>
        <Music size={Math.round(size * 0.35)} />
      </div>
    )
  }

  const params = new URLSearchParams({ src: url })
  if (coreAlbumContext) {
    params.set('artistId', String(coreAlbumContext.artistId))
    params.set('title', coreAlbumContext.albumTitle)
  }

  return (
    <img
      className="cover-art"
      loading="lazy"
      width={size}
      height={size}
      src={`despote-media://remote-cover/x?${params.toString()}`}
      onError={() => setFailed(true)}
      alt={alt}
    />
  )
}
