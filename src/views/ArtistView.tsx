import { useEffect, useMemo, useState } from 'react'
import { ArrowLeft, RefreshCw, LayoutGrid, List } from 'lucide-react'
import { formatIpcError } from '../lib/format'
import { Spinner } from '../components/Indicators'
import SpotifyCover from '../components/SpotifyCover'
import type { SpotifyArtistAlbum } from '../../electron/spotify/api'

interface ArtistViewProps {
  artistId: number
  artistName: string
  onBack: () => void
  onOpenAlbum: (album: SpotifyArtistAlbum) => void
}

const ALBUM_TYPE_LABEL: Record<SpotifyArtistAlbum['album_type'], string> = {
  album: 'Album',
  single: 'Single',
  compilation: 'Compilation',
}

type LoadState =
  | { status: 'loading' }
  | { status: 'not-linked' }
  | { status: 'error'; message: string }
  | { status: 'ready'; albums: SpotifyArtistAlbum[]; fetchedAt: string; stale: boolean }

// Page Artiste (module 04) : discographie complète via l'API Spotify (cache
// 7j côté main process, cf. artistAlbum.ts) — y compris les albums absents de
// la bibliothèque locale, jamais téléchargés. Le dédoublonnage cosmétique par
// édition (§5 du doc : "le même album existe en 3 éditions régionales") est
// purement un regroupement d'affichage, aucune donnée n'est modifiée ni
// masquée définitivement — le toggle "afficher toutes les éditions" révèle le
// jeu complet à tout moment.
export default function ArtistView({ artistId, artistName, onBack, onOpenAlbum }: ArtistViewProps) {
  const [state, setState] = useState<LoadState>({ status: 'loading' })
  const [refreshing, setRefreshing] = useState(false)
  const [showAllEditions, setShowAllEditions] = useState(false)
  const [viewMode, setViewMode] = useState<'tiles' | 'list'>('tiles')

  function load(forceRefresh: boolean) {
    if (forceRefresh) setRefreshing(true)
    else setState({ status: 'loading' })
    window.despote
      .getArtistDiscography(artistId, forceRefresh)
      .then((result) => {
        if (!result.ok) {
          setState({ status: 'not-linked' })
          return
        }
        setState({ status: 'ready', albums: result.albums, fetchedAt: result.fetchedAt, stale: result.stale })
      })
      .catch((err) => setState({ status: 'error', message: formatIpcError(err) }))
      .finally(() => setRefreshing(false))
  }

  useEffect(() => {
    load(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [artistId])

  // Regroupe par (nom normalisé + année de sortie) : plusieurs éditions
  // régionales/remasters du même album partagent cette clé. Représentant
  // affiché par défaut = celui avec le plus de titres (l'édition la plus
  // complète), les autres restent accessibles via le toggle.
  const groups = useMemo(() => {
    if (state.status !== 'ready') return []
    const byKey = new Map<string, SpotifyArtistAlbum[]>()
    for (const album of state.albums) {
      const key = `${album.name.trim().toLowerCase()}::${album.release_date.slice(0, 4)}`
      const list = byKey.get(key) ?? []
      list.push(album)
      byKey.set(key, list)
    }
    return Array.from(byKey.values()).map((editions) => ({
      representative: [...editions].sort((a, b) => b.total_tracks - a.total_tracks)[0],
      editions,
    }))
  }, [state])

  const hasMultiEditionGroups = groups.some((g) => g.editions.length > 1)
  const displayedAlbums = showAllEditions ? groups.flatMap((g) => g.editions) : groups.map((g) => g.representative)

  return (
    <>
      <button className="view-back" onClick={onBack}>
        <ArrowLeft size={16} /> Retour
      </button>

      <div className="playlist-hero-body">
        <h2 className="playlist-hero-title">{artistName}</h2>
        {state.status === 'ready' && (
          <div className="playlist-hero-actions">
            <button onClick={() => load(true)} disabled={refreshing} title="Actualiser depuis Spotify">
              {refreshing ? <Spinner /> : <RefreshCw size={16} />} Actualiser
            </button>
            <button
              onClick={() => setViewMode('tiles')}
              aria-pressed={viewMode === 'tiles'}
              title="Vue tuiles"
            >
              <LayoutGrid size={16} />
            </button>
            <button onClick={() => setViewMode('list')} aria-pressed={viewMode === 'list'} title="Vue liste">
              <List size={16} />
            </button>
            {hasMultiEditionGroups && (
              <label className="small-text edition-toggle">
                <input
                  type="checkbox"
                  checked={showAllEditions}
                  onChange={(e) => setShowAllEditions(e.target.checked)}
                />{' '}
                Afficher toutes les éditions
              </label>
            )}
          </div>
        )}
      </div>

      {state.status === 'ready' && state.stale && (
        <p className="stale-banner small-text">
          Données du {new Date(state.fetchedAt).toLocaleDateString('fr-FR')} — réseau indisponible pour actualiser.
        </p>
      )}

      {state.status === 'loading' && (
        <div className="empty-state">
          <Spinner />
          <p className="small-text">Chargement de la discographie...</p>
        </div>
      )}

      {state.status === 'not-linked' && (
        <div className="empty-state">
          <p className="small-text">
            Aucun identifiant Spotify connu pour cet artiste (jamais importé avec ses métadonnées) — impossible
            d'afficher sa discographie.
          </p>
        </div>
      )}

      {state.status === 'error' && <p className="error-text">Erreur : {state.message}</p>}

      {state.status === 'ready' && displayedAlbums.length === 0 && (
        <div className="empty-state">
          <p className="small-text">Aucune sortie trouvée.</p>
        </div>
      )}

      {state.status === 'ready' && displayedAlbums.length > 0 && viewMode === 'tiles' && (
        <div className="playlists-grid">
          {displayedAlbums.map((album) => (
            <div key={album.id} className="card playlist-card">
              <button className="playlist-card-main" onClick={() => onOpenAlbum(album)}>
                <SpotifyCover images={album.images} size={160} alt="" />
                <p className="playlist-card-name">{album.name}</p>
                <span className="small-text">
                  {ALBUM_TYPE_LABEL[album.album_type] ?? album.album_type} • {album.release_date.slice(0, 4)} •{' '}
                  {album.total_tracks} titre{album.total_tracks > 1 ? 's' : ''}
                </span>
              </button>
            </div>
          ))}
        </div>
      )}

      {state.status === 'ready' && displayedAlbums.length > 0 && viewMode === 'list' && (
        <table className="track-table">
          <colgroup>
            <col style={{ width: 44 }} />
            <col />
            <col style={{ width: 110 }} />
            <col style={{ width: 64 }} />
            <col style={{ width: 90 }} />
          </colgroup>
          <thead>
            <tr>
              <th colSpan={2}>Titre</th>
              <th>Type</th>
              <th style={{ textAlign: 'right' }}>Année</th>
              <th style={{ textAlign: 'right' }}>Titres</th>
            </tr>
          </thead>
          <tbody>
            {displayedAlbums.map((album) => (
              <tr key={album.id} onClick={() => onOpenAlbum(album)}>
                <td style={{ width: 44, paddingRight: 0 }}>
                  <SpotifyCover images={album.images} size={40} alt="" />
                </td>
                <td className="track-table-title">
                  <span className="track-cell-title">{album.name}</span>
                </td>
                <td>{ALBUM_TYPE_LABEL[album.album_type] ?? album.album_type}</td>
                <td style={{ textAlign: 'right' }}>{album.release_date.slice(0, 4)}</td>
                <td style={{ textAlign: 'right' }}>{album.total_tracks}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  )
}
