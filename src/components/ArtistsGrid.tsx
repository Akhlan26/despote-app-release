import { useEffect, useMemo, useState } from 'react'
import { Mic2, LayoutGrid, List } from 'lucide-react'
import { Spinner } from './Indicators'
import ArtistImage from './ArtistImage'
import { formatIpcError } from '../lib/format'
import type { ArtistSummary } from '../../electron/library/artistAlbum'

interface ArtistsGridProps {
  onSelectArtist: (id: number, name: string) => void
}

type LoadState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; artists: ArtistSummary[] }

// Grille façon PlaylistsGrid (étape 10) pour parcourir les artistes de la
// bibliothèque (module 04). Se recharge elle-même à chaque montage (comme
// ArtistView/AlbumView) — lecture SQL locale, pas d'appel réseau ni de cache à
// invalider, donc pas besoin d'un état partagé dans App.tsx comme `playlists`.
// Portrait via ArtistImage (TheAudioDB, cf. son commentaire) : un seul appel
// despote-media par tuile, résolu/caché côté main process — zéro IPC dédié
// ici, chaque <img> se débrouille seule (lazy loading natif).
// Recherche insensible à la casse ET aux accents ("beyonce" trouve "Beyoncé").
// Volontairement PAS normalizeArtist (dedupEngine.ts) : celle-ci découpe sur
// "&"/"feat." et trie les tokens pour comparer deux noms en ENTIER — utile au
// dédoublonnage, mais elle casserait une recherche par sous-chaîne, qui est le
// besoin ici.
function normalizeForSearch(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
}

export default function ArtistsGrid({ onSelectArtist }: ArtistsGridProps) {
  const [state, setState] = useState<LoadState>({ status: 'loading' })
  const [viewMode, setViewMode] = useState<'tiles' | 'list'>('tiles')
  const [search, setSearch] = useState('')
  // Présélection au simple clic (vue liste) : même mécanique que TrackTable
  // (clic = surbrillance, double-clic = ouvre) plutôt qu'un clic simple qui
  // navigue directement — cohérence visuelle et d'interaction avec les listes
  // de lecture. Réinitialisée quand le filtre change : un artiste sélectionné
  // qui disparaît du résultat filtré ne doit pas rester "collé" en mémoire.
  const [selectedId, setSelectedId] = useState<number | null>(null)
  useEffect(() => setSelectedId(null), [search])

  useEffect(() => {
    window.despote
      .listArtists()
      .then((artists) => setState({ status: 'ready', artists }))
      .catch((err) => setState({ status: 'error', message: formatIpcError(err) }))
  }, [])

  // Filtrage côté client (pas de nouvel appel IPC par frappe, donc pas de
  // debounce non plus) : listArtists renvoie déjà la liste ENTIÈRE en une
  // fois, contrairement à la bibliothèque de titres qui est paginée en SQL.
  const visibleArtists = useMemo(() => {
    if (state.status !== 'ready') return []
    const needle = normalizeForSearch(search.trim())
    if (!needle) return state.artists
    return state.artists.filter((a) => normalizeForSearch(a.name).includes(needle))
  }, [state, search])

  if (state.status === 'loading') {
    return (
      <div className="empty-state">
        <Spinner />
        <p className="small-text">Chargement des artistes...</p>
      </div>
    )
  }

  if (state.status === 'error') {
    return <p className="error-text">Erreur : {state.message}</p>
  }

  if (state.artists.length === 0) {
    return (
      <div className="empty-state">
        <Mic2 size={40} opacity={0.25} />
        <p className="small-text">Aucun artiste — importe ta bibliothèque depuis une source externe ou une source.</p>
      </div>
    )
  }

  return (
    <>
      {/* .library-toolbar : même barre flottante (position sticky) que "Tous
          les titres" (App.tsx) — reste visible en scrollant une grande liste
          d'artistes, cohérent avec le reste de l'app plutôt qu'une barre
          inerte propre à cette page. */}
      <div className="library-toolbar">
        <label htmlFor="artists-search" className="sr-only">
          Rechercher un artiste
        </label>
        <input
          id="artists-search"
          type="text"
          placeholder="Rechercher un artiste..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="library-search-input"
        />
        <button onClick={() => setViewMode('tiles')} aria-pressed={viewMode === 'tiles'} title="Vue tuiles">
          <LayoutGrid size={16} />
        </button>
        <button onClick={() => setViewMode('list')} aria-pressed={viewMode === 'list'} title="Vue liste">
          <List size={16} />
        </button>
      </div>

      {visibleArtists.length === 0 && (
        <div className="empty-state">
          <p className="small-text">Aucun artiste ne correspond à « {search.trim()} ».</p>
        </div>
      )}

      {viewMode === 'tiles' && visibleArtists.length > 0 && (
        <div className="playlists-grid">
          {visibleArtists.map((a) => (
            <div key={a.id} className="card playlist-card">
              <button className="playlist-card-main" onClick={() => onSelectArtist(a.id, a.name)}>
                <ArtistImage artistId={a.id} size={160} alt="" />
                <p className="playlist-card-name">{a.name}</p>
                <span className="small-text">
                  {a.trackCount} titre{a.trackCount > 1 ? 's' : ''} • {a.downloadedCount} téléchargé
                  {a.downloadedCount > 1 ? 's' : ''}
                </span>
              </button>
            </div>
          ))}
        </div>
      )}

      {viewMode === 'list' && visibleArtists.length > 0 && (
        <table className="track-table">
          <colgroup>
            <col style={{ width: 44 }} />
            <col />
            <col style={{ width: 90 }} />
            <col style={{ width: 110 }} />
          </colgroup>
          <thead>
            <tr>
              <th colSpan={2}>Artiste</th>
              <th style={{ textAlign: 'right' }}>Titres</th>
              <th style={{ textAlign: 'right' }}>Téléchargés</th>
            </tr>
          </thead>
          <tbody>
            {visibleArtists.map((a) => (
              <tr
                key={a.id}
                className={a.id === selectedId ? 'selected' : undefined}
                onClick={() => setSelectedId(a.id)}
                // Double-clic = ouvre la page Artiste (comme le double-clic
                // "Lire" de TrackTable) : le simple clic ne fait que
                // présélectionner/surligner la ligne.
                onDoubleClick={() => onSelectArtist(a.id, a.name)}
              >
                <td style={{ width: 44, paddingRight: 0 }}>
                  <ArtistImage artistId={a.id} size={40} alt="" />
                </td>
                <td className="track-table-title">
                  <span className="track-cell-title">{a.name}</span>
                </td>
                <td style={{ textAlign: 'right' }}>{a.trackCount}</td>
                <td style={{ textAlign: 'right' }}>{a.downloadedCount}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  )
}
