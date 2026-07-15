import { useEffect, useRef, useState } from 'react'
import { formatDuration } from '../lib/format'
import { parseLrc, activeLyricIndex, type LyricLine } from '../lib/lrc'

interface PlayableTrack {
  id: number
  title: string
  artist: string
  album: string | null
  filePath: string | null
}

interface PlayerBarProps {
  tracks: PlayableTrack[]
  currentTrackId: number | null
  onSelectTrack: (trackId: number) => void
  // "Suivant" (bouton ⏭ ou fin de lecture) dépend de la file d'attente (étape
  // 7), gérée par App.tsx — le lecteur ne sait pas si une file existe, il
  // délègue entièrement cette décision plutôt que de dupliquer la logique.
  onNext: () => void
}

// file:// est explicitement autorisé par la CSP (media-src 'self' file:,
// posée dès l'étape 0) : le renderer peut lire l'audio local directement,
// sans passer par IPC ni charger le fichier en mémoire côté main process.
function toFileUrl(path: string): string {
  const normalized = path.replace(/\\/g, '/')
  return `file://${normalized.startsWith('/') ? '' : '/'}${encodeURI(normalized)}`
}

export default function PlayerBar({ tracks, currentTrackId, onSelectTrack, onNext }: PlayerBarProps) {
  const audioRef = useRef<HTMLAudioElement>(null)
  const [isPlaying, setIsPlaying] = useState(false)
  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [volume, setVolume] = useState(0.8)
  const [cover, setCover] = useState<string | null>(null)
  const [lyrics, setLyrics] = useState<LyricLine[]>([])
  const [showLyrics, setShowLyrics] = useState(false)

  const currentTrack = tracks.find((t) => t.id === currentTrackId) ?? null

  // Changement de titre : charge la nouvelle source, jaquette et paroles.
  // Un titre non téléchargé (filePath null) ne peut pas être lu — on ne
  // tente même pas de charger l'élément audio.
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
    if (audio) {
      audio.src = toFileUrl(currentTrack.filePath)
      audio.play().then(() => setIsPlaying(true)).catch(() => setIsPlaying(false))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentTrackId])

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

  // "Précédent" reste une navigation simple dans la liste affichée — revenir
  // en arrière ne doit pas consommer la file d'attente (qui n'avance que
  // vers l'avant).
  function playPrevious() {
    const downloaded = tracks.filter((t) => t.filePath)
    const pos = downloaded.findIndex((t) => t.id === currentTrackId)
    if (pos <= 0) return
    onSelectTrack(downloaded[pos - 1].id)
  }

  function handleSeek(value: number) {
    if (audioRef.current) audioRef.current.currentTime = value
    setCurrentTime(value)
  }

  const activeLyric = activeLyricIndex(lyrics, currentTime)

  return (
    <div style={{ position: 'relative', display: 'flex', alignItems: 'center', gap: '1rem' }}>
      <audio
        ref={audioRef}
        onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
        onLoadedMetadata={(e) => setDuration(e.currentTarget.duration)}
        onEnded={onNext}
        onPlay={() => setIsPlaying(true)}
        onPause={() => setIsPlaying(false)}
      />

      <div style={{ display: 'flex', alignItems: 'center', gap: '0.6em', width: 220, flexShrink: 0 }}>
        {cover ? (
          <img src={cover} alt="" style={{ width: 48, height: 48, borderRadius: 4, objectFit: 'cover' }} />
        ) : (
          <div style={{ width: 48, height: 48, borderRadius: 4, background: 'var(--bg-hover)', flexShrink: 0 }} />
        )}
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
              Aucun titre — clique ▶ dans la bibliothèque
            </p>
          )}
        </div>
      </div>

      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ textAlign: 'center' }}>
          <button onClick={playPrevious} title="Précédent">
            ⏮
          </button>{' '}
          <button onClick={togglePlay} disabled={!currentTrack?.filePath} title="Lecture/Pause">
            {isPlaying ? '⏸' : '▶'}
          </button>{' '}
          <button onClick={onNext} title="Suivant">
            ⏭
          </button>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5em' }}>
          <span className="small-text">{formatDuration(currentTime)}</span>
          <input
            type="range"
            min={0}
            max={duration || 0}
            value={currentTime}
            onChange={(e) => handleSeek(Number(e.target.value))}
            style={{ flex: 1 }}
          />
          <span className="small-text">{formatDuration(duration)}</span>
        </div>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: '0.6em', width: 180, flexShrink: 0, justifyContent: 'flex-end' }}>
        <button onClick={() => setShowLyrics((v) => !v)} disabled={lyrics.length === 0} title="Paroles">
          Paroles
        </button>
        <span className="small-text">Vol.</span>
        <input
          type="range"
          min={0}
          max={1}
          step={0.01}
          value={volume}
          onChange={(e) => setVolume(Number(e.target.value))}
          style={{ width: 80 }}
        />
      </div>

      {showLyrics && lyrics.length > 0 && (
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
                color: i === activeLyric ? 'var(--accent)' : 'var(--text-secondary)',
                fontWeight: i === activeLyric ? 600 : 400,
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
