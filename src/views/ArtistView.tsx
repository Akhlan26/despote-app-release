import { useEffect, useMemo, useState } from 'react'
import { ArrowLeft, CheckCircle, Download, LayoutGrid, List, Play, RefreshCw, Trash2, Upload, XCircle } from 'lucide-react'
import { formatIpcError } from '../lib/format'
import { Spinner } from '../components/Indicators'
import RemoteCover from '../components/RemoteCover'
import ArtistImage from '../components/ArtistImage'
import type { ExternalArtistAlbum } from '../../plugins/external/api'
import type { LibraryTrack } from '../lib/types'

interface ArtistViewProps {
  artistId: number
  artistName: string
  onBack: () => void
  onOpenAlbum: (album: ExternalArtistAlbum) => void
  onPlayAlbum: (tracks: LibraryTrack[], trackId: number, albumName: string) => void
  // Rituel des 5 failles (28/07/2026) : un échec réseau/rate-limit pendant
  // Télécharger/Lire l'album (getAlbumTracks) était avalé silencieusement
  // (spinner qui s'arrête, aucun message) — contrairement à `load()`
  // ci-dessous, qui affiche déjà une erreur claire au chargement de la page.
  onError: (message: string) => void
}

const ALBUM_TYPE_LABEL: Record<ExternalArtistAlbum['album_type'], string> = {
  album: 'Album',
  single: 'Single',
  compilation: 'Compilation',
}

type LoadState =
  | { status: 'loading' }
  | { status: 'not-linked' }
  | { status: 'error'; message: string }
  | { status: 'ready'; albums: ExternalArtistAlbum[]; fetchedAt: string; stale: boolean }

type RefreshImageState = 'idle' | 'loading' | 'success' | 'notFound'

interface ArtistImageCredit {
  source: string
  attribution?: { author?: string; license?: string; licenseUrl?: string; sourceUrl?: string }
}

// Nom lisible de la source d'un portrait. Sert à deux choses : créditer les
// images sous licence CC (Commons/Wikipédia), et rendre visible d'un coup
// d'œil quelles images proviennent d'une source propriétaire — l'information
// à connaître avant toute distribution commerciale de l'app.
const IMAGE_SOURCE_LABEL: Record<string, string> = {
  'musicbrainz-commons': 'Wikimedia Commons',
  wikipedia: 'Wikipédia',
  theaudiodb: 'TheAudioDB',
  discogs: 'Discogs',
  deezer: 'Deezer',
  itunes: 'Apple Music',
}

// Page Artiste (module 04) : discographie complete via l'API externe (cache
// 7j côté main process, cf. artistAlbum.ts) — y compris les albums absents de
// la bibliothèque locale, jamais téléchargés. Le dédoublonnage cosmétique par
// édition (§5 du doc : "le même album existe en 3 éditions régionales") est
// purement un regroupement d'affichage, aucune donnée n'est modifiée ni
// masquée définitivement — le toggle "afficher toutes les éditions" révèle le
// jeu complet à tout moment.
export default function ArtistView({ artistId, artistName, onBack, onOpenAlbum, onPlayAlbum, onError }: ArtistViewProps) {
  const [state, setState] = useState<LoadState>({ status: 'loading' })
  const [refreshing, setRefreshing] = useState(false)
  const [showAllEditions, setShowAllEditions] = useState(false)
  const [viewMode, setViewMode] = useState<'tiles' | 'list'>('tiles')
  const [downloadingAlbums, setDownloadingAlbums] = useState<Set<string>>(new Set())
  const [loadingPlayAlbum, setLoadingPlayAlbum] = useState<string | null>(null)

  // Gestion du portrait d'artiste
  const [customImage, setCustomImage] = useState(false)
  const [refreshImageState, setRefreshImageState] = useState<RefreshImageState>('idle')
  const [settingCustomImage, setSettingCustomImage] = useState(false)
  const [removingCustomImage, setRemovingCustomImage] = useState(false)
  // Crédits du portrait (auteur + licence). Obligatoire pour les images
  // Wikimedia Commons, dont les licences CC exigent de citer l'auteur dès
  // qu'on redistribue l'image — donc dès que l'app sort du strict usage privé.
  const [imageCredit, setImageCredit] = useState<ArtistImageCredit | null>(null)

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

  // Réinitialise l'indicateur de rafraîchissement du portrait quand on change
  // d'artiste.
  useEffect(() => {
    setRefreshImageState('idle')
  }, [artistId])

  // Les crédits sont lus dans le .meta du cache disque, donc APRÈS que le
  // pipeline a téléchargé l'image. On les relit aussi après un
  // rafraîchissement manuel, qui peut changer de source (et donc de licence).
  useEffect(() => {
    let cancelled = false
    window.despote
      .getArtistImageCredit(artistId)
      .then((credit) => {
        if (!cancelled) setImageCredit(credit)
      })
      .catch(() => {
        if (!cancelled) setImageCredit(null)
      })
    return () => {
      cancelled = true
    }
  }, [artistId, refreshImageState])

  // Regroupe par (nom normalisé + année de sortie) : plusieurs éditions
  // régionales/remasters du même album partagent cette clé. Représentant
  // affiché par défaut = celui avec le plus de titres (l'édition la plus
  // complète), les autres restent accessibles via le toggle.
  const groups = useMemo(() => {
    if (state.status !== 'ready') return []
    const byKey = new Map<string, ExternalArtistAlbum[]>()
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

  // Rafraîchit le portrait de l'artiste : vide les caches et relance le
  // pipeline de résolution (externe en dernier recours). Affiche un ✔ vert
  // si trouvé, ✖ rouge si aucune source n'a abouti.
  async function handleRefreshImage() {
    setRefreshImageState('loading')
    try {
      const result = await window.despote.refreshImage(artistId)
      if (result.ok) {
        setRefreshImageState(result.found ? 'success' : 'notFound')
      } else {
        setRefreshImageState('idle')
      }
    } catch {
      setRefreshImageState('idle')
    }
  }

  // Ouvre le sélecteur de fichier pour choisir un portrait personnalisé.
  // Le fichier est copié côté main process (artist-custom/). En cas de succès,
  // on efface l'éventuel indicateur de rafraîchissement (✔/✖) précédent.
  async function handleSetCustomImage() {
    setSettingCustomImage(true)
    try {
      const result = await window.despote.setCustomImage(artistId)
      if (result.ok) {
        setCustomImage(true)
        setRefreshImageState('idle')
      }
    } catch {
      // Annulation du picker ou erreur silencieuse (le dialog est géré côté main)
    } finally {
      setSettingCustomImage(false)
    }
  }

  // Supprime le portrait personnalisé : le pipeline retombe sur les sources
  // API (TheAudioDB, MusicBrainz, etc.) puis externe en dernier recours.
  async function handleRemoveCustomImage() {
    setRemovingCustomImage(true)
    try {
      const result = await window.despote.removeCustomImage(artistId)
      if (result.ok) {
        setCustomImage(false)
      }
    } catch {
      // Silencieux
    } finally {
      setRemovingCustomImage(false)
    }
  }

  // Télécharge tout l'album en un clic depuis la discographie : même
  // pipeline que le téléchargement titre par titre de la page Album
  // (enqueueGhostTrackDownload par titre manquant + un seul startDownloads),
  // pas de nouvelle route main process dédiée.
  async function handleDownloadAlbum(album: ExternalArtistAlbum) {
    setDownloadingAlbums((prev) => new Set(prev).add(album.id))
    try {
      const { tracks } = await window.despote.getAlbumTracks(album.id)
      const local = await window.despote.getTracksByExternalIds(tracks.map((t) => t.id))
      const localIds = new Set(local.map((t) => t.externalId))
      const missing = tracks.filter((t) => !localIds.has(t.id))
      for (const t of missing) {
        await window.despote.enqueueGhostTrackDownload(t.id)
      }
      if (missing.length > 0) await window.despote.startDownloads()
    } catch (err) {
      onError(formatIpcError(err))
    } finally {
      setDownloadingAlbums((prev) => {
        const next = new Set(prev)
        next.delete(album.id)
        return next
      })
    }
  }

  // Lecture directe (une fois téléchargé) : résout la tracklist vers les
  // titres locaux réellement téléchargés, dans l'ordre des pistes — rien à
  // jouer tant qu'aucun titre de l'album n'a de fichier audio.
  async function handlePlayAlbum(album: ExternalArtistAlbum) {
    setLoadingPlayAlbum(album.id)
    try {
      const { tracks } = await window.despote.getAlbumTracks(album.id)
      const local = await window.despote.getTracksByExternalIds(tracks.map((t) => t.id))
      const byExternalId = new Map<string, LibraryTrack>(local.map((t) => [t.externalId, t]))
      const ordered = tracks.map((t) => byExternalId.get(t.id)).filter((t): t is LibraryTrack => !!t?.downloaded)
      if (ordered.length > 0) onPlayAlbum(ordered, ordered[0].id, album.name)
    } catch (err) {
      onError(formatIpcError(err))
    } finally {
      setLoadingPlayAlbum(null)
    }
  }

  // Icône du bouton de rafraîchissement du portrait selon l'état courant.
  function renderRefreshImageIcon() {
    switch (refreshImageState) {
      case 'loading':
        return <RefreshCw size={14} className="animate-spin" />
      case 'success':
        return <CheckCircle size={14} color="#16a34a" />
      case 'notFound':
        return <XCircle size={14} color="#dc2626" />
      default:
        return <RefreshCw size={14} />
    }
  }

  function refreshImageTooltip(): string {
    switch (refreshImageState) {
      case 'loading':
        return 'Recherche du portrait…'
      case 'success':
        return 'Portrait trouvé et mis à jour'
      case 'notFound':
        return 'Aucune source n\'a trouvé de portrait'
      default:
        return 'Rafraichir le portrait depuis le fournisseur'
    }
  }

  return (
    <>
      <button className="view-back" onClick={onBack}>
        <ArrowLeft size={16} /> Retour
      </button>

      <div className="playlist-hero">
        <div className="playlist-hero-cover">
          <ArtistImage artistId={artistId} size={160} alt="" />
          {/* Boutons de gestion du portrait d'artiste */}
          <div style={{ display: 'flex', gap: 4, justifyContent: 'center', marginTop: 6 }}>
            <button
              onClick={handleRefreshImage}
              disabled={refreshImageState === 'loading'}
              title={refreshImageTooltip()}
            >
              {renderRefreshImageIcon()}
            </button>
            <button
              onClick={handleSetCustomImage}
              disabled={settingCustomImage}
              title="Définir un portrait personnalisé…"
            >
              {settingCustomImage ? <Spinner /> : <Upload size={14} />}
            </button>
            {customImage && (
              <button
                onClick={handleRemoveCustomImage}
                disabled={removingCustomImage}
                title="Supprimer le portrait personnalisé"
              >
                {removingCustomImage ? <Spinner /> : <Trash2 size={14} />}
              </button>
            )}
          </div>
          {imageCredit && !customImage && (
            <p className="artist-image-credit">
              {IMAGE_SOURCE_LABEL[imageCredit.source] ?? imageCredit.source}
              {imageCredit.attribution?.author ? ` — ${imageCredit.attribution.author}` : ''}
              {imageCredit.attribution?.license ? ` (${imageCredit.attribution.license})` : ''}
            </p>
          )}
        </div>
        <div className="playlist-hero-body">
          <h2 className="playlist-hero-title">{artistName}</h2>
          {state.status === 'ready' && (
            <div className="playlist-hero-actions">
              <button onClick={() => load(true)} disabled={refreshing} title="Actualiser depuis le fournisseur">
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
            Aucun identifiant externe connu pour cet artiste (jamais importé avec ses métadonnées) — impossible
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
                <RemoteCover images={album.images} size={160} alt="" />
                <p className="playlist-card-name">{album.name}</p>
                <span className="small-text">
                  {ALBUM_TYPE_LABEL[album.album_type] ?? album.album_type} • {album.release_date.slice(0, 4)} •{' '}
                  {album.total_tracks} titre{album.total_tracks > 1 ? 's' : ''}
                </span>
              </button>
              <div className="playlist-card-actions">
                <button
                  onClick={() => handlePlayAlbum(album)}
                  disabled={loadingPlayAlbum === album.id}
                  title="Lire l'album"
                >
                  {loadingPlayAlbum === album.id ? <Spinner /> : <Play size={16} />}
                </button>
                <button
                  onClick={() => handleDownloadAlbum(album)}
                  disabled={downloadingAlbums.has(album.id)}
                  title="Télécharger l'album"
                >
                  {downloadingAlbums.has(album.id) ? <Spinner /> : <Download size={16} />}
                </button>
              </div>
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
            <col style={{ width: 64 }} />
            <col style={{ width: 90 }} />
          </colgroup>
          <thead>
            <tr>
              <th colSpan={2}>Titre</th>
              <th>Type</th>
              <th style={{ textAlign: 'right' }}>Année</th>
              <th style={{ textAlign: 'right' }}>Titres</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {displayedAlbums.map((album) => (
              <tr key={album.id} onClick={() => onOpenAlbum(album)}>
                <td style={{ width: 44, paddingRight: 0 }}>
                  <RemoteCover images={album.images} size={40} alt="" />
                </td>
                <td className="track-table-title">
                  <span className="track-cell-title">{album.name}</span>
                </td>
                <td>{ALBUM_TYPE_LABEL[album.album_type] ?? album.album_type}</td>
                <td style={{ textAlign: 'right' }}>{album.release_date.slice(0, 4)}</td>
                <td style={{ textAlign: 'right' }}>{album.total_tracks}</td>
                <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }} onClick={(e) => e.stopPropagation()}>
                  <button
                    className="track-row-icon-btn"
                    onClick={() => handlePlayAlbum(album)}
                    disabled={loadingPlayAlbum === album.id}
                    title="Lire l'album"
                  >
                    {loadingPlayAlbum === album.id ? <Spinner /> : <Play size={16} />}
                  </button>{' '}
                  <button
                    className="track-row-icon-btn"
                    onClick={() => handleDownloadAlbum(album)}
                    disabled={downloadingAlbums.has(album.id)}
                    title="Télécharger l'album"
                  >
                    {downloadingAlbums.has(album.id) ? <Spinner /> : <Download size={16} />}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  )
}
