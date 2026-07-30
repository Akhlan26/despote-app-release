import { useState, type CSSProperties } from 'react'
import { ListMusic, Mic2, Pause, Play, Repeat, Repeat1, SkipBack, SkipForward, Shuffle } from 'lucide-react'
import { formatDuration } from '../lib/format'
import type { usePlayback } from '../hooks/usePlayback'
import type { LibraryTrack } from '../lib/types'
import QueuePanel from './QueuePanel'
import LyricsPanel from './LyricsPanel'

interface PlayableTrack {
  id: number
  title: string
  artist: string
  album: string | null
  filePath: string | null
}

interface NowPlayingViewProps {
  currentTrack: PlayableTrack | null
  playback: ReturnType<typeof usePlayback>
  hasNext: boolean
  hasPrevious: boolean
  onNext: () => void
  onPrevious: () => void
  shuffle: boolean
  onToggleShuffle: () => void
  queue: LibraryTrack[]
  upNext: LibraryTrack[]
  upNextContextLabel: string | null
  onClearQueue: () => void
  onMoveInQueue: (index: number, direction: -1 | 1) => void
  onReorderQueue: (fromIndex: number, toIndex: number) => void
  onRemoveFromQueue: (index: number) => void
  onPlayFromQueue: (index: number) => void
  onReorderUpcoming: (fromId: number, toId: number) => void
  onRemoveUpcoming: (trackId: number) => void
  onPlayUpcoming: (trackId: number) => void
}

// Vue centrale déclenchée en cliquant sur la jaquette dans la barre
// compacte : grande jaquette + panneau latéral façon "En cours de lecture"
// du fournisseur. Le panneau latéral privilégie les paroles (onglet par défaut) —
// la file d'attente reste accessible via l'onglet "File", à un clic.
export default function NowPlayingView({
  currentTrack,
  playback,
  hasNext,
  hasPrevious,
  onNext,
  onPrevious,
  shuffle,
  onToggleShuffle,
  queue,
  upNext,
  upNextContextLabel,
  onClearQueue,
  onMoveInQueue,
  onReorderQueue,
  onRemoveFromQueue,
  onPlayFromQueue,
  onReorderUpcoming,
  onRemoveUpcoming,
  onPlayUpcoming,
}: NowPlayingViewProps) {
  const { isPlaying, currentTime, duration, cover, lyrics, activeLyric, repeatMode, togglePlay, seek, cycleRepeat } =
    playback
  const [rightTab, setRightTab] = useState<'lyrics' | 'queue'>('lyrics')

  return (
    <div className="now-playing-layout">
      <div className="now-playing-left">
        {cover && <img src={cover} alt="" aria-hidden className="now-playing-bg-blur" />}
        {cover ? (
          <img
            src={cover}
            alt=""
            className="cover-art cover-art-lg now-playing-cover"
            style={{ viewTransitionName: 'now-playing-cover' } as CSSProperties}
          />
        ) : (
          <div
            className="cover-art cover-art-lg now-playing-cover"
            style={{ viewTransitionName: 'now-playing-cover' } as CSSProperties}
          />
        )}

        <div className="now-playing-meta">
          <p className="now-playing-title">{currentTrack?.title ?? 'Aucun titre'}</p>
          <p className="now-playing-artist">{currentTrack?.artist ?? ''}</p>
        </div>

        <div className="now-playing-controls">
          <div className="now-playing-seek-row">
            <span className="small-text">{formatDuration(currentTime)}</span>
            <input
              type="range"
              aria-label="Progression de la lecture"
              min={0}
              max={duration || 0}
              value={currentTime}
              onChange={(e) => seek(Number(e.target.value))}
              style={
                {
                  flex: 1,
                  '--range-progress': `${duration > 0 ? (currentTime / duration) * 100 : 0}%`,
                } as CSSProperties
              }
            />
            <span className="small-text">{formatDuration(duration)}</span>
          </div>
          <div className="now-playing-transport">
            <button className="player-bar-icon-btn" onClick={onToggleShuffle} title="Lecture aléatoire" aria-pressed={shuffle}>
              <Shuffle size={18} />
            </button>
            <button className="player-bar-icon-btn" onClick={onPrevious} disabled={!hasPrevious} title="Précédent">
              <SkipBack size={18} />
            </button>
            <button
              onClick={togglePlay}
              disabled={!currentTrack?.filePath}
              title="Lecture/Pause"
              className="btn-primary play-button-lg"
            >
              {isPlaying ? <Pause size={20} /> : <Play size={20} />}
            </button>
            <button className="player-bar-icon-btn" onClick={onNext} disabled={!hasNext} title="Suivant">
              <SkipForward size={18} />
            </button>
            <button
              className="player-bar-icon-btn"
              onClick={cycleRepeat}
              title="Répétition"
              aria-pressed={repeatMode !== 'off'}
            >
              {repeatMode === 'one' ? <Repeat1 size={18} /> : <Repeat size={18} />}
            </button>
          </div>
        </div>
      </div>

      <div className="now-playing-right">
        <div className="now-playing-tabs">
          <button
            className={rightTab === 'lyrics' ? 'btn-primary' : undefined}
            onClick={() => setRightTab('lyrics')}
            aria-pressed={rightTab === 'lyrics'}
          >
            <Mic2 size={14} /> Paroles
          </button>
          <button
            className={rightTab === 'queue' ? 'btn-primary' : undefined}
            onClick={() => setRightTab('queue')}
            aria-pressed={rightTab === 'queue'}
          >
            <ListMusic size={14} /> File{queue.length > 0 ? ` (${queue.length})` : ''}
          </button>
        </div>

        <div className="now-playing-tab-panel">
          {rightTab === 'lyrics' ? (
            <LyricsPanel
              lyrics={lyrics}
              activeLyric={activeLyric}
              onSeek={seek}
              trackId={currentTrack?.id ?? null}
              currentTime={currentTime}
              isLocal={currentTrack?.filePath != null}
            />
          ) : (
            <QueuePanel
              currentTrack={currentTrack}
              cover={cover}
              contextLabel={upNextContextLabel}
              queue={queue}
              upNext={upNext}
              onClear={onClearQueue}
              isPlaying={isPlaying}
              onMove={onMoveInQueue}
              onReorder={onReorderQueue}
              onRemove={onRemoveFromQueue}
              onPlay={onPlayFromQueue}
              onReorderUpcoming={onReorderUpcoming}
              onRemoveUpcoming={onRemoveUpcoming}
              onPlayUpcoming={onPlayUpcoming}
            />
          )}
        </div>
      </div>
    </div>
  )
}
