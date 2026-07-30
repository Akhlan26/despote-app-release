import { useEffect, useRef, useState, type CSSProperties } from 'react'
import {
  Maximize2,
  Mic2,
  Minimize2,
  Pause,
  Play,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  Volume1,
  Volume2,
  VolumeX,
} from 'lucide-react'
import { formatDuration } from '../lib/format'
import type { usePlayback } from '../hooks/usePlayback'
import LyricsPanel from './LyricsPanel'

interface PlayableTrack {
  id: number
  title: string
  artist: string
  album: string | null
  filePath: string | null
}

interface PlayerBarProps {
  currentTrack: PlayableTrack | null
  playback: ReturnType<typeof usePlayback>
  hasNext: boolean
  hasPrevious: boolean
  onNext: () => void
  onPrevious: () => void
  shuffle: boolean
  onToggleShuffle: () => void
  // Vue "En cours de lecture" actuellement affichée : quand elle l'est, la
  // grande jaquette de NowPlayingView porte déjà le nom de transition partagé
  // — celle-ci doit s'en délester pour éviter le conflit "même nom porté par
  // deux éléments à la fois", cf. cover-art plus bas.
  expanded: boolean
  onExpand: () => void
}

// Icône de volume qui reflète le niveau réel plutôt qu'une seule icône fixe
// — petit détail, mais c'est exactement le genre de chose qui fait qu'un
// lecteur a l'air soigné plutôt qu'assemblé au minimum.
function VolumeIcon({ volume }: { volume: number }) {
  if (volume === 0) return <VolumeX size={16} />
  if (volume < 0.5) return <Volume1 size={16} />
  return <Volume2 size={16} />
}

export default function PlayerBar({
  currentTrack,
  playback,
  hasNext,
  hasPrevious,
  onNext,
  onPrevious,
  shuffle,
  onToggleShuffle,
  expanded,
  onExpand,
}: PlayerBarProps) {
  const [showLyrics, setShowLyrics] = useState(false)
  const lyricsBtnRef = useRef<HTMLButtonElement>(null)
  const lyricsPopoverRef = useRef<HTMLDivElement>(null)
  // Dernier volume non-nul connu : alimenté à chaque changement de volume
  // (curseur OU mute) pour que réappuyer sur l'icône restaure toujours le
  // niveau où était la musique, pas une valeur figée au moment du mute.
  const lastVolumeRef = useRef(0.8)
  const {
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
  } = playback

  useEffect(() => {
    if (volume > 0) lastVolumeRef.current = volume
  }, [volume])

  function toggleMute() {
    setVolume(volume > 0 ? 0 : lastVolumeRef.current)
  }

  // Ferme le popover paroles au clic en dehors (bouton + panneau), même
  // pattern que TrackMenu.tsx / le popover file d'attente dans App.tsx.
  useEffect(() => {
    if (!showLyrics) return
    function handleClickOutside(e: MouseEvent) {
      const target = e.target as Node
      if (lyricsBtnRef.current?.contains(target)) return
      if (lyricsPopoverRef.current?.contains(target)) return
      setShowLyrics(false)
    }
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') setShowLyrics(false)
    }
    document.addEventListener('mousedown', handleClickOutside)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('mousedown', handleClickOutside)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [showLyrics])

  // Remplit la piste du curseur jusqu'à la position actuelle (cf.
  // input[type=range] dans index.css) : une propriété CSS custom plutôt
  // qu'un second élément superposé, mise à jour sur le même style déjà
  // ré-écrit à chaque tick (value={currentTime}) — n'ajoute aucun
  // rafraîchissement supplémentaire à un composant qui se re-rend déjà
  // ~4×/seconde pendant la lecture.
  const seekStyle = {
    flex: 1,
    '--range-progress': `${duration > 0 ? (currentTime / duration) * 100 : 0}%`,
  } as CSSProperties
  const volumeStyle = { width: 80, '--range-progress': `${volume * 100}%` } as CSSProperties

  return (
    <div style={{ position: 'relative', display: 'flex', alignItems: 'center', gap: '1rem' }}>
      <button
        onClick={onExpand}
        disabled={!currentTrack}
        title={expanded ? 'Réduire' : 'Agrandir'}
        className="player-bar-now-playing"
      >
        <div className="player-bar-cover-wrap">
          {cover ? (
            <img
              src={cover}
              alt=""
              className="cover-art"
              style={{ width: 48, height: 48, viewTransitionName: expanded ? undefined : 'now-playing-cover' }}
            />
          ) : (
            <div
              className="cover-art"
              style={{ width: 48, height: 48, viewTransitionName: expanded ? undefined : 'now-playing-cover' }}
            />
          )}
          {isPlaying && (
            <span className="player-bar-eq" aria-hidden>
              <i /><i /><i />
            </span>
          )}
          <span className="player-bar-cover-overlay" aria-hidden>
            {expanded ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
          </span>
        </div>
        <div style={{ minWidth: 0 }}>
          {currentTrack ? (
            <>
              <p style={{ margin: 0, fontSize: '0.85rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {currentTrack.title}
              </p>
              <p className="small-text" style={{ margin: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {currentTrack.artist}
              </p>
            </>
          ) : (
            <p className="small-text" style={{ margin: 0 }}>
              Aucun titre — clique lire dans la bibliothèque
            </p>
          )}
        </div>
      </button>

      <div style={{ flex: 1, minWidth: 0 }}>
        {expanded ? (
          // ponytail: NowPlayingView porte déjà transport + seek bar (évite le
          // doublon vu ici) — repère pour un futur module "suggestions" :
          // morceaux/playlists à ajouter à la file, affichés dans cet espace
          // tant que la vue "En cours de lecture" est ouverte.
          <div />
        ) : (
          <>
            <div className="player-bar-transport">
              <button
                className="player-bar-icon-btn"
                onClick={onToggleShuffle}
                title="Lecture aléatoire"
                aria-pressed={shuffle}
              >
                <Shuffle size={16} />
              </button>
              <button className="player-bar-icon-btn" onClick={onPrevious} disabled={!hasPrevious} title="Précédent">
                <SkipBack size={16} />
              </button>
              <button
                onClick={togglePlay}
                disabled={!currentTrack?.filePath}
                title="Lecture/Pause"
                className="btn-primary player-bar-play-btn"
              >
                {isPlaying ? <Pause size={18} /> : <Play size={18} />}
              </button>
              <button className="player-bar-icon-btn" onClick={onNext} disabled={!hasNext} title="Suivant">
                <SkipForward size={16} />
              </button>
              <button
                className="player-bar-icon-btn"
                onClick={cycleRepeat}
                title="Répétition"
                aria-pressed={repeatMode !== 'off'}
              >
                {repeatMode === 'one' ? <Repeat1 size={16} /> : <Repeat size={16} />}
              </button>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5em' }}>
              <span className="small-text">{formatDuration(currentTime)}</span>
              <input
                type="range"
                aria-label="Progression de la lecture"
                min={0}
                max={duration || 0}
                value={currentTime}
                onChange={(e) => seek(Number(e.target.value))}
                style={seekStyle}
              />
              <span className="small-text">{formatDuration(duration)}</span>
            </div>
          </>
        )}
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: '0.6em', width: 180, flexShrink: 0, justifyContent: 'flex-end' }}>
        {/* Inutile sur l'écran jaquette lui-même : il a son propre onglet
            "Paroles" dédié (cf. NowPlayingView), bien plus lisible que cette
            mini pop-up. */}
        {!expanded && (
          <button
            ref={lyricsBtnRef}
            className="player-bar-icon-btn"
            onClick={() => setShowLyrics((v) => !v)}
            disabled={lyrics.length === 0}
            title="Paroles"
            aria-pressed={showLyrics}
          >
            <Mic2 size={16} />
          </button>
        )}
        <button
          className="player-bar-icon-btn"
          onClick={toggleMute}
          title={volume === 0 ? 'Réactiver le son' : 'Muet'}
          aria-pressed={volume === 0}
        >
          <VolumeIcon volume={volume} />
        </button>
        <input
          type="range"
          aria-label="Volume"
          min={0}
          max={1}
          step={0.01}
          value={volume}
          onChange={(e) => setVolume(Number(e.target.value))}
          style={volumeStyle}
        />
      </div>

      {!expanded && showLyrics && lyrics.length > 0 && (
        <div ref={lyricsPopoverRef} className="card lyrics-popover">
          <LyricsPanel
            lyrics={lyrics}
            activeLyric={activeLyric}
            onSeek={seek}
            trackId={currentTrack?.id ?? null}
            currentTime={currentTime}
            isLocal={currentTrack?.filePath != null}
          />
        </div>
      )}
    </div>
  )
}
