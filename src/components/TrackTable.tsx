import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { ArrowDownToLine, ArrowUpToLine, Locate, Pause, Play } from 'lucide-react'
import { formatDuration } from '../lib/format'
import type { LibraryTrack, PlaylistOption } from '../lib/types'
import TrackMenu from './TrackMenu'
import TrackCover from './TrackCover'

interface TrackTableProps {
  tracks: LibraryTrack[]
  currentTrackId: number | null
  isPlaying: boolean
  playlists: PlaylistOption[]
  spotifyEnabled: boolean
  onPlay: (trackId: number) => void
  // Bouton/double-clic sur la ligne déjà en cours : bascule play/pause au lieu
  // de relancer le titre (onPlay redémarrerait/no-oprait, cf. usePlayback.ts).
  onTogglePlay: () => void
  onAddToQueue: (track: LibraryTrack) => void
  onAddToPlaylist: (playlistId: number, trackId: number) => void
  // Présent uniquement pour la vue d'une vraie playlist (pas "Tous les
  // titres" ni "Titres likés", qui n'ont pas de ligne playlist_tracks).
  onRemoveFromPlaylist?: (trackId: number) => void
  onDownloadTrack: (trackId: number) => void
  onDeleteTrack: (trackId: number) => void
  // Module 04 — ouvre la page Artiste/Album correspondante. Le nom passé en
  // plus de l'id évite un aller-retour supplémentaire juste pour l'affichage
  // du header (déjà en main ici, dans la ligne cliquée).
  onOpenArtist: (artistId: number, artistName: string) => void
  onOpenAlbum: (albumId: number, albumName: string) => void
}

// Colonnes physiques réelles du tableau (5 <td> par ligne — le premier <th>
// du <thead> fait colSpan={2} pour couvrir pochette+titre en une seule
// en-tête) — pour que les lignes d'espacement de la virtualisation couvrent
// toute la largeur sans casser la grille de colonnes.
const COLUMN_COUNT = 5

// Estimation initiale d'une hauteur de ligne (pochette 36px + padding
// vertical des cellules ~14px + bordure 1px) : affinée automatiquement par
// measureElement une fois chaque ligne réellement rendue, donc pas besoin
// d'une valeur pixel-perfect ici.
const ESTIMATED_ROW_HEIGHT = 52

// En dessous, la liste tient déjà à l'écran (ou presque) : les boutons
// début/fin n'apporteraient rien, seulement du bruit visuel.
const JUMP_BUTTONS_MIN_TRACKS = 20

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
  isPlaying,
  playlists,
  spotifyEnabled,
  onPlay,
  onTogglePlay,
  onAddToQueue,
  onAddToPlaylist,
  onRemoveFromPlaylist,
  onDownloadTrack,
  onDeleteTrack,
  onOpenArtist,
  onOpenAlbum,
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

  // Présélection au simple clic (orange, comme standard) : par défaut (tant
  // qu'on n'a rien cliqué depuis le dernier changement de piste), c'est le
  // titre EN COURS DE LECTURE qui l'affiche — cf. effectiveSelectedId plus
  // bas. Un clic sur un autre titre la déplace ; null revient à "suit le
  // titre en cours".
  // Réinitialisée quand `tracks` change de référence (nouvelle playlist
  // ouverte, cf. App.tsx qui mémoïse ce tableau par vue) : sans ce reset,
  // changer de playlist pourrait laisser un titre présélectionné à tort si
  // le même id existe dans les deux listes.
  const [selectedId, setSelectedId] = useState<number | null>(null)
  useEffect(() => setSelectedId(null), [tracks])
  // Idem quand la lecture avance toute seule (Suivant, aléatoire, fin de
  // titre) : la présélection manuelle ne doit pas rester collée à l'ancien
  // titre, elle doit "recoller" au nouveau titre en cours.
  useEffect(() => setSelectedId(null), [currentTrackId])
  const effectiveSelectedId = selectedId ?? currentTrackId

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

  // Suit le titre en cours : à l'ouverture de "Tous les titres"/d'une
  // playlist (dont "Titres likés") ET à chaque changement de titre pendant
  // qu'on est déjà sur la page (Suivant, aléatoire, fin de titre) — sinon la
  // lecture aléatoire s'éloigne hors champ sans qu'on puisse suivre. `tracks`
  // + `scrollElement` couvrent l'ouverture (scrollElement encore null au
  // tout premier rendu, avant que le useLayoutEffect ci-dessus ne le
  // résolve), `currentTrackId` couvre le changement de titre en place.
  useEffect(() => {
    if (!scrollElement || currentTrackId === null) return
    const index = tracks.findIndex((t) => t.id === currentTrackId)
    if (index === -1) return
    virtualizer.scrollToIndex(index, { align: 'center' })
  }, [tracks, scrollElement, currentTrackId])

  const virtualItems = virtualizer.getVirtualItems()
  const paddingTop = virtualItems.length > 0 ? virtualItems[0].start - scrollMargin : 0
  const paddingBottom =
    virtualItems.length > 0 ? virtualizer.getTotalSize() - virtualItems[virtualItems.length - 1].end : 0

  // -1 si rien ne joue, ou si le titre en cours vient d'une autre vue (playlist
  // différente de celle affichée ici) : le bouton "revenir à la lecture en
  // cours" ci-dessous ne s'affiche que quand recentrer a un sens.
  const currentTrackIndex = currentTrackId !== null ? tracks.findIndex((t) => t.id === currentTrackId) : -1

  return (
    <>
      {tracks.length > JUMP_BUTTONS_MIN_TRACKS && (
        <div className="scroll-jump-buttons">
          <button
            className="scroll-jump-btn"
            onClick={() => virtualizer.scrollToIndex(0, { align: 'start' })}
            title="Aller au début"
            aria-label="Aller au début de la liste"
          >
            <ArrowUpToLine size={14} />
          </button>
          {currentTrackIndex !== -1 && (
            <button
              className="scroll-jump-btn"
              onClick={() => virtualizer.scrollToIndex(currentTrackIndex, { align: 'center' })}
              title="Revenir à la lecture en cours"
              aria-label="Revenir au titre en cours de lecture"
            >
              <Locate size={14} />
            </button>
          )}
          <button
            className="scroll-jump-btn"
            onClick={() => virtualizer.scrollToIndex(tracks.length - 1, { align: 'end' })}
            title="Aller à la fin"
            aria-label="Aller à la fin de la liste"
          >
            <ArrowDownToLine size={14} />
          </button>
        </div>
      )}
      <table className="track-table" ref={tableRef}>
        {/* table-layout: fixed (CSS) a besoin de ces largeurs pour ne pas laisser
            la colonne Titre pousser tout le tableau hors de l'écran sur un titre
            démesurément long (ex. Gorillaz et ses hidden tracks) — seule la
            colonne Titre reste sans largeur, elle absorbe le reste et enroule le
            texte plutôt que de déborder (cf. .track-cell-title). */}
        <colgroup>
          <col style={{ width: 44 }} />
          <col />
          <col style={{ width: '20%' }} />
          <col style={{ width: 64 }} />
          <col style={{ width: 90 }} />
        </colgroup>
        <thead>
          <tr>
            <th colSpan={2}>Titre</th>
            <th>Album</th>
            <th style={{ textAlign: 'right' }}>Durée</th>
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
                className={
                  [t.id === currentTrackId ? 'active' : null, t.id === effectiveSelectedId ? 'selected' : null]
                    .filter(Boolean)
                    .join(' ') || undefined
                }
                onClick={() => setSelectedId(t.id)}
                // Double-clic = lecture directe (comme le bouton Lire) : rien à
                // télécharger, pas de destination différente, pas besoin de
                // stopPropagation sur les boutons enfants (Lire fait déjà la
                // même action, "..." rouvrir/refermer le menu en prime au pire).
                onDoubleClick={() =>
                  t.downloaded && (t.id === currentTrackId ? onTogglePlay() : onPlay(t.id))
                }
              >
                <td style={{ width: 44, paddingRight: 0 }}>
                  <TrackCover trackId={t.id} downloaded={t.downloaded} playing={t.id === currentTrackId && isPlaying} />
                </td>
                <td className="track-table-title">
                  <div className="track-cell-main">
                    <span className="track-cell-title">{t.title}</span>
                    <button
                      className="track-cell-link track-cell-artist"
                      onClick={() => onOpenArtist(t.artistId, t.artist)}
                    >
                      {t.artist}
                    </button>
                  </div>
                </td>
                <td>
                  {t.albumId !== null && t.album !== null ? (
                    <button className="track-cell-link" onClick={() => onOpenAlbum(t.albumId!, t.album!)}>
                      {t.album}
                    </button>
                  ) : (
                    (t.album ?? '—')
                  )}
                </td>
                <td style={{ textAlign: 'right' }}>{formatDuration(t.duration)}</td>
                <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                  {t.downloaded && (
                    <button
                      className="track-row-icon-btn"
                      onClick={() => (t.id === currentTrackId ? onTogglePlay() : onPlay(t.id))}
                      title={t.id === currentTrackId && isPlaying ? 'Pause' : 'Lire'}
                    >
                      {t.id === currentTrackId && isPlaying ? <Pause size={16} /> : <Play size={16} />}
                    </button>
                  )}{' '}
                  <TrackMenu
                    track={t}
                    playlists={playlists}
                    spotifyEnabled={spotifyEnabled}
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
    </>
  )
}

export default memo(TrackTable)
