import { useEffect, useState } from 'react'
import { ChevronDown, ChevronUp, GripVertical, Trash2, X } from 'lucide-react'
import type { LibraryTrack } from '../lib/types'
import TrackCover from './TrackCover'

interface QueuePanelProps {
  // Piste en cours affichée en tête, comme la vue "File d'attente" de
  // le fournisseur — utile notamment dans la petite pop-up ancrée à la barre du
  // bas, où rien d'autre ne montre déjà ce qui joue.
  currentTrack: { title: string; artist: string } | null
  cover: string | null
  // Anime les barres façon égaliseur sur la pochette "En cours de lecture" —
  // seul endroit de ce composant où c'est pertinent : ni la file manuelle ni
  // "Suivant" ne peuvent contenir le titre réellement en cours.
  isPlaying: boolean
  // Nom de la playlist/bibliothèque dont vient la suite automatique
  // (affiché "Suivant depuis : <contexte>", comme le fournisseur) — null si aucune
  // lecture n'a de contexte (rien n'a encore été lancé).
  contextLabel: string | null
  queue: LibraryTrack[]
  onClear: () => void
  onMove: (index: number, direction: -1 | 1) => void
  onReorder: (fromIndex: number, toIndex: number) => void
  onRemove: (index: number) => void
  // Double-clic : lecture immédiate en priorité, sans toucher à l'ordre de
  // la file (retire juste ce titre puisqu'il est désormais en lecture, ne
  // réordonne jamais les autres).
  onPlay: (index: number) => void
  // Titres à venir dans le contexte de lecture actuel (bibliothèque/playlist
  // en cours), après la file manuelle. Réordonnables par glisser-déposer comme
  // la file manuelle, mais par id (l'ordre est celui du contexte, pas d'un
  // tableau local) — retirer un titre ne modifie que la lecture en cours,
  // jamais la playlist elle-même.
  upNext: LibraryTrack[]
  onReorderUpcoming: (fromId: number, toId: number) => void
  onRemoveUpcoming: (trackId: number) => void
  // Double-clic : avance le repère de lecture jusqu'à ce titre sans
  // réordonner activeIds (contrairement à onReorderUpcoming).
  onPlayUpcoming: (trackId: number) => void
}

// Réordonnancement par glisser-déposer (comme le fournisseur) via l'API HTML5
// native — aucune dépendance ajoutée. Les boutons monter/descendre restent
// en plus dans la file manuelle : repli utilisable sans souris.
export default function QueuePanel({
  currentTrack,
  cover,
  isPlaying,
  contextLabel,
  queue,
  onClear,
  onMove,
  onReorder,
  onRemove,
  onPlay,
  upNext,
  onReorderUpcoming,
  onRemoveUpcoming,
  onPlayUpcoming,
}: QueuePanelProps) {
  // États de drag séparés pour les deux listes (file manuelle par index,
  // "Suivant" par id) — un seul état mélangerait les deux.
  const [dragIndex, setDragIndex] = useState<number | null>(null)
  const [overIndex, setOverIndex] = useState<number | null>(null)
  const [dragId, setDragId] = useState<number | null>(null)
  const [overId, setOverId] = useState<number | null>(null)

  // Présélection au simple clic (grisée), distincte du double-clic qui joue.
  // Par index pour la file manuelle (un même titre peut y apparaître deux
  // fois, cf. la clé `${t.id}-${i}`), par id pour "Suivant" (toujours des ids
  // uniques). Réinitialisée quand la liste change de référence (ajout,
  // retrait, réordonnancement) pour ne jamais pointer sur le mauvais titre.
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null)
  const [selectedUpNextId, setSelectedUpNextId] = useState<number | null>(null)
  useEffect(() => setSelectedIndex(null), [queue])
  useEffect(() => setSelectedUpNextId(null), [upNext])

  function resetManualDrag() {
    setDragIndex(null)
    setOverIndex(null)
  }

  function resetUpNextDrag() {
    setDragId(null)
    setOverId(null)
  }

  const isEmpty = !currentTrack && queue.length === 0 && upNext.length === 0

  return (
    <div className="card queue-panel">
      <p className="queue-panel-title">File d'attente</p>

      {isEmpty && <p className="small-text">Vide — ajoute des titres depuis la bibliothèque.</p>}

      {currentTrack && (
        <section className="queue-section">
          <p className="queue-section-title">En cours de lecture</p>
          <div className="queue-now-playing">
            <span className="track-cover-wrap">
              {cover ? (
                <img src={cover} alt="" className="cover-art queue-now-playing-cover" />
              ) : (
                <div className="cover-art queue-now-playing-cover" />
              )}
              {isPlaying && (
                <span className="player-bar-eq" aria-hidden>
                  <i /><i /><i />
                </span>
              )}
            </span>
            <div className="queue-now-playing-meta">
              <p className="queue-track-title">{currentTrack.title}</p>
              <p className="small-text queue-track-artist">{currentTrack.artist}</p>
            </div>
          </div>
        </section>
      )}

      {queue.length > 0 && (
        <section className="queue-section">
          <div className="queue-section-header">
            <p className="queue-section-title">Prochain titre</p>
            <button className="queue-clear-btn" onClick={onClear} title="Vider la file">
              <Trash2 size={12} /> Vider
            </button>
          </div>
          <ol className="queue-list">
            {queue.map((t, i) => (
              <li
                key={`${t.id}-${i}`}
                className={`queue-item${selectedIndex === i ? ' selected' : ''}${dragIndex === i ? ' dragging' : ''}${
                  overIndex === i && dragIndex !== null && dragIndex !== i ? ' drag-over' : ''
                }`}
                draggable
                onClick={() => setSelectedIndex(i)}
                onDragStart={() => setDragIndex(i)}
                onDragOver={(e) => {
                  e.preventDefault()
                  if (overIndex !== i) setOverIndex(i)
                }}
                onDrop={(e) => {
                  e.preventDefault()
                  if (dragIndex !== null && dragIndex !== i) onReorder(dragIndex, i)
                  resetManualDrag()
                }}
                onDragEnd={resetManualDrag}
                onDoubleClick={() => onPlay(i)}
              >
                <GripVertical size={14} className="queue-grip" />
                <TrackCover trackId={t.id} downloaded={t.downloaded} size={32} />
                <span className="queue-track-label">
                  <span className="queue-track-title">{t.title}</span>
                  <span className="queue-track-artist small-text">{t.artist}</span>
                </span>
                <button className="queue-item-action" onClick={() => onMove(i, -1)} disabled={i === 0} title="Monter">
                  <ChevronUp size={13} />
                </button>
                <button
                  className="queue-item-action"
                  onClick={() => onMove(i, 1)}
                  disabled={i === queue.length - 1}
                  title="Descendre"
                >
                  <ChevronDown size={13} />
                </button>
                <button className="queue-item-action" onClick={() => onRemove(i)} title="Retirer">
                  <X size={13} />
                </button>
              </li>
            ))}
          </ol>
        </section>
      )}

      {upNext.length > 0 && (
        <section className="queue-section">
          <p className="queue-section-title">{contextLabel ? `Suivant depuis : ${contextLabel}` : 'Suivant'}</p>
          <ol className="queue-list">
            {upNext.map((t) => (
              <li
                key={t.id}
                className={`queue-item${selectedUpNextId === t.id ? ' selected' : ''}${dragId === t.id ? ' dragging' : ''}${
                  overId === t.id && dragId !== null && dragId !== t.id ? ' drag-over' : ''
                }`}
                draggable
                onClick={() => setSelectedUpNextId(t.id)}
                onDragStart={() => setDragId(t.id)}
                onDragOver={(e) => {
                  e.preventDefault()
                  if (overId !== t.id) setOverId(t.id)
                }}
                onDrop={(e) => {
                  e.preventDefault()
                  if (dragId !== null && dragId !== t.id) onReorderUpcoming(dragId, t.id)
                  resetUpNextDrag()
                }}
                onDragEnd={resetUpNextDrag}
                onDoubleClick={() => onPlayUpcoming(t.id)}
              >
                <GripVertical size={14} className="queue-grip" />
                <TrackCover trackId={t.id} downloaded={t.downloaded} size={32} />
                <span className="queue-track-label">
                  <span className="queue-track-title">{t.title}</span>
                  <span className="queue-track-artist small-text">{t.artist}</span>
                </span>
                <button className="queue-item-action" onClick={() => onRemoveUpcoming(t.id)} title="Retirer">
                  <X size={13} />
                </button>
              </li>
            ))}
          </ol>
        </section>
      )}
    </div>
  )
}
