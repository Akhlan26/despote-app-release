import { useEffect, useMemo, useRef, useState } from 'react'
import {
  CheckCircle,
  ChevronDown,
  ChevronRight,
  Download,
  LayoutGrid,
  List,
  Play,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Upload,
  XCircle,
} from 'lucide-react'
import { formatIpcError } from '../lib/format'
import { Spinner } from '../components/Indicators'
import RemoteCover from '../components/RemoteCover'
import ArtistImage from '../components/ArtistImage'
import type { ExternalArtistAlbum, DiscographyVerificationEntry } from '../../electron/preload'
import type { LibraryTrack } from '../lib/types'

interface ArtistViewProps {
  artistId: number
  artistName: string
  spotifyEnabled: boolean
  onGoToArtistsGrid: () => void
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
  ep: 'EP',
  compilation: 'Compilation',
}

type SectionKey = 'studio' | 'live' | 'compilations' | 'remix' | 'singles'

// Ordre d'affichage ET priorité de classification (module 12 §3) : dans
// l'esprit Roon/Apple Music, rien n'est jeté, tout est catégorisé —
// remplace l'ancien filtre qui masquait purement singles/EP.
const SECTION_DEFS: { key: SectionKey; label: string }[] = [
  { key: 'studio', label: 'Albums studio' },
  { key: 'live', label: 'Live' },
  { key: 'compilations', label: 'Compilations' },
  { key: 'remix', label: 'Remix / autres' },
  { key: 'singles', label: 'Singles & EP' },
]

// Live et Compilation priment sur le primary-type (un EP[Live] ou un
// Broadcast[Live] va en Live, pas en Singles & EP) : ordre de priorité choisi
// pour les rares cas à secondary-types multiples (ex. Amy Winehouse
// "Album[Compilation,Live]" → Live ici), pas prescrit par la doc — limite
// assumée et consignée dans le Journal des écarts du module 12. "Albums
// studio" n'est jamais vérifié explicitement : c'est le seul cas qui ne
// matche aucune des 4 règles précédentes (primary=Album, secondary vide).
//
// primaryType/secondaryTypes sont absents d'un résultat encore en cache
// depuis avant cette session (api_cache TTL 5 ans côté noyau comme plugin,
// cf. Journal du module 12, 30/07/2026 — bug réel trouvé en conditions
// réelles : "Cannot read properties of undefined (reading 'includes')") —
// repli sur album_type pour ces entrées legacy plutôt qu'un crash.
function classifyAlbum(album: ExternalArtistAlbum): SectionKey {
  const secondaryTypes = album.secondaryTypes ?? (album.album_type === 'compilation' ? ['Compilation'] : [])
  const primaryType =
    album.primaryType ?? (album.album_type === 'single' ? 'Single' : album.album_type === 'ep' ? 'EP' : 'Album')
  if (secondaryTypes.includes('Live')) return 'live'
  if (secondaryTypes.includes('Compilation')) return 'compilations'
  if (primaryType === 'Single' || primaryType === 'EP') return 'singles'
  if (secondaryTypes.length > 0) return 'remix'
  return 'studio'
}

// Regroupe par (nom normalisé + année de sortie) : plusieurs éditions
// régionales/remasters du même album partagent cette clé. Représentant
// affiché par défaut = celui avec le plus de titres (l'édition la plus
// complète), les autres restent accessibles via "Afficher toutes les
// éditions". Appliqué À L'INTÉRIEUR de chaque section (module 12 §3).
function groupByEdition(albums: ExternalArtistAlbum[]) {
  const byKey = new Map<string, ExternalArtistAlbum[]>()
  for (const album of albums) {
    const key = `${album.name.trim().toLowerCase()}::${album.release_date.slice(0, 4)}`
    const list = byKey.get(key) ?? []
    list.push(album)
    byKey.set(key, list)
  }
  return Array.from(byKey.values()).map((editions) => ({
    representative: [...editions].sort((a, b) => b.total_tracks - a.total_tracks)[0],
    editions,
  }))
}

// Un id d'album fourni par le noyau (discographie MusicBrainz,
// coreDiscography.ts) est un MBID de release-group — aucun fournisseur de
// fichier audio n'existe pour une source catalogue générique aujourd'hui
// (00_PHASE3_INDEX.md Q1 : l'acquisition hors source externe passe par le module
// 03, pas par un téléchargement automatique). Le bouton Télécharger n'a donc
// de sens que pour un album fourni par un plugin (id de forme différente).
const RECORDING_MBID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

type LoadState =
  | { status: 'loading' }
  | { status: 'not-linked' }
  | { status: 'error'; message: string }
  | { status: 'ready'; albums: ExternalArtistAlbum[]; fetchedAt: string; stale: boolean }

type RefreshImageState = 'idle' | 'loading' | 'success' | 'notFound'

// Vérification croisée (module 12) : compare les albums déjà chargés à
// iTunes/Deezer. Un état séparé de `state` (discographie) — l'un peut être
// 'ready' pendant que l'autre est encore 'idle' ou en cours.
type VerifyState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'disabled' }
  | { status: 'done'; checkedAt: string; entries: DiscographyVerificationEntry[] }

const VERIFY_STATUS_LABEL: Record<DiscographyVerificationEntry['status'], string> = {
  match: 'Concorde',
  diff: 'Divergence',
  missing: 'Introuvable ailleurs',
}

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
export default function ArtistView({ artistId, artistName, spotifyEnabled, onGoToArtistsGrid, onOpenAlbum, onPlayAlbum, onError }: ArtistViewProps) {
  const [state, setState] = useState<LoadState>({ status: 'loading' })
  const [refreshing, setRefreshing] = useState(false)
  const [showAllEditions, setShowAllEditions] = useState(false)
  const [viewMode, setViewMode] = useState<'tiles' | 'list'>('tiles')
  const [downloadingAlbums, setDownloadingAlbums] = useState<Set<string>>(new Set())
  const [loadingPlayAlbum, setLoadingPlayAlbum] = useState<string | null>(null)
  const [verifyState, setVerifyState] = useState<VerifyState>({ status: 'idle' })
  // Sections (module 12 §3) : "Albums studio" seule ouverte au chargement.
  const [openSections, setOpenSections] = useState<Set<SectionKey>>(new Set(['studio']))
  // Résolution paresseuse total_tracks + date précise (module 12 §5),
  // uniquement pour les albums des sections ouvertes — cf. l'effet plus bas.
  // Séparé de `state.albums` : ne modifie jamais le cache renvoyé par
  // getArtistDiscography, seulement l'affichage.
  const [albumSummaries, setAlbumSummaries] = useState<Map<string, { totalTracks: number; releaseDate: string }>>(
    new Map(),
  )
  // Ids déjà demandés à album:getSummary pour l'artiste courant — évite de
  // renvoyer la même requête réseau à chaque re-render tant que la réponse
  // n'est pas encore arrivée (albumSummaries ne le sait pas avant coup).
  const pendingSummaryIds = useRef<Set<string>>(new Set())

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
    setVerifyState({ status: 'idle' })
    setOpenSections(new Set(['studio']))
    setAlbumSummaries(new Map())
    pendingSummaryIds.current = new Set()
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

  // Catégorise en 5 sections (module 12 §3) puis regroupe par édition À
  // L'INTÉRIEUR de chaque section — le filtrage précédent (singles/EP
  // masqués au cache) est retiré : le cache api_cache contient toujours toute
  // la discographie, seul l'affichage catégorise. Une section vide n'apparaît
  // pas du tout dans le tableau retourné.
  const sections = useMemo(() => {
    if (state.status !== 'ready') return []
    const bySectionKey = new Map<SectionKey, ExternalArtistAlbum[]>()
    for (const album of state.albums) {
      const key = classifyAlbum(album)
      const list = bySectionKey.get(key) ?? []
      list.push(album)
      bySectionKey.set(key, list)
    }
    return SECTION_DEFS.map(({ key, label }) => ({
      key,
      label,
      albums: bySectionKey.get(key) ?? [],
      groups: groupByEdition(bySectionKey.get(key) ?? []),
    })).filter((s) => s.groups.length > 0)
  }, [state])

  const hasMultiEditionGroups = sections.some((s) => s.groups.some((g) => g.editions.length > 1))

  // Fusionne un album avec sa résolution paresseuse (total_tracks + date
  // précise, module 12 §5) si elle est arrivée — n'écrase jamais un
  // total_tracks déjà connu (ex. un album externe, cf. fetchArtistAlbums).
  function withSummary(album: ExternalArtistAlbum): ExternalArtistAlbum {
    const summary = albumSummaries.get(album.id)
    if (!summary) return album
    return {
      ...album,
      total_tracks: album.total_tracks > 0 ? album.total_tracks : summary.totalTracks,
      release_date: summary.releaseDate || album.release_date,
    }
  }

  function sectionAlbums(section: (typeof sections)[number]): ExternalArtistAlbum[] {
    const list = showAllEditions ? section.groups.flatMap((g) => g.editions) : section.groups.map((g) => g.representative)
    return list.map(withSummary)
  }

  const displayedAlbums = sections.flatMap(sectionAlbums)

  // Résolution paresseuse total_tracks + date précise (module 12 §5) :
  // uniquement pour les albums NOYAU (id = MBID) des sections OUVERTES —
  // "Albums studio" par défaut, ou toute autre section une fois dépliée par
  // l'utilisateur (openSections). Un album externe a déjà total_tracks, rien
  // à résoudre (album:getSummary renvoie null pour un id non-MBID, cf.
  // main.ts). pendingSummaryIds évite de renvoyer la même requête tant que la
  // réponse précédente n'est pas encore arrivée.
  useEffect(() => {
    if (state.status !== 'ready') return
    const openAlbums = sections.filter((s) => openSections.has(s.key)).flatMap((s) => s.albums)
    for (const album of openAlbums) {
      if (album.total_tracks > 0) continue
      if (!RECORDING_MBID_SHAPE.test(album.id)) continue
      if (albumSummaries.has(album.id) || pendingSummaryIds.current.has(album.id)) continue
      pendingSummaryIds.current.add(album.id)
      window.despote.getAlbumSummary(album.id).then((summary) => {
        if (!summary) return
        setAlbumSummaries((prev) => {
          const next = new Map(prev)
          next.set(album.id, summary)
          return next
        })
      })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, sections, openSections])

  function toggleSection(key: SectionKey) {
    setOpenSections((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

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

  // Vérification croisée (module 12) : compare les albums déjà affichés
  // (displayedAlbums, pas un second appel de discographie) à iTunes/Deezer.
  async function handleVerifyDiscography() {
    setVerifyState({ status: 'loading' })
    try {
      const result = await window.despote.verifyDiscography(
        artistId,
        displayedAlbums.map((a) => ({
          id: a.id,
          name: a.name,
          release_date: a.release_date,
          total_tracks: a.total_tracks,
        })),
      )
      if (!result.ok) {
        setVerifyState({ status: 'disabled' })
        return
      }
      setVerifyState({ status: 'done', checkedAt: result.checkedAt, entries: result.entries })
    } catch (err) {
      setVerifyState({ status: 'error', message: formatIpcError(err) })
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
      <nav className="breadcrumb">
        <button type="button" className="breadcrumb-link" onClick={onGoToArtistsGrid}>
          Artistes
        </button>
        <ChevronRight size={14} className="breadcrumb-sep" />
        <span className="breadcrumb-current">{artistName}</span>
      </nav>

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
                onClick={handleVerifyDiscography}
                disabled={verifyState.status === 'loading' || displayedAlbums.length === 0}
                title="Vérifier la discographie (compare à iTunes/Deezer)"
              >
                {verifyState.status === 'loading' ? <Spinner /> : <ShieldCheck size={16} />} Vérifier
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

      {verifyState.status === 'disabled' && (
        <p className="stale-banner small-text">
          Vérification indisponible : les sources propriétaires (Deezer/iTunes) sont désactivées dans les Réglages.
        </p>
      )}

      {verifyState.status === 'error' && <p className="error-text">Erreur de vérification : {verifyState.message}</p>}

      {verifyState.status === 'done' && (
        <div className="card" style={{ padding: '10px 14px', marginBottom: 12 }}>
          <p className="small-text">
            Vérifié le {new Date(verifyState.checkedAt).toLocaleString('fr-FR')} — comparé à iTunes/Deezer, pas à
            l'audio lui-même.
          </p>
          {verifyState.entries.filter((e) => e.status !== 'match').length === 0 ? (
            <p className="small-text">Aucune divergence trouvée sur {verifyState.entries.length} album(s) comparé(s).</p>
          ) : (
            <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
              {verifyState.entries
                .filter((e) => e.status !== 'match')
                .map((e) => (
                  <li key={e.albumId} className="small-text">
                    <strong>{VERIFY_STATUS_LABEL[e.status]}</strong> — {e.albumName}
                    {e.details ? ` (${e.details})` : ''}
                    {e.status === 'missing' ? ' (absent d\'iTunes et de Deezer)' : ''}
                  </li>
                ))}
            </ul>
          )}
        </div>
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
            Aucune source de discographie trouvée pour cet artiste (ni MusicBrainz, ni aucune source externe active) — probablement un
            artiste autoproduit absent de tout catalogue connu.
          </p>
        </div>
      )}

      {state.status === 'error' && <p className="error-text">Erreur : {state.message}</p>}

      {state.status === 'ready' && sections.length === 0 && (
        <div className="empty-state">
          <p className="small-text">Aucune sortie trouvée.</p>
        </div>
      )}

      {state.status === 'ready' &&
        sections.map((section) => {
          const albums = sectionAlbums(section)
          const isOpen = openSections.has(section.key)
          return (
            <div key={section.key} className="card discography-section" style={{ marginBottom: 12 }}>
              <button
                className="discography-section-header"
                onClick={() => toggleSection(section.key)}
                style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%', padding: '8px 4px' }}
              >
                {isOpen ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                <strong>{section.label}</strong>
                <span className="small-text">({albums.length})</span>
              </button>

              {isOpen && viewMode === 'tiles' && (
                <div className="playlists-grid">
                  {albums.map((album) => (
                    <div key={album.id} className="card playlist-card">
                      <button className="playlist-card-main" onClick={() => onOpenAlbum(album)}>
                        <RemoteCover
                          images={album.images}
                          size={160}
                          alt=""
                          coreAlbumContext={
                            RECORDING_MBID_SHAPE.test(album.id) ? { artistId, albumTitle: album.name } : undefined
                          }
                        />
                        <p className="playlist-card-name">{album.name}</p>
                        <span className="small-text">
                          {ALBUM_TYPE_LABEL[album.album_type] ?? album.album_type} • {album.release_date.slice(0, 4)}
                          {album.total_tracks > 0 && (
                            <>
                              {' '}
                              • {album.total_tracks} titre{album.total_tracks > 1 ? 's' : ''}
                            </>
                          )}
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
                        {spotifyEnabled && !RECORDING_MBID_SHAPE.test(album.id) && (
                          <button
                            onClick={() => handleDownloadAlbum(album)}
                            disabled={downloadingAlbums.has(album.id)}
                            title="Télécharger l'album"
                          >
                            {downloadingAlbums.has(album.id) ? <Spinner /> : <Download size={16} />}
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {isOpen && viewMode === 'list' && (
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
                    {albums.map((album) => (
                      <tr key={album.id} onClick={() => onOpenAlbum(album)}>
                        <td style={{ width: 44, paddingRight: 0 }}>
                          <RemoteCover
                            images={album.images}
                            size={40}
                            alt=""
                            coreAlbumContext={
                              RECORDING_MBID_SHAPE.test(album.id) ? { artistId, albumTitle: album.name } : undefined
                            }
                          />
                        </td>
                        <td className="track-table-title">
                          <span className="track-cell-title">{album.name}</span>
                        </td>
                        <td>{ALBUM_TYPE_LABEL[album.album_type] ?? album.album_type}</td>
                        <td style={{ textAlign: 'right' }}>{album.release_date.slice(0, 4)}</td>
                        <td style={{ textAlign: 'right' }}>{album.total_tracks > 0 ? album.total_tracks : '—'}</td>
                        <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }} onClick={(e) => e.stopPropagation()}>
                          <button
                            className="track-row-icon-btn"
                            onClick={() => handlePlayAlbum(album)}
                            disabled={loadingPlayAlbum === album.id}
                            title="Lire l'album"
                          >
                            {loadingPlayAlbum === album.id ? <Spinner /> : <Play size={16} />}
                          </button>{' '}
                          {spotifyEnabled && !RECORDING_MBID_SHAPE.test(album.id) && (
                            <button
                              className="track-row-icon-btn"
                              onClick={() => handleDownloadAlbum(album)}
                              disabled={downloadingAlbums.has(album.id)}
                              title="Télécharger l'album"
                            >
                              {downloadingAlbums.has(album.id) ? <Spinner /> : <Download size={16} />}
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          )
        })}
    </>
  )
}
