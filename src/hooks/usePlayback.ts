import { useEffect, useRef, useState } from 'react'
import { parseLrc, activeLyricIndex, type LyricLine } from '../lib/lrc'

interface PlayableTrack {
  id: number
  filePath: string | null
}

export interface ResumeState {
  trackId: number
  timeSeconds: number
}

// despote-media:// (protocole enregistré côté main, cf. electron/main.ts) sert
// le fichier directement au renderer sans passer par IPC. webSecurity reste
// activé, donc file:// serait bloqué ici (origine http://localhost en dev) —
// despote-media:// contourne ce blocage tout en restant strictement limité au
// dossier de la bibliothèque, validé côté main process à chaque requête.
function toFileUrl(path: string): string {
  const normalized = path.replace(/\\/g, '/')
  const withLeadingSlash = normalized.startsWith('/') ? normalized : `/${normalized}`
  return `despote-media://local${encodeURI(withLeadingSlash)}`
}

// Centralise l'état audio (élément <audio>, jaquette, paroles) pour que la
// barre compacte et la vue "En cours de lecture" agrandie affichent la MÊME
// lecture en cours plutôt que deux éléments <audio> indépendants qui se
// couperaient l'un l'autre.
export function usePlayback(currentTrack: PlayableTrack | null, resumeState: ResumeState | null) {
  const audioRef = useRef<HTMLAudioElement>(null)
  const [isPlaying, setIsPlaying] = useState(false)
  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [volume, setVolume] = useState(0.8)
  const [cover, setCover] = useState<string | null>(null)
  const [lyrics, setLyrics] = useState<LyricLine[]>([])
  // Un seul essai de reprise par lancement d'app — une fois consommé (ou
  // dépassé par une navigation manuelle), tout changement de titre suivant
  // reprend le comportement normal (lecture immédiate).
  const resumeAppliedRef = useRef(false)

  useEffect(() => {
    setCover(null)
    setLyrics([])
    setCurrentTime(0)

    if (!currentTrack?.filePath) {
      audioRef.current?.pause()
      return
    }

    window.despote.getTrackCover(currentTrack.id).then(setCover)
    window.despote.getLyrics(currentTrack.id).then((raw) => setLyrics(raw ? parseLrc(raw) : []))

    const audio = audioRef.current
    if (!audio) return
    audio.src = toFileUrl(currentTrack.filePath)

    const shouldResume = !resumeAppliedRef.current && resumeState?.trackId === currentTrack.id
    resumeAppliedRef.current = true

    if (shouldResume) {
      // Reprise "bonne pratique" : le titre est prêt (position restaurée)
      // mais jamais lancé automatiquement — l'utilisateur clique play lui-même.
      audio.currentTime = resumeState.timeSeconds
      setCurrentTime(resumeState.timeSeconds)
    } else {
      audio.play().then(() => setIsPlaying(true)).catch(() => setIsPlaying(false))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentTrack?.id])

  useEffect(() => {
    if (audioRef.current) audioRef.current.volume = volume
  }, [volume])

  function togglePlay() {
    const audio = audioRef.current
    if (!audio || !currentTrack?.filePath) return
    if (isPlaying) {
      audio.pause()
      setIsPlaying(false)
    } else {
      audio.play().then(() => setIsPlaying(true))
    }
  }

  function seek(value: number) {
    if (audioRef.current) audioRef.current.currentTime = value
    setCurrentTime(value)
  }

  const activeLyric = activeLyricIndex(lyrics, currentTime)

  return {
    audioRef,
    isPlaying,
    currentTime,
    duration,
    volume,
    cover,
    lyrics,
    activeLyric,
    togglePlay,
    seek,
    setVolume,
    handleTimeUpdate: (e: React.SyntheticEvent<HTMLAudioElement>) => setCurrentTime(e.currentTarget.currentTime),
    handleLoadedMetadata: (e: React.SyntheticEvent<HTMLAudioElement>) => setDuration(e.currentTarget.duration),
    handlePlay: () => setIsPlaying(true),
    handlePause: () => setIsPlaying(false),
  }
}
