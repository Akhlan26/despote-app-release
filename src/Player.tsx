import { useEffect, useRef, useState } from 'react'
import { formatDuration } from './lib/format'
import { parseLrc, activeLyricIndex, type LyricLine } from './lib/lrc'

interface PlayableTrack {
  id: number
  title: string
  artist: string
  album: string | null
  filePath: string | null
}

interface PlayerProps {
  tracks: PlayableTrack[]
  currentTrackId: number | null
  onSelectTrack: (trackId: number) => void
  // "Suivant" (bouton ⏭ ou fin de lecture) dépend de la file d'attente (étape
  // 7), gérée par App.tsx — Player ne sait pas si une file existe, il délègue
  // entièrement cette décision plutôt que de dupliquer la logique.
  onNext: () => void
}

// file:// est explicitement autorisé par la CSP (media-src 'self' file:,
// posée dès l'étape 0) : le renderer peut lire l'audio local directement,
// sans passer par IPC ni charger le fichier en mémoire côté main process.
function toFileUrl(path: string): string {
  const normalized = path.replace(/\\/g, '/')
  return `file://${normalized.startsWith('/') ? '' : '/'}${encodeURI(normalized)}`
}

export default function Player({ tracks, currentTrackId, onSelectTrack, onNext }: PlayerProps) {
  const audioRef = useRef<HTMLAudioElement>(null)
  const [isPlaying, setIsPlaying] = useState(false)
  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [volume, setVolume] = useState(0.8)
  const [cover, setCover] = useState<string | null>(null)
  const [lyrics, setLyrics] = useState<LyricLine[]>([])

  const currentIndex = tracks.findIndex((t) => t.id === currentTrackId)
  const currentTrack = currentIndex >= 0 ? tracks[currentIndex] : null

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
    <div style={{ border: '1px solid #444', borderRadius: 6, padding: '0.8em', marginTop: '0.5em' }}>
      <audio
        ref={audioRef}
        onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
        onLoadedMetadata={(e) => setDuration(e.currentTarget.duration)}
        onEnded={onNext}
        onPlay={() => setIsPlaying(true)}
        onPause={() => setIsPlaying(false)}
      />
      {!currentTrack && <p style={{ opacity: 0.7 }}>Aucun titre sélectionné — clique ▶ dans la bibliothèque.</p>}
      {currentTrack && (
        <div style={{ display: 'flex', gap: '1em' }}>
          {cover ? (
            <img src={cover} alt="" style={{ width: 80, height: 80, borderRadius: 4, objectFit: 'cover' }} />
          ) : (
            <div style={{ width: 80, height: 80, borderRadius: 4, background: '#2a2a2a', flexShrink: 0 }} />
          )}
          <div style={{ flex: 1, minWidth: 0 }}>
            <p style={{ margin: '0 0 0.3em' }}>
              <strong>{currentTrack.title}</strong> — {currentTrack.artist}
            </p>
            <div>
              <button onClick={playPrevious}>⏮</button>{' '}
              <button onClick={togglePlay} disabled={!currentTrack.filePath}>
                {isPlaying ? '⏸' : '▶'}
              </button>{' '}
              <button onClick={onNext}>⏭</button>{' '}
              <span style={{ fontSize: '0.85em' }}>
                {formatDuration(currentTime)} / {formatDuration(duration)}
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={duration || 0}
              value={currentTime}
              onChange={(e) => handleSeek(Number(e.target.value))}
              style={{ width: '100%' }}
            />
            <label style={{ fontSize: '0.85em' }}>
              Volume{' '}
              <input
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={volume}
                onChange={(e) => setVolume(Number(e.target.value))}
              />
            </label>

            {lyrics.length > 0 && (
              <div
                style={{
                  maxHeight: '8em',
                  overflowY: 'auto',
                  fontSize: '0.85em',
                  marginTop: '0.4em',
                  border: '1px solid #333',
                  borderRadius: 4,
                  padding: '0.3em 0.5em',
                }}
              >
                {lyrics.map((line, i) => (
                  <p
                    key={i}
                    style={{
                      margin: '0.15em 0',
                      color: i === activeLyric ? '#4ade80' : '#aaa',
                      fontWeight: i === activeLyric ? 'bold' : 'normal',
                    }}
                  >
                    {line.text || '♪'}
                  </p>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
