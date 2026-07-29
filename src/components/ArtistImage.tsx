import { useEffect, useRef, useState } from 'react'
import { Mic2 } from 'lucide-react'

interface ArtistImageProps {
  artistId: number
  size?: number
  alt?: string
}

const MAX_RETRIES = 3

export default function ArtistImage({ artistId, size = 160, alt = '' }: ArtistImageProps) {
  const [failed, setFailed] = useState(false)
  const retries = useRef(0)
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  // Référence directe sur SA propre balise. La v1 retrouvait l'image par
  // `document.querySelector('img[src^="…/artist-image/${artistId}"]')` : un
  // sélecteur de PRÉFIXE, donc l'artiste 1 s'appropriait la balise de
  // l'artiste 10, 100 ou 1234 (et la grille en compte plus de 1300). Un
  // réessai pouvait ainsi réécrire le src d'une tuile voisine, au hasard.
  const imgRef = useRef<HTMLImageElement | null>(null)

  // Un artiste qui change de tuile (défilement, filtrage) repart d'un état
  // neuf : sans ça, une tuile réutilisée par React héritait du compteur de
  // réessais et de l'état d'échec de l'artiste précédent.
  useEffect(() => {
    setFailed(false)
    retries.current = 0
    return () => clearTimeout(timerRef.current)
  }, [artistId])

  function handleError() {
    retries.current++
    if (retries.current > MAX_RETRIES) {
      setFailed(true)
      return
    }
    // Backoff exponentiel : 1s, 2s, 4s. Change la query string pour
    // contourner le cache navigateur.
    const delay = Math.pow(2, retries.current - 1) * 1000
    timerRef.current = setTimeout(() => {
      if (imgRef.current) {
        imgRef.current.src = `despote-media://artist-image/${artistId}?retry=${retries.current}`
      }
    }, delay)
  }

  if (failed) {
    return (
      <div className="cover-art playlist-cover-placeholder" style={{ width: size, height: size }} aria-hidden>
        <Mic2 size={Math.round(size * 0.35)} />
      </div>
    )
  }

  return (
    <img
      ref={imgRef}
      className="cover-art"
      loading="lazy"
      width={size}
      height={size}
      src={`despote-media://artist-image/${artistId}`}
      onError={handleError}
      alt={alt}
    />
  )
}
