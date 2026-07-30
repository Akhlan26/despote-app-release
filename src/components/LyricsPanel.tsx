import { useEffect, useRef, useState, useCallback } from 'react'
import { Mic2, Pencil, AlertTriangle } from 'lucide-react'
import type { LyricLine } from '../lib/lrc'

interface EditLine {
  timestamp: string | null
  text: string
}

interface LyricsPanelProps {
  lyrics: LyricLine[]
  activeLyric: number
  onSeek: (seconds: number) => void
  trackId: number | null
  currentTime: number
  isLocal: boolean
}

function formatTimestamp(seconds: number): string {
  const m = Math.floor(seconds / 60)
  const s = Math.floor(seconds % 60)
  const cs = Math.round((seconds % 1) * 100)
  return `[${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}]`
}

function extractTimestamp(line: string): string | null {
  const match = line.match(/^\[(\d{2}):(\d{2})[.:](\d{2,3})\]/)
  return match ? match[0] : null
}

function parseEditLines(raw: string): EditLine[] {
  const rawLines = raw.split('\n')
  if (rawLines.length === 0) return [{ timestamp: null, text: '' }]
  return rawLines.map((line) => {
    const ts = extractTimestamp(line)
    const text = ts ? line.slice(ts.length).trim() : line.trim()
    return { timestamp: ts, text }
  })
}

function serializeEditLines(lines: EditLine[]): string {
  return lines.map((l) => {
    if (l.timestamp) return `${l.timestamp}${l.text}`
    return l.text
  }).join('\n')
}

function findDuplicateTimestamps(lines: EditLine[]): Set<number> {
  const seen = new Map<string, number>()
  const dupes = new Set<number>()
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].timestamp) continue
    const prev = seen.get(lines[i].timestamp!)
    if (prev !== undefined) {
      dupes.add(prev)
      dupes.add(i)
    }
    seen.set(lines[i].timestamp!, i)
  }
  return dupes
}

// Paroles synchronisées en grand, avec défilement automatique vers la ligne
// active — cliquer une ligne saute à ce moment du titre (comme les paroles
// intégrées du fournisseur). Mode édition (Module 14) : bouton crayon sur un
// titre local, pose de timestamps pendant la lecture.
export default function LyricsPanel({ lyrics, activeLyric, onSeek, trackId, currentTime, isLocal }: LyricsPanelProps) {
  const lineRefs = useRef<(HTMLParagraphElement | null)[]>([])
  const [isEditing, setIsEditing] = useState(false)
  const [editLines, setEditLines] = useState<EditLine[]>([{ timestamp: null, text: '' }])
  const [selectedLine, setSelectedLine] = useState(0)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    lineRefs.current[activeLyric]?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }, [activeLyric])

  const enterEditMode = useCallback(async () => {
    if (trackId == null) return
    const raw = await window.despote.getLyrics(trackId)
    const lines = raw ? parseEditLines(raw) : [{ timestamp: null, text: '' }]
    setEditLines(lines)
    setSelectedLine(0)
    setIsEditing(true)
  }, [trackId])

  const handleMark = useCallback(() => {
    const ts = formatTimestamp(currentTime)
    setEditLines((prev) => {
      const next = prev.map((l, i) => (i === selectedLine ? { ...l, timestamp: ts } : l))
      return next
    })
    setSelectedLine((s) => Math.min(s + 1, editLines.length - 1))
  }, [currentTime, selectedLine, editLines.length])

  const handleTextChange = useCallback((index: number, value: string) => {
    setEditLines((prev) => prev.map((l, i) => (i === index ? { ...l, text: value } : l)))
  }, [])

  const handleTimestampEdit = useCallback((index: number, value: string) => {
    setEditLines((prev) => prev.map((l, i) => (i === index ? { ...l, timestamp: value || null } : l)))
  }, [])

  const addLine = useCallback(() => {
    setEditLines((prev) => {
      const next = [...prev]
      next.splice(selectedLine + 1, 0, { timestamp: null, text: '' })
      return next
    })
    setSelectedLine((s) => s + 1)
  }, [selectedLine])

  const removeLine = useCallback((index: number) => {
    setEditLines((prev) => {
      if (prev.length <= 1) return [{ timestamp: null, text: '' }]
      return prev.filter((_, i) => i !== index)
    })
    setSelectedLine((s) => Math.min(s, editLines.length - 2))
  }, [editLines.length])

  const handleSave = useCallback(async () => {
    if (trackId == null) return
    setSaving(true)
    const content = serializeEditLines(editLines)
    await window.despote.saveLyrics(trackId, content)
    setSaving(false)
    setIsEditing(false)
  }, [trackId, editLines])

  const handleCancel = useCallback(() => {
    setIsEditing(false)
  }, [])

  const duplicateLines = findDuplicateTimestamps(editLines)

  const editBtn = isLocal && trackId != null && !isEditing && (
    <button className="player-bar-icon-btn" onClick={enterEditMode} title="Éditer les paroles" style={{ marginBottom: 8 }}>
      <Pencil size={14} />
    </button>
  )

  if (isEditing) {
    return (
      <div className="lyrics-editor">
        <div className="lyrics-editor-toolbar">
          <button className="btn-primary" onClick={handleSave} disabled={saving}>
            {saving ? 'Enregistrement…' : 'Enregistrer'}
          </button>
          <button className="btn-secondary" onClick={handleCancel}>Annuler</button>
        </div>
        <div className="lyrics-editor-lines">
          {editLines.map((line, i) => (
            <div
              key={i}
              className={`lyrics-editor-line${i === selectedLine ? ' selected' : ''}${duplicateLines.has(i) ? ' duplicate' : ''}`}
              onClick={() => setSelectedLine(i)}
            >
              <input
                className="lyrics-editor-ts"
                type="text"
                placeholder="[mm:ss.xx]"
                value={line.timestamp ?? ''}
                onChange={(e) => handleTimestampEdit(i, e.target.value)}
                style={{ width: 90 }}
              />
              <input
                className="lyrics-editor-text"
                type="text"
                placeholder="Paroles…"
                value={line.text}
                onChange={(e) => handleTextChange(i, e.target.value)}
                style={{ flex: 1 }}
              />
              {duplicateLines.has(i) && (
                <span title="Timestamp en double">
                  <AlertTriangle size={14} className="lyrics-editor-warn" />
                </span>
              )}
              {i === selectedLine && (
                <button className="btn-primary lyrics-editor-mark" onClick={handleMark} title="Poser le timestamp au temps courant">
                  Marquer
                </button>
              )}
              <button className="btn-secondary lyrics-editor-rmline" onClick={() => removeLine(i)} title="Supprimer la ligne">
                &times;
              </button>
            </div>
          ))}
          <button className="btn-secondary" onClick={addLine} style={{ marginTop: 4 }}>
            + Ajouter une ligne
          </button>
        </div>
      </div>
    )
  }

  if (lyrics.length === 0) {
    return (
      <div className="lyrics-empty">
        <Mic2 size={32} className="lyrics-empty-icon" />
        <p className="small-text">Aucune parole disponible</p>
        {isLocal && trackId != null && (
          <button className="btn-primary" onClick={enterEditMode} style={{ marginTop: 8 }}>
            <Pencil size={14} /> Créer des paroles
          </button>
        )}
      </div>
    )
  }

  return (
    <div className="lyrics-panel">
      {editBtn}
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
