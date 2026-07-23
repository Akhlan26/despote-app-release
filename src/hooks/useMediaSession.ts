import { useEffect } from 'react'

interface MediaSessionTrack {
  title: string
  artist: string
  album: string | null
}

// `cover` (cf. usePlayback.ts) est une URL data: (`data:<mime>;base64,...`,
// posée par getTrackCover() côté main) — le mime réel est déjà dans le
// préfixe, pas besoin de le deviner ni de passer par despote-media://.
function dataUrlMime(dataUrl: string): string {
  const match = /^data:([^;,]+)/.exec(dataUrl)
  return match?.[1] || 'image/jpeg'
}

// Alimente les Contrôles de transport multimédia système de Windows (SMTC —
// barre des tâches, mixeur de volume, écran de verrouillage) via l'API web
// standard Media Session : Electron tourne sur Chromium, qui la relaie déjà
// vers l'OS tout seul. Aucune dépendance, aucun IPC, aucun invariant de
// sécurité concerné (API web pure, indifférente à contextIsolation/sandbox) —
// juste renseigner les métadonnées + quelques gestionnaires d'action.
//
// Hook isolé plutôt qu'ajouté à usePlayback.ts : celui-ci est le moteur audio
// central (dont la mémoïsation de TrackTable dépend indirectement) — mieux
// vaut qu'un souci d'intégration OS reste contenu à ce seul fichier, jamais
// mêlé au moteur de lecture lui-même.
export function useMediaSession(options: {
  track: MediaSessionTrack | null
  cover: string | null
  isPlaying: boolean
  currentTime: number
  duration: number
  // 'play' ET 'pause' pointent vers la même fonction : togglePlay lit
  // isPlaying en interne et fait déjà l'inverse (cf. usePlayback.ts) — un
  // widget OS bien élévé n'appelle jamais l'action qui contredit l'icône
  // qu'il affiche déjà, donc jamais les deux à la fois pour la même intention.
  onTogglePlay: () => void
  onNext: () => void
  onPrevious: () => void
  onSeek: (value: number) => void
}) {
  const { track, cover, isPlaying, currentTime, duration, onTogglePlay, onNext, onPrevious, onSeek } = options

  useEffect(() => {
    if (!('mediaSession' in navigator)) return
    navigator.mediaSession.metadata = track
      ? new MediaMetadata({
          title: track.title,
          artist: track.artist,
          album: track.album ?? undefined,
          artwork: cover ? [{ src: cover, sizes: '512x512', type: dataUrlMime(cover) }] : [],
        })
      : null
  }, [track, cover])

  useEffect(() => {
    if (!('mediaSession' in navigator)) return
    navigator.mediaSession.playbackState = !track ? 'none' : isPlaying ? 'playing' : 'paused'
  }, [isPlaying, track])

  useEffect(() => {
    if (!('mediaSession' in navigator)) return
    navigator.mediaSession.setActionHandler('play', onTogglePlay)
    navigator.mediaSession.setActionHandler('pause', onTogglePlay)
    navigator.mediaSession.setActionHandler('previoustrack', onPrevious)
    navigator.mediaSession.setActionHandler('nexttrack', onNext)
    navigator.mediaSession.setActionHandler('seekto', (details) => {
      if (details.seekTime != null) onSeek(details.seekTime)
    })
    return () => {
      navigator.mediaSession.setActionHandler('play', null)
      navigator.mediaSession.setActionHandler('pause', null)
      navigator.mediaSession.setActionHandler('previoustrack', null)
      navigator.mediaSession.setActionHandler('nexttrack', null)
      navigator.mediaSession.setActionHandler('seekto', null)
    }
  }, [onTogglePlay, onNext, onPrevious, onSeek])

  // Position pour la barre de progression du widget étendu (Win+K, mixeur de
  // volume). try/catch : setPositionState lève si position > duration, ce qui
  // peut arriver brièvement en reprise (usePlayback.ts ne remet pas `duration`
  // à 0 au changement de piste, seulement currentTime) — pas grave, le tick
  // suivant de currentTime corrige.
  useEffect(() => {
    if (!('mediaSession' in navigator) || !track) return
    try {
      navigator.mediaSession.setPositionState({
        duration: duration || 0,
        playbackRate: 1,
        position: Math.min(currentTime, duration || 0),
      })
    } catch {
      // ignoré, cf. commentaire ci-dessus
    }
  }, [track, currentTime, duration])
}
