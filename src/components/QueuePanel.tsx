import type { LibraryTrack } from '../lib/types'

interface QueuePanelProps {
  queue: LibraryTrack[]
  onClear: () => void
  onMove: (index: number, direction: -1 | 1) => void
  onRemove: (index: number) => void
}

export default function QueuePanel({ queue, onClear, onMove, onRemove }: QueuePanelProps) {
  return (
    <div className="card" style={{ maxWidth: 360 }}>
      <p style={{ margin: '0 0 0.5em', fontWeight: 600 }}>File d'attente</p>
      {queue.length === 0 && (
        <p className="small-text">Vide — ajoute des titres depuis la bibliothèque.</p>
      )}
      {queue.length > 0 && (
        <>
          <button onClick={onClear}>Vider la file</button>
          <ol className="small-text" style={{ paddingLeft: '1.2em', margin: '0.5em 0 0' }}>
            {queue.map((t, i) => (
              <li key={`${t.id}-${i}`} style={{ margin: '0.25em 0' }}>
                {t.artist} — {t.title}{' '}
                <button onClick={() => onMove(i, -1)} disabled={i === 0} title="Monter">
                  ↑
                </button>{' '}
                <button onClick={() => onMove(i, 1)} disabled={i === queue.length - 1} title="Descendre">
                  ↓
                </button>{' '}
                <button onClick={() => onRemove(i)} title="Retirer">
                  ✕
                </button>
              </li>
            ))}
          </ol>
        </>
      )}
    </div>
  )
}
