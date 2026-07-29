import { useEffect, useRef } from 'react'
import { Mic2 } from 'lucide-react'
import type { LyricLine } from '../lib/lrc'

interface LyricsPanelProps {
  lyrics: LyricLine[]
  activeLyric: number
  onSeek: (seconds: number) => void
}

// Paroles synchronisées en grand, avec défilement automatique vers la ligne
// active — cliquer une ligne saute à ce moment du titre (comme les paroles
// intégrées du fournisseur).
export default function LyricsPanel({ lyrics, activeLyric, onSeek }: LyricsPanelProps) {
  const lineRefs = useRef<(HTMLParagraphElement | null)[]>([])

  useEffect(() => {
    lineRefs.current[activeLyric]?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }, [activeLyric])

  if (lyrics.length === 0) {
    return (
      <div className="lyrics-empty">
        <Mic2 size={32} className="lyrics-empty-icon" />
        <p className="small-text">Aucune parole disponible</p>
      </div>
    )
  }

  return (
    <div className="lyrics-panel">
      {lyrics.map((line, i) => (
        <p
          key={i}
          ref={(el) => {
            lineRefs.current[i] = el
          }}
          className={`lyrics-line${i === activeLyric ? ' active' : ''}`}
          onClick={() => onSeek(line.time)}
        >
          {line.text || '♪'}
        </p>
      ))}
    </div>
  )
}
