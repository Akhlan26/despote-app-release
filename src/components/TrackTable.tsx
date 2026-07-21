import { memo, useLayoutEffect, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { Check, Play } from 'lucide-react'
import { formatDuration } from '../lib/format'
import type { LibraryTrack, PlaylistOption } from '../lib/types'
import TrackMenu from './TrackMenu'
import TrackCover from './TrackCover'

interface TrackTableProps {
  tracks: LibraryTrack[]
  currentTrackId: number | null
  playlists: PlaylistOption[]
  onPlay: (trackId: number) => void
  onAddToQueue: (track: LibraryTrack) => void
  onAddToPlaylist: (playlistId: number, trackId: number) => void
  // Présent uniquement pour la vue d'une vraie playlist (pas "Tous les
  // titres" ni "Titres likés", qui n'ont pas de ligne playlist_tracks).
  onRemoveFromPlaylist?: (trackId: number) => void
  onDownloadTrack: (trackId: number) => void
  onDeleteTrack: (trackId: number) => void
}

// Colonnes physiques réelles du tableau (7 <td> par ligne — le premier <th>
// du <thead> fait colSpan={2} pour couvrir pochette+titre en une seule
// en-tête) — pour que les lignes d'espacement de la virtualisation couvrent
// toute la largeur sans casser la grille de colonnes.
const COLUMN_COUNT = 7

// Estimation initiale d'une hauteur de ligne (pochette 36px + padding
// vertical des cellules ~14px + bordure 1px) : affinée automatiquement par
// measureElement une fois chaque ligne réellement rendue, donc pas besoin
// d'une valeur pixel-perfect ici.
const ESTIMATED_ROW_HEIGHT = 52

// Réutilisé par la vue "Tous les titres" et par la vue d'une playlist (ou des
// titres likés) : même rendu, seule la source des données change côté appelant.
//
// Virtualisé (useVirtualizer) : "Titres likés" en particulier peut contenir
// plusieurs milliers de titres. Sans virtualisation, React montait TOUTES les
// lignes (pochette, menu déroulant...) en une seule passe à chaque
// changement de vue — rendu synchrone de plusieurs secondes, l'app semblait
// figée. Seules les lignes visibles (+ une marge de sécurité) sont
// réellement montées dans le DOM ; le reste de la liste reste accessible en
// scrollant, sans troncature arbitraire.
//
// Mémoïsé (memo en bas) : la lecture pousse un currentTime ~4×/seconde qui
// re-rend App en continu. Sans ce memo, les lignes visibles se
// reconstruiraient à chaque tick (et à chaque événement de téléchargement) —
// cause principale des animations saccadées. L'appelant (App) stabilise les
// props via useMemo/useCallback pour que le memo tienne réellement.
function TrackTable({
  tracks,
  currentTrackId,
  playlists,
  onPlay,
  onAddToQueue,
  onAddToPlaylist,
  onRemoveFromPlaylist,
  onDownloadTrack,
  onDeleteTrack,
}: TrackTableProps) {
  const tableRef = useRef<HTMLTableElement>(null)
  const [scrollElement, setScrollElement] = useState<HTMLElement | null>(null)
  // Position de départ du tableau À L'INTÉRIEUR de .main-content (App.tsx) :
  // c'est LUI qui défile, en-tête de vue inclus (h2, recherche, compteur...),
  // pas le tableau lui-même — sans cette marge, le virtualizer calculerait
  // les lignes visibles comme si le tableau commençait tout en haut de la
  // page, en décalage avec le défilement réel. Mesurée dynamiquement (varie
  // selon la vue : barre de recherche présente ou non au-dessus) plutôt que
  // codée en dur, et réévaluée via ResizeObserver si l'en-tête change de
  // hauteur (ex. le compteur de résultats passe sur deux lignes).
  const [scrollMargin, setScrollMargin] = useState(0)

  useLayoutEffect(() => {
    const table = tableRef.current
    if (!table) return
    const container = table.closest('.main-content') as HTMLElement | null
    setScrollElement(container)
    if (!container) return

    const updateMargin = () => {
      const tableRect = table.getBoundingClientRect()
      const containerRect = container.getBoundingClientRect()
      setScrollMargin(tableRect.top - containerRect.top + container.scrollTop)
    }
    updateMargin()

    const observer = new ResizeObserver(updateMargin)
    observer.observe(container)
    return () => observer.disconnect()
  }, [])

  const virtualizer = useVirtualizer({
    count: tracks.length,
    getScrollElement: () => scrollElement,
    estimateSize: () => ESTIMATED_ROW_HEIGHT,
    overscan: 8,
    scrollMargin,
  })

  const virtualItems = virtualizer.getVirtualItems()
  const paddingTop = virtualItems.length > 0 ? virtualItems[0].start - scrollMargin : 0
  const paddingBottom =
    virtualItems.length > 0 ? virtualizer.getTotalSize() - virtualItems[virtualItems.length - 1].end : 0

  return (
    <table className="track-table" ref={tableRef}>
      <thead>
        <tr>
          <th colSpan={2}>Titre</th>
          <th>Artiste</th>
          <th>Album</th>
          <th style={{ textAlign: 'right' }}>Durée</th>
          <th style={{ textAlign: 'center' }}>Téléchargé</th>
          <th></th>
        </tr>
      </thead>
      <tbody>
        {paddingTop > 0 && (
          <tr aria-hidden>
            <td style={{ height: paddingTop, padding: 0, border: 'none' }} colSpan={COLUMN_COUNT} />
          </tr>
        )}
        {virtualItems.map((virtualItem) => {
          const t = tracks[virtualItem.index]
          return (
            <tr
              key={t.id}
              data-index={virtualItem.index}
              ref={virtualizer.measureElement}
              className={t.id === currentTrackId ? 'active' : undefined}
              // Double-clic = lecture directe (comme le bouton Lire) : rien à
              // télécharger, pas de destination différente, pas besoin de
              // stopPropagation sur les boutons enfants (Lire fait déjà la
              // même action, "..." rouvrir/refermer le menu en prime au pire).
              onDoubleClick={() => t.downloaded && onPlay(t.id)}
            >
              <td style={{ width: 44, paddingRight: 0 }}>
                <TrackCover trackId={t.id} downloaded={t.downloaded} />
              </td>
              <td>{t.title}</td>
              <td>{t.artist}</td>
              <td>{t.album ?? '—'}</td>
              <td style={{ textAlign: 'right' }}>{formatDuration(t.duration)}</td>
              {/* Pas de couleur codée en dur : hérite de currentColor, donc
                  var(--ink) sur une ligne active (cf. .track-table tr.active
                  td) plutôt qu'une teinte fixe qui deviendrait illisible sur
                  le fond accent de la ligne en cours de lecture. */}
              <td style={{ textAlign: 'center' }}>{t.downloaded && <Check size={14} />}</td>
              <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                {t.downloaded && (
                  <button onClick={() => onPlay(t.id)} title="Lire">
                    <Play size={16} />
                  </button>
                )}{' '}
                <TrackMenu
                  track={t}
                  playlists={playlists}
                  onAddToQueue={onAddToQueue}
                  onAddToPlaylist={onAddToPlaylist}
                  onRemoveFromPlaylist={onRemoveFromPlaylist ? () => onRemoveFromPlaylist(t.id) : undefined}
                  onDownload={() => onDownloadTrack(t.id)}
                  onDelete={() => onDeleteTrack(t.id)}
                />
              </td>
            </tr>
          )
        })}
        {paddingBottom > 0 && (
          <tr aria-hidden>
            <td style={{ height: paddingBottom, padding: 0, border: 'none' }} colSpan={COLUMN_COUNT} />
          </tr>
        )}
      </tbody>
    </table>
  )
}

export default memo(TrackTable)
