import { useEffect, useState } from 'react'
import { ArrowLeft, ChevronRight, Download, Pause, Play, RefreshCw } from 'lucide-react'
import { Spinner } from '../components/Indicators'
import RemoteCover from '../components/RemoteCover'
import TrackMenu from '../components/TrackMenu'
import { formatDuration, formatIpcError } from '../lib/format'
import type { ExternalAlbumTrackSimplified } from '../../electron/preload'
import type { LibraryTrack, PlaylistOption } from '../lib/types'

export interface AlbumMeta {
  images: { url: string }[]
  releaseDate: string
  albumType: string
  // Contexte noyau optionnel (module 12 §4/§4bis) : id ARTISTE LOCAL,
  // nécessaire à RemoteCover pour appliquer la chaîne de repli complète
  // (override > Cover Art Archive > pochette locale > portrait artiste, cf.
  // getAlbumCoverCore/coreDiscography.ts) plutôt qu'un simple fetch direct.
  // Non renseigné aujourd'hui par le seul appelant (App.tsx,
  // handleOpenAlbumFromDiscography) — hors périmètre de cette session, cf.
  // Journal des écarts du module 12 : sans lui, la pochette de la page Album
  // atteint quand même Cover Art Archive (étape 1), juste pas les étapes
  // 0/2/3 de la chaîne.
  coreArtistId?: number
}

interface AlbumViewProps {
  albumExternalId: string
  // Nom d'affichage toujours disponible (album Externe connu ou nom d'album
  // local si on arrive depuis TrackTable) — meta peut manquer (clic direct
  // depuis un titre local : on n'a alors que le nom, pas la pochette/l'année,
  // et on ne fait pas un appel API dédié juste pour ça, cf. l'échange sur la
  // minimisation des appels).
  fallbackName: string
  meta: AlbumMeta | null
  spotifyEnabled: boolean
  // Nom de l'artiste parent (null si on arrive depuis la bibliothèque/un titre,
  // pas depuis une page Artiste — dans ce cas le breadcrumb n'affiche qu'un
  // lien "← Retour" simple).
  artistName: string | null
  onBack: () => void
  onGoToArtistsGrid: () => void
  onGoToArtist: () => void

  playlists: PlaylistOption[]
  currentTrackId: number | null
  isPlaying: boolean
  onPlayAlbum: (tracks: LibraryTrack[], trackId: number, albumName: string) => void
  onTogglePlay: () => void
  onAddToQueue: (track: LibraryTrack) => void
  onAddToPlaylist: (playlistId: number, trackId: number) => void
  onDownloadTrack: (trackId: number) => void
  onDeleteTrack: (trackId: number) => void
}

const ALBUM_TYPE_LABEL: Record<string, string> = {
  album: 'Album',
  single: 'Single',
  ep: 'EP',
  compilation: 'Compilation',
}

// cf. ArtistView.tsx : un titre "fantôme" dont l'id est un MBID (discographie
// noyau, coreDiscography.ts) n'a aucun fournisseur de fichier audio — pas de
// bouton Télécharger fonctionnel à proposer pour celui-là.
const RECORDING_MBID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

type LoadState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; tracks: ExternalAlbumTrackSimplified[]; fetchedAt: string; stale: boolean }

// Page Album (module 04) : tracklist complete via l'API externe, presents vs
// fantômes déterminés localement (getTracksByExternalIds, zéro appel réseau
// supplémentaire) — un fantôme cliqué sur "Télécharger" repasse par le
  // pipeline de téléchargement existant (enqueueGhostTrackDownload crée d'abord la ligne
// tracks, cf. artistAlbum.ts). Une fois présent, un titre expose Lire (si
// déjà téléchargé) et le menu "..." (TrackMenu, comme TrackTable) — mêmes
// actions que dans une playlist.
export default function AlbumView({
  albumExternalId,
  fallbackName,
  meta,
  spotifyEnabled,
  artistName,
  onBack,
  onGoToArtistsGrid,
  onGoToArtist,
  playlists,
  currentTrackId,
  isPlaying,
  onPlayAlbum,
  onTogglePlay,
  onAddToQueue,
  onAddToPlaylist,
  onDownloadTrack,
  onDeleteTrack,
}: AlbumViewProps) {
  const [state, setState] = useState<LoadState>({ status: 'loading' })
  const [refreshing, setRefreshing] = useState(false)
  // Résolution external_id → titre LOCAL (id numérique, downloaded...) pour
  // les lignes déjà importées, quel que soit leur état de téléchargement
  // (upsertTrack crée la ligne AVANT que le fichier audio n'arrive, cf.
  // enqueueGhostTrackDownload/artistAlbum.ts) — une ligne présente ici mais
  // downloaded=false affiche encore le bouton Télécharger, via TrackMenu.
  const [localTracks, setLocalTracks] = useState<Map<string, LibraryTrack>>(new Map())
  const [downloading, setDownloading] = useState<Set<string>>(new Set())
  // Présélection au simple clic, même mécanique que TrackTable.tsx (clic =
  // surbrillance accent, double-clic = lecture) : par défaut (rien cliqué
  // depuis le dernier changement de piste), c'est le titre EN COURS DE
  // LECTURE qui la porte, cf. effectiveSelectedId plus bas. Indexée par id
  // EXTERNE (t.id, toujours présent) plutôt que l'id local (absent pour un
  // titre fantôme jamais téléchargé).
  const [selectedExternalId, setSelectedExternalId] = useState<string | null>(null)
  useEffect(() => setSelectedExternalId(null), [albumExternalId])
  useEffect(() => setSelectedExternalId(null), [currentTrackId])

  function load(forceRefresh: boolean) {
    if (forceRefresh) setRefreshing(true)
    else setState({ status: 'loading' })
    window.despote
      .getAlbumTracks(albumExternalId, forceRefresh)
      .then(async (result) => {
        setState({ status: 'ready', tracks: result.tracks, fetchedAt: result.fetchedAt, stale: result.stale })
        const local = await window.despote.getTracksByExternalIds(result.tracks.map((t) => t.id))
        setLocalTracks(new Map(local.map((t) => [t.externalId, t])))
      })
      .catch((err) => setState({ status: 'error', message: formatIpcError(err) }))
      .finally(() => setRefreshing(false))
  }

  useEffect(() => {
    load(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [albumExternalId])

  async function handleDownload(externalTrackId: string) {
    setDownloading((prev) => new Set(prev).add(externalTrackId))
    try {
      const result = await window.despote.enqueueGhostTrackDownload(externalTrackId)
      if (result.enqueued) {
        await window.despote.startDownloads()
        const [created] = await window.despote.getTracksByExternalIds([externalTrackId])
        if (created) setLocalTracks((prev) => new Map(prev).set(created.externalId, created))
      }
    } finally {
      setDownloading((prev) => {
        const next = new Set(prev)
        next.delete(externalTrackId)
        return next
      })
    }
  }

  function handlePlay(trackId: number) {
    if (state.status !== 'ready') return
    const ordered = state.tracks
      .map((t) => localTracks.get(t.id))
      .filter((t): t is LibraryTrack => !!t && t.downloaded)
    onPlayAlbum(ordered, trackId, fallbackName)
  }

  const totalSeconds = state.status === 'ready' ? state.tracks.reduce((acc, t) => acc + t.duration_ms / 1000, 0) : 0

  // Id externe du titre EN COURS DE LECTURE (s'il appartient à cet album) :
  // sert de présélection par défaut, même principe que TrackTable.tsx.
  const currentExternalId =
    state.status === 'ready' ? (state.tracks.find((t) => localTracks.get(t.id)?.id === currentTrackId)?.id ?? null) : null
  const effectiveSelectedId = selectedExternalId ?? currentExternalId

  return (
    <>
      {artistName ? (
        <nav className="breadcrumb">
          <button type="button" className="breadcrumb-link" onClick={onGoToArtistsGrid}>
            Artistes
          </button>
          <ChevronRight size={14} className="breadcrumb-sep" />
          <button type="button" className="breadcrumb-link" onClick={onGoToArtist}>
            {artistName}
          </button>
          <ChevronRight size={14} className="breadcrumb-sep" />
          <span className="breadcrumb-current">{fallbackName}</span>
        </nav>
      ) : (
        <button className="view-back" onClick={onBack}>
          <ArrowLeft size={16} /> Retour
        </button>
      )}

      <div className="playlist-hero">
        {meta && (
          <div className="playlist-hero-cover">
            <RemoteCover
              images={meta.images}
              size={160}
              alt=""
              coreAlbumContext={
                meta.coreArtistId != null ? { artistId: meta.coreArtistId, albumTitle: fallbackName } : undefined
              }
            />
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
            <button onClick={() => load(true)} disabled={refreshing} title="Actualiser depuis le fournisseur">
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
            <col style={{ width: 90 }} />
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
              const local = localTracks.get(t.id)
              return (
                <tr
                  key={t.id}
                  className={
                    [
                      local && local.id === currentTrackId ? 'active' : null,
                      t.id === effectiveSelectedId ? 'selected' : null,
                      local ? null : 'album-track-ghost',
                    ]
                      .filter(Boolean)
                      .join(' ') || undefined
                  }
                  onClick={() => setSelectedExternalId(t.id)}
                  // Double-clic = lecture directe (comme le bouton Lire), même
                  // convention que TrackTable.tsx : rien à télécharger, pas de
                  // stopPropagation nécessaire sur les boutons enfants.
                  onDoubleClick={() =>
                    local?.downloaded && (local.id === currentTrackId ? onTogglePlay() : handlePlay(local.id))
                  }
                >
                  <td style={{ textAlign: 'right' }}>{t.track_number}</td>
                  <td className="track-table-title">
                    <div className="track-cell-main">
                      <span className="track-cell-title">{t.name}</span>
                      <span className="track-cell-artist">{t.artists.map((a) => a.name).join(', ')}</span>
                    </div>
                  </td>
                  <td style={{ textAlign: 'right' }}>{formatDuration(Math.round(t.duration_ms / 1000))}</td>
                  <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                    {local ? (
                      <>
                        {local.downloaded && (
                          <button
                            className="track-row-icon-btn"
                            onClick={() => (local.id === currentTrackId ? onTogglePlay() : handlePlay(local.id))}
                            title={local.id === currentTrackId && isPlaying ? 'Pause' : 'Lire'}
                          >
                            {local.id === currentTrackId && isPlaying ? <Pause size={16} /> : <Play size={16} />}
                          </button>
                        )}{' '}
                        <TrackMenu
                          track={local}
                          playlists={playlists}
                          spotifyEnabled={spotifyEnabled}
                          onAddToQueue={onAddToQueue}
                          onAddToPlaylist={onAddToPlaylist}
                          onDownload={() => onDownloadTrack(local.id)}
                          onDelete={() => onDeleteTrack(local.id)}
                        />
                      </>
                    ) : downloading.has(t.id) ? (
                      <Spinner />
                    ) : RECORDING_MBID_SHAPE.test(t.id) ? (
                      <span className="small-text" title="Aucune source de téléchargement pour ce titre (catalogue MusicBrainz)">
                        —
                      </span>
                    ) : spotifyEnabled ? (
                      <button className="track-row-icon-btn" onClick={() => handleDownload(t.id)} title="Télécharger">
                        <Download size={16} />
                      </button>
                    ) : (
                      <span className="small-text" title="Plugin Spotify désactivé">
                        —
                      </span>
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
