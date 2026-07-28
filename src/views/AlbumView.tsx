import { useEffect, useState } from 'react'
import { ArrowLeft, Check, Download, RefreshCw } from 'lucide-react'
import { Spinner } from '../components/Indicators'
import SpotifyCover from '../components/SpotifyCover'
import { formatDuration, formatIpcError } from '../lib/format'
import type { SpotifyAlbumTrackSimplified } from '../../electron/spotify/api'

export interface AlbumMeta {
  images: { url: string }[]
  releaseDate: string
  albumType: string
}

interface AlbumViewProps {
  albumSpotifyId: string
  // Nom d'affichage toujours disponible (album Spotify connu ou nom d'album
  // local si on arrive depuis TrackTable) — meta peut manquer (clic direct
  // depuis un titre local : on n'a alors que le nom, pas la pochette/l'année,
  // et on ne fait pas un appel API dédié juste pour ça, cf. l'échange sur la
  // minimisation des appels).
  fallbackName: string
  meta: AlbumMeta | null
  onBack: () => void
}

const ALBUM_TYPE_LABEL: Record<string, string> = {
  album: 'Album',
  single: 'Single',
  compilation: 'Compilation',
}

type LoadState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; tracks: SpotifyAlbumTrackSimplified[]; fetchedAt: string; stale: boolean }

// Page Album (module 04) : tracklist complète via l'API Spotify, présents vs
// fantômes déterminés localement (getLocalSpotifyTrackIds, zéro appel réseau
// supplémentaire) — un fantôme cliqué sur "Télécharger" repasse par le
// pipeline spotDL existant (enqueueGhostTrackDownload crée d'abord la ligne
// tracks, cf. artistAlbum.ts).
export default function AlbumView({ albumSpotifyId, fallbackName, meta, onBack }: AlbumViewProps) {
  const [state, setState] = useState<LoadState>({ status: 'loading' })
  const [refreshing, setRefreshing] = useState(false)
  const [localIds, setLocalIds] = useState<Set<string>>(new Set())
  const [downloading, setDownloading] = useState<Set<string>>(new Set())

  function load(forceRefresh: boolean) {
    if (forceRefresh) setRefreshing(true)
    else setState({ status: 'loading' })
    window.despote
      .getAlbumTracks(albumSpotifyId, forceRefresh)
      .then((result) =>
        setState({ status: 'ready', tracks: result.tracks, fetchedAt: result.fetchedAt, stale: result.stale }),
      )
      .catch((err) => setState({ status: 'error', message: formatIpcError(err) }))
      .finally(() => setRefreshing(false))
  }

  useEffect(() => {
    load(false)
    window.despote.getLocalSpotifyTrackIds().then((ids) => setLocalIds(new Set(ids)))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [albumSpotifyId])

  async function handleDownload(spotifyTrackId: string) {
    setDownloading((prev) => new Set(prev).add(spotifyTrackId))
    try {
      const result = await window.despote.enqueueGhostTrackDownload(spotifyTrackId)
      if (result.enqueued) {
        await window.despote.startDownloads()
        setLocalIds((prev) => new Set(prev).add(spotifyTrackId))
      }
    } finally {
      setDownloading((prev) => {
        const next = new Set(prev)
        next.delete(spotifyTrackId)
        return next
      })
    }
  }

  const totalSeconds = state.status === 'ready' ? state.tracks.reduce((acc, t) => acc + t.duration_ms / 1000, 0) : 0

  return (
    <>
      <button className="view-back" onClick={onBack}>
        <ArrowLeft size={16} /> Retour
      </button>

      <div className="playlist-hero">
        {meta && (
          <div className="playlist-hero-cover">
            <SpotifyCover images={meta.images} size={160} alt="" />
          </div>
        )}
        <div className="playlist-hero-body">
          <h2 className="playlist-hero-title">{fallbackName}</h2>
          <p className="small-text">
            {meta && `${ALBUM_TYPE_LABEL[meta.albumType] ?? meta.albumType} • ${meta.releaseDate.slice(0, 4)} • `}
            {state.status === 'ready' &&
              `${state.tracks.length} titre${state.tracks.length > 1 ? 's' : ''} • ${formatDuration(Math.round(totalSeconds))}`}
          </p>
          <div className="playlist-hero-actions">
            <button onClick={() => load(true)} disabled={refreshing} title="Actualiser depuis Spotify">
              {refreshing ? <Spinner /> : <RefreshCw size={16} />} Actualiser
            </button>
          </div>
        </div>
      </div>

      {state.status === 'ready' && state.stale && (
        <p className="stale-banner small-text">
          Données du {new Date(state.fetchedAt).toLocaleDateString('fr-FR')} — réseau indisponible pour actualiser.
        </p>
      )}

      {state.status === 'loading' && (
        <div className="empty-state">
          <Spinner />
          <p className="small-text">Chargement de la tracklist...</p>
        </div>
      )}
      {state.status === 'error' && <p className="error-text">Erreur : {state.message}</p>}

      {state.status === 'ready' && (
        <table className="track-table album-track-table">
          <colgroup>
            <col style={{ width: 44 }} />
            <col />
            <col style={{ width: 90 }} />
            <col style={{ width: 56 }} />
          </colgroup>
          <thead>
            <tr>
              <th style={{ textAlign: 'right' }}>#</th>
              <th>Titre</th>
              <th style={{ textAlign: 'right' }}>Durée</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {state.tracks.map((t) => {
              const present = localIds.has(t.id)
              return (
                <tr key={t.id} className={present ? undefined : 'album-track-ghost'}>
                  <td style={{ textAlign: 'right' }}>{t.track_number}</td>
                  <td className="track-table-title">
                    <div className="track-cell-main">
                      <span className="track-cell-title">{t.name}</span>
                      <span className="track-cell-artist">{t.artists.map((a) => a.name).join(', ')}</span>
                    </div>
                  </td>
                  <td style={{ textAlign: 'right' }}>{formatDuration(Math.round(t.duration_ms / 1000))}</td>
                  <td style={{ textAlign: 'right' }}>
                    {present ? (
                      <Check size={16} aria-label="Déjà en bibliothèque" />
                    ) : downloading.has(t.id) ? (
                      <Spinner />
                    ) : (
                      <button className="track-row-icon-btn" onClick={() => handleDownload(t.id)} title="Télécharger">
                        <Download size={16} />
                      </button>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
    </>
  )
}
