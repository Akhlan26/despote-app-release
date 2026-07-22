import { useState, type CSSProperties } from 'react'
import {
  Maximize2,
  Mic2,
  Minimize2,
  Pause,
  Play,
  Shuffle,
  SkipBack,
  SkipForward,
  Volume1,
  Volume2,
  VolumeX,
} from 'lucide-react'
import { formatDuration } from '../lib/format'
import type { usePlayback } from '../hooks/usePlayback'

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
  if (volume === 0) return <VolumeX size={16} className="small-text" />
  if (volume < 0.5) return <Volume1 size={16} className="small-text" />
  return <Volume2 size={16} className="small-text" />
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
  const { isPlaying, currentTime, duration, volume, cover, lyrics, activeLyric, togglePlay, seek, setVolume } =
    playback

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
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: '0.6em', width: 180, flexShrink: 0, justifyContent: 'flex-end' }}>
        {/* Inutile sur l'écran jaquette lui-même : il a son propre onglet
            "Paroles" dédié (cf. NowPlayingView), bien plus lisible que cette
            mini pop-up. */}
        {!expanded && (
          <button
            className="player-bar-icon-btn"
            onClick={() => setShowLyrics((v) => !v)}
            disabled={lyrics.length === 0}
            title="Paroles"
            aria-pressed={showLyrics}
          >
            <Mic2 size={16} />
          </button>
        )}
        <VolumeIcon volume={volume} />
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
        <div
          className="card"
          style={{
            position: 'absolute',
            bottom: '100%',
            right: 0,
            marginBottom: '0.5em',
            width: 320,
            maxHeight: '16em',
            overflowY: 'auto',
          }}
        >
          {lyrics.map((line, i) => (
            <p
              key={i}
              style={{
                margin: '0.2em 0',
                fontSize: '0.85rem',
                color: i === activeLyric ? 'var(--text)' : 'var(--text-secondary)',
                fontWeight: i === activeLyric ? 700 : 400,
                borderLeft: `var(--border-width) solid ${i === activeLyric ? 'var(--accent)' : 'transparent'}`,
                paddingLeft: '0.5em',
              }}
            >
              {line.text || '♪'}
            </p>
          ))}
        </div>
      )}
    </div>
  )
}
