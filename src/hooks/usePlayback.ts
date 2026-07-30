import { useCallback, useEffect, useRef, useState } from 'react'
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
export function toFileUrl(path: string): string {
  const normalized = path.replace(/\\/g, '/')
  const withLeadingSlash = normalized.startsWith('/') ? normalized : `/${normalized}`
  return `despote-media://local${encodeURI(withLeadingSlash)}`
}

// Centralise l'état audio (élément <audio>, jaquette, paroles) pour que la
// barre compacte et la vue "En cours de lecture" agrandie affichent la MÊME
// lecture en cours plutôt que deux éléments <audio> indépendants qui se
// couperaient l'un l'autre.
// Durée du fondu (ms) utilisé par duck()/unduck() ci-dessous — ni instantané
// (coupure sèche désagréable) ni long (attente perceptible avant/après une
// pré-écoute).
const FADE_MS = 220

export function usePlayback(currentTrack: PlayableTrack | null, resumeState: ResumeState | null) {
  const audioRef = useRef<HTMLAudioElement>(null)
  const [isPlaying, setIsPlaying] = useState(false)
  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [volume, setVolume] = useState(0.8)
  const [cover, setCover] = useState<string | null>(null)
  const [lyrics, setLyrics] = useState<LyricLine[]>([])
  const [repeatMode, setRepeatMode] = useState<'off' | 'one' | 'all'>('off')
  // Un seul essai de reprise par lancement d'app — une fois consommé (ou
  // dépassé par une navigation manuelle), tout changement de titre suivant
  // reprend le comportement normal (lecture immédiate).
  const resumeAppliedRef = useRef(false)
  // Annule un fondu en cours (rappel de la dernière frame planifiée) — évite
  // deux fondus concurrents qui se marcheraient dessus (ex. duck() puis
  // unduck() appelés coup sur coup).
  const cancelFadeRef = useRef<(() => void) | null>(null)
  // Module 15 — accumule les secondes réellement écoutées (timer 1s actif
  // seulement quand isPlaying est true). Enregistré en fin de lecture
  // (handleEnded, cleanup du titre) et jamais au simple clic play si le
  // fichier échoue à charger (play() rejeté → isPlaying reste false).
  const listenedSecondsRef = useRef(0)
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null)

  useEffect(() => {
    if (isPlaying) {
      timerRef.current = setInterval(() => {
        listenedSecondsRef.current += 1
      }, 1000)
    } else {
      if (timerRef.current) {
        clearInterval(timerRef.current)
        timerRef.current = null
      }
    }
    return () => {
      if (timerRef.current) {
        clearInterval(timerRef.current)
        timerRef.current = null
      }
    }
  }, [isPlaying])

  function recordPlayAtomique() {
    if (!currentTrack) return
    const secs = Math.round(listenedSecondsRef.current)
    listenedSecondsRef.current = 0
    if (secs <= 0) return
    window.despote.recordPlay(currentTrack.id, secs)
  }

  // handleEnded : appelé quand l'élément <audio> émet 'ended', donc une
  // lecture réelle terminée (pas un échec de chargement — celui-ci bloque
  // isPlaying avant de démarrer la lecture).
  function handleEnded() {
    recordPlayAtomique()
    setIsPlaying(false)
  }

  // Anime audio.volume vers `target` sur FADE_MS — pas d'équivalent natif (Web
  // Animations API n'anime pas les propriétés des éléments média, seulement
  // les propriétés CSS), donc une boucle rAF minimale suffit.
  function fadeVolume(target: number, onDone?: () => void) {
    const audio = audioRef.current
    if (!audio) return
    cancelFadeRef.current?.()
    const start = audio.volume
    const startTime = performance.now()
    let frame: number | null = null
    const step = (now: number) => {
      // Borné des deux côtés : le timestamp fourni par requestAnimationFrame
      // peut être légèrement ANTÉRIEUR au performance.now() capturé ci-dessus
      // (écart connu entre horloge de frame et performance.now(), vu en
      // pratique sur la toute première frame) — sans le Math.max(0, ...), un
      // t négatif produit un volume hors [0, 1], que HTMLMediaElement.volume
      // rejette avec une IndexSizeError qui tue le fondu en plein vol.
      const t = Math.max(0, Math.min(1, (now - startTime) / FADE_MS))
      audio.volume = Math.max(0, Math.min(1, start + (target - start) * t))
      if (t < 1) {
        frame = requestAnimationFrame(step)
      } else {
        cancelFadeRef.current = null
        onDone?.()
      }
    }
    frame = requestAnimationFrame(step)
    cancelFadeRef.current = () => {
      if (frame !== null) cancelAnimationFrame(frame)
    }
  }

  useEffect(() => {
    setCover(null)
    setLyrics([])
    setCurrentTime(0)
    // Un fondu en cours (ex. duck() jamais suivi d'unduck()) ne doit pas
    // survivre à un changement de titre : le nouveau titre démarre au bon
    // volume plutôt qu'à celui, imprévisible, où le fondu précédent s'est arrêté.
    cancelFadeRef.current?.()
    if (audioRef.current) audioRef.current.volume = volume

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

    // Module 15 — enregistre l'historique du titre qu'on quitte (cleanup de
    // l'effet). La durée accumulée correspond à ce qui a été réellement écouté
    // (timer 1s actif seulement quand isPlaying).
    const quittingTrackId = currentTrack.id
    return () => {
      if (listenedSecondsRef.current > 0) {
        window.despote.recordPlay(quittingTrackId, Math.round(listenedSecondsRef.current))
        listenedSecondsRef.current = 0
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentTrack?.id])

  useEffect(() => {
    if (audioRef.current) audioRef.current.volume = volume
  }, [volume])

  // useCallback (stable tant que isPlaying/currentTrack/volume ne changent
  // pas réellement) : TrackTable.tsx est mémoïsé (memo()) et lui passe cette
  // fonction en prop — une nouvelle référence à chaque rendu casserait ce
  // memo et réintroduirait le jank qu'il évite (~4 rendus/seconde en lecture).
  const togglePlay = useCallback(() => {
    const audio = audioRef.current
    if (!audio || !currentTrack?.filePath) return
    cancelFadeRef.current?.()
    if (isPlaying) {
      audio.pause()
      setIsPlaying(false)
    } else {
      // Resynchronise le volume avant de jouer : un duck() jamais suivi
      // d'unduck() (ex. pré-écoute quittée sans la stopper) aurait pu laisser
      // audio.volume à 0 — reprendre manuellement doit toujours repartir au
      // volume choisi, jamais au silence.
      audio.volume = volume
      audio.play().then(() => setIsPlaying(true))
    }
  }, [isPlaying, currentTrack, volume])

  function seek(value: number) {
    if (audioRef.current) audioRef.current.currentTime = value
    setCurrentTime(value)
  }

  // Cycle façon standard : off → all → one → off.
  function cycleRepeat() {
    setRepeatMode((m) => (m === 'off' ? 'all' : m === 'all' ? 'one' : 'off'))
  }

  // Baisse doucement le volume puis met en pause — appelé quand une pré-écoute
  // ailleurs dans l'app (DuplicatesView) démarre pendant une lecture en cours,
  // pour ne jamais superposer deux sons à une coupure nette. Renvoie true si
  // une lecture a effectivement été interrompue, pour que l'appelant sache
  // s'il doit la reprendre ensuite via unduck().
  function duck(): boolean {
    const audio = audioRef.current
    if (!audio || audio.paused) return false
    fadeVolume(0, () => audio.pause())
    return true
  }

  // Reprend la lecture et remonte doucement au volume choisi — symétrique de
  // duck(), appelé quand la pré-écoute qui a déclenché duck() s'arrête.
  function unduck() {
    const audio = audioRef.current
    if (!audio || !currentTrack?.filePath) return
    // Annule le fondu de duck() AVANT de rejouer : si duck() n'a pas fini de
    // descendre à 0 quand unduck() arrive (pré-écoute très brève), son
    // audio.pause() différé restait planifié et pouvait se déclencher juste
    // APRÈS le play() ci-dessous, remettant la lecture en pause sans jamais
    // reprendre. fadeVolume(volume) plus bas annule aussi tout fondu en cours,
    // mais seulement une fois le play() résolu — trop tard pour empêcher ça.
    cancelFadeRef.current?.()
    audio.volume = 0
    audio.play().then(() => fadeVolume(volume))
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
    repeatMode,
    togglePlay,
    seek,
    setVolume,
    cycleRepeat,
    duck,
    unduck,
    handleTimeUpdate: (e: React.SyntheticEvent<HTMLAudioElement>) => setCurrentTime(e.currentTarget.currentTime),
    handleLoadedMetadata: (e: React.SyntheticEvent<HTMLAudioElement>) => setDuration(e.currentTarget.duration),
    handlePlay: () => setIsPlaying(true),
    handlePause: () => setIsPlaying(false),
    handleEnded,
  }
}
