import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ListMusic } from 'lucide-react'
import OnboardingWizard from './components/OnboardingWizard'
import { Spinner } from './components/Indicators'
import Sidebar, { type ViewMode } from './components/Sidebar'
import TrackTable from './components/TrackTable'
import PlayerBar from './components/PlayerBar'
import NowPlayingView from './components/NowPlayingView'
import QueuePanel from './components/QueuePanel'
import PlaylistsGrid from './components/PlaylistsGrid'
import ArtistsGrid from './components/ArtistsGrid'
import DuplicatesView from './components/DuplicatesView'
import AchievementsView from './components/AchievementsView'
import SettingsView from './views/SettingsView'
import SourcesSection from './components/SourcesSection'
import PlaylistView from './views/PlaylistView'
import ArtistView from './views/ArtistView'
import AlbumView, { type AlbumMeta } from './views/AlbumView'
import type { ExternalArtistAlbum } from '../electron/preload'
import { usePlayback, type ResumeState } from './hooks/usePlayback'
import { useMediaSession } from './hooks/useMediaSession'
import { useTheme } from './hooks/useTheme'
import { useYoutubeCookiesBrowser } from './hooks/useYoutubeCookiesBrowser'
import { useArtistImageSources } from './hooks/useArtistImageSources'
import { shuffleArray } from './lib/shuffle'
import { formatIpcError } from './lib/format'
import { withViewTransition } from './lib/viewTransition'
import type { LibraryTrack, PlaylistInfo, PlaylistOption } from './lib/types'
import type { UpdateStatus } from '../electron/preload'

interface PlaybackContext {
  type: 'library' | 'playlist' | 'album'
  playlistId: number | null
  // Uniquement pour type 'album' — étiquette "Suivant depuis" (cf.
  // upNextContextLabel), une lecture d'album n'a pas de playlistId à résoudre.
  albumName?: string
  originalIds: number[]
  activeIds: number[]
}

interface PersistedPlaybackState {
  currentTrackId: number | null
  currentTimeSeconds: number
  queueIds: number[]
  shuffle: boolean
  context: PlaybackContext | null
}

const LOOKAHEAD_DOWNLOAD_WINDOW = 8
const APP_STATE_KEY = 'playback'

interface AppProps {
  activeProfile: { id: string; name: string }
  onSwitchProfile: () => void
}

export default function App({ activeProfile, onSwitchProfile }: AppProps) {
  // null tant qu'on n'a pas encore demandé au main process si un Client ID
  // est déjà configuré : évite un flash de l'app normale avant de basculer
  // sur le wizard au tout premier lancement.
  const [wizardOpen, setWizardOpen] = useState<boolean | null>(null)
  // Distingue le premier lancement (bloquant, pas de bouton Annuler) d'une
  // réouverture volontaire depuis Réglages → "Modifier ma clé externe".
  const [wizardCancelable, setWizardCancelable] = useState(false)
  // Chemin choisi à l'écran 1 du wizard (cf. OnboardingWizard.tsx) — 'local'
  // = bibliothèque sans plugin externe (sources dossier/SFTP du module 03
  // uniquement) ; 'plugin' = connexion réussie à un plugin externe (externe
  // aujourd'hui). Ces deux valeurs doivent rester distinctes (cf. le
  // commentaire de OnboardingWizardProps.onComplete — un renommage global les
  // avait fait collisionner par le passé).
  // null = jamais décidé (profil créé avant ce champ, ou onboarding pas fini).
  const [onboardingSource, setOnboardingSource] = useState<'plugin' | 'local' | null>(null)

  const [electronVersion, setElectronVersion] = useState<string | null>(null)
  const [updateStatus, setUpdateStatus] = useState<UpdateStatus | null>(null)
  const [dbHealth, setDbHealth] = useState<
    { encrypted: boolean; tables: string[]; trackCount: number } | 'error' | null
  >(null)
  const [backupStatus, setBackupStatus] = useState<{
    lastBackupAt: string | null
    lastBackupOk: boolean | null
    lastBackupError: string | null
    destination: string
  } | null>(null)
  const [backupInProgress, setBackupInProgress] = useState(false)
  const [backupActionError, setBackupActionError] = useState<string | null>(null)
  const [restoreInProgress, setRestoreInProgress] = useState(false)
  const [restoreMessage, setRestoreMessage] = useState<string | null>(null)
  // Choix Fusionner/Remplacer/Annuler affiché quand runRestore renvoie
  // needs-confirmation (profil actif non vide) — remplace l'ancien
  // window.confirm() binaire, cf. l'overlay juste avant <Sidebar>.
  const [restoreChoice, setRestoreChoice] = useState<{ filePath: string; message: string } | null>(null)
  const [sources, setSources] = useState<Awaited<ReturnType<typeof window.despote.listSources>>>([])
  const [scanningSourceId, setScanningSourceId] = useState<number | null>(null)
  const [sourceScanProgress, setSourceScanProgress] = useState<Parameters<
    Parameters<typeof window.despote.onSourceScanProgress>[0]
  >[0] | null>(null)
  const [sourceScanResult, setSourceScanResult] = useState<
    NonNullable<Awaited<ReturnType<typeof window.despote.scanSource>>['summary']> | null
  >(null)
  const [sourceScanError, setSourceScanError] = useState<string | null>(null)
  const [connected, setConnected] = useState(false)
  const [authError, setAuthError] = useState<string | null>(null)
  const [loggingIn, setLoggingIn] = useState(false)
  const [importing, setImporting] = useState(false)
  const [importResult, setImportResult] = useState<{
    playlistsImported: number
    playlistsSkipped: { name: string; reason: string }[]
    totalTracksInLibrary: number
  } | null>(null)
  const [importError, setImportError] = useState<string | null>(null)
  const [syncing, setSyncing] = useState(false)
  const [syncResult, setSyncResult] = useState<{
    playlistsFastPathSkipped: number
    playlistsRefetched: number
    playlistsSkipped: { name: string; reason: string }[]
    likedTracksAdded: number
    likedTracksRemoved: number
    totalTracksInLibrary: number
  } | null>(null)
  const [syncError, setSyncError] = useState<string | null>(null)
  const [reconciling, setReconciling] = useState(false)
  const [reconcileResult, setReconcileResult] = useState<{ likedTracksAdded: number; likedTracksRemoved: number } | null>(
    null,
  )
  const [reconcileError, setReconcileError] = useState<string | null>(null)
  const [syncingDiscographies, setSyncingDiscographies] = useState(false)
  const [syncDiscographiesResult, setSyncDiscographiesResult] = useState<{
    reason: 'done' | 'rate-limited' | 'already-running'
    total: number
    synced: number
    skipped: number
    retryAfterSeconds?: number
  } | null>(null)
  const [syncDiscographiesError, setSyncDiscographiesError] = useState<string | null>(null)
  const [plugins, setPlugins] = useState<{ id: string; version: string; displayName: string | null; description: string | null; enabled: boolean }[]>([])
  const spotifyEnabled = useMemo(() => plugins.some((p) => p.id === 'spotify' && p.enabled), [plugins])
  // Affiché juste après un import déclenché depuis l'état vide de la
  // bibliothèque (pas depuis Réglages → réimporter, pour ne pas relancer ce
  // choix à chaque réimport d'un utilisateur déjà installé).
  const [postImportChoiceOpen, setPostImportChoiceOpen] = useState(false)

  const [downloadStatus, setDownloadStatus] = useState<{
    pending: number
    failed: number
    totalTracks: number
    downloadedTracks: number
    isDownloading: boolean
  } | null>(null)
  const [lastProgress, setLastProgress] = useState<{
    title: string
    artist: string
    status: 'downloading' | 'completed' | 'failed'
    error?: string
  } | null>(null)
  const [finishedReason, setFinishedReason] = useState<string | null>(null)
  const [rateLimitedSeconds, setRateLimitedSeconds] = useState<number | null>(null)
  // reason === 'error' : échec inattendu (ex. outil de téléchargement introuvable,
  // panne réseau lors du rattrapage de métadonnées) — cf. le commentaire de
  // StopReason 'error' dans downloadManager.ts. Sans ce message, l'utilisateur
  // ne voyait rien du tout quand ce cas se produisait.
  const [finishedErrorMessage, setFinishedErrorMessage] = useState<string | null>(null)
  const [failedTracks, setFailedTracks] = useState<
    { externalId: string; title: string; artist: string; error: string }[]
  >([])
  // Plusieurs titres à la fois (CONCURRENT_DOWNLOADS=3 côté main process) :
  // une roue par titre réellement en cours, pas un seul indicateur global.
  const [downloadingNow, setDownloadingNow] = useState<Record<number, { title: string; artist: string }>>({})

  const [playlists, setPlaylists] = useState<PlaylistInfo[]>([])
  const [playlistProgress, setPlaylistProgress] = useState<
    Record<
      number,
      { title: string; artist: string; status: 'copied' | 'failed' | 'up-to-date'; error?: string; remaining: number }
    >
  >({})
  const [playlistDownloadingNow, setPlaylistDownloadingNow] = useState<
    Record<number, { title: string; artist: string }[]>
  >({})
  const [playlistFailedTracks, setPlaylistFailedTracks] = useState<
    Record<number, { title: string; artist: string; error: string }[]>
  >({})
  // Même logique que finishedErrorMessage mais par playlist (cf. le
  // commentaire de PlaylistStopReason 'error' dans playlistDownload.ts).
  const [playlistErrorMessages, setPlaylistErrorMessages] = useState<Record<number, string>>({})
  const [newPlaylistName, setNewPlaylistName] = useState('')
  const [renamingPlaylistId, setRenamingPlaylistId] = useState<number | null>(null)
  const [renameValue, setRenameValue] = useState('')

  // Ces refresh* et les helpers ci-dessous sont en useCallback (deps stables)
  // pour garder une référence identique d'un rendu à l'autre : c'est ce qui
  // permet aux enfants mémoïsés (TrackTable surtout) de NE PAS se re-rendre à
  // chaque tick de lecture (~4×/s) ou à chaque événement de téléchargement.
  const refreshDownloadStatus = useCallback(() => {
    window.despote.downloadStatus().then(setDownloadStatus)
  }, [])

  // Throttle "trailing" du rafraîchissement des compteurs de téléchargement :
  // avec 3 workers en parallèle qui émettent plusieurs événements par titre,
  // appeler refreshDownloadStatus() (IPC + 4 COUNT(*) sur la table tracks) à
  // chaque événement saturait le renderer — c'était le vrai coût "l'app est
  // lente en téléchargeant". On coalesce les rafales en un seul rafraîchissement
  // par fenêtre (~700 ms) : les chiffres restent quasi temps réel sans marteler
  // la base ni re-rendre App en boucle.
  const downloadRefreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const scheduleDownloadStatusRefresh = useCallback(() => {
    if (downloadRefreshTimer.current) return
    downloadRefreshTimer.current = setTimeout(() => {
      downloadRefreshTimer.current = null
      refreshDownloadStatus()
    }, 700)
  }, [refreshDownloadStatus])

  const refreshFailedTracks = useCallback(() => {
    window.despote.listFailedDownloads().then(setFailedTracks)
  }, [])

  const refreshPlaylists = useCallback(() => {
    window.despote.listPlaylists().then(setPlaylists)
  }, [])

  const refreshPlaylistFailedTracks = useCallback((playlistId: number) => {
    window.despote
      .listPlaylistFailed(playlistId)
      .then((tracks) => setPlaylistFailedTracks((prev) => ({ ...prev, [playlistId]: tracks })))
  }, [])

  const [libraryTracks, setLibraryTracks] = useState<LibraryTrack[]>([])
  // Distingue "pas encore chargé" de "chargé et vide" — sans ça, l'état vide
  // initial de libraryTracks (avant la résolution de getTracks() au montage)
  // ferait flasher le CTA d'import à un utilisateur connecté qui a déjà une
  // bibliothèque bien remplie, le temps que le vrai chargement arrive.
  const [libraryLoaded, setLibraryLoaded] = useState(false)
  // Toutes les pistes jamais chargées (bibliothèque, playlists parcourues) :
  // permet de résoudre le titre en cours / la file / le contexte de lecture
  // sans dépendre de la liste actuellement affichée (qui peut être filtrée
  // par une recherche ou être celle d'une autre playlist).
  const [trackCache, setTrackCache] = useState<Map<number, LibraryTrack>>(new Map())
  const [currentTrackId, setCurrentTrackId] = useState<number | null>(null)
  const [queue, setQueue] = useState<LibraryTrack[]>([])
  const [queueOpen, setQueueOpen] = useState(false)
  const [toasts, setToasts] = useState<{ id: number; message: string }[]>([])
  const toastIdRef = useRef(0)
  const addToast = useCallback((message: string) => {
    const id = ++toastIdRef.current
    setToasts((t) => [...t, { id, message }])
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 2500)
  }, [])
  const queueBtnRef = useRef<HTMLButtonElement>(null)
  const queuePopoverRef = useRef<HTMLDivElement>(null)
  const mainContentRef = useRef<HTMLElement>(null)

  // Ferme le popover file d'attente au clic en dehors (bouton + panneau),
  // même pattern que TrackMenu.tsx.
  useEffect(() => {
    if (!queueOpen) return
    function handleClickOutside(e: MouseEvent) {
      const target = e.target as Node
      if (queueBtnRef.current?.contains(target)) return
      if (queuePopoverRef.current?.contains(target)) return
      setQueueOpen(false)
    }
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') setQueueOpen(false)
    }
    document.addEventListener('mousedown', handleClickOutside)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('mousedown', handleClickOutside)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [queueOpen])
  const [librarySearch, setLibrarySearch] = useState('')
  const [librarySortBy, setLibrarySortBy] = useState<'added_at' | 'title' | 'artist' | 'album'>('added_at')
  const [librarySortDir, setLibrarySortDir] = useState<'asc' | 'desc'>('desc')

  const [viewMode, setViewMode] = useState<ViewMode>('library')
  const [viewPlaylistId, setViewPlaylistId] = useState<number | null>(null)
  const [playlistViewTracks, setPlaylistViewTracks] = useState<LibraryTrack[]>([])
  // Module 04 — Pages Artiste/Album. viewArtistId sert aussi de repère pour
  // "Retour" depuis la page Album (cf. handleOpenAlbumFromLocal ci-dessous,
  // qui le remet à null) : si on vient de la discographie, il est déjà posé,
  // "Retour" y ramène ; sinon il est null et "Retour" va à la bibliothèque.
  const [viewArtistId, setViewArtistId] = useState<number | null>(null)
  const [viewArtistName, setViewArtistName] = useState('')
  const [viewAlbumExternalId, setViewAlbumExternalId] = useState<string | null>(null)
  const [viewAlbumFallbackName, setViewAlbumFallbackName] = useState('')
  const [viewAlbumMeta, setViewAlbumMeta] = useState<AlbumMeta | null>(null)
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const [nowPlayingExpanded, setNowPlayingExpanded] = useState(false)

  const [playbackContext, setPlaybackContext] = useState<PlaybackContext | null>(null)
  // Dernier titre joué QUI APPARTIENT au contexte actif (bibliothèque/
  // playlist en cours) — distinct de currentTrackId dès qu'un titre de la
  // file manuelle est en train de jouer (lui n'appartient pas au contexte).
  // Sans cette distinction, Suivant/Précédent/aléatoire cherchent la position
  // d'un titre absent de activeIds (indexOf renvoie -1) et retombent sur le
  // tout premier titre du contexte au lieu de reprendre où la lecture s'était
  // arrêtée — bug confirmé : ajouter un titre à la file puis le laisser
  // terminer ramenait la lecture au début de la playlist en cours.
  const [contextTrackId, setContextTrackId] = useState<number | null>(null)
  const [shuffle, setShuffle] = useState(false)
  const [resumeState, setResumeState] = useState<ResumeState | null>(null)

  const currentTrack = currentTrackId !== null ? trackCache.get(currentTrackId) ?? null : null
  const playback = usePlayback(currentTrack, resumeState)
  // playNext/playPrevious sont déclarées plus bas (function, donc hoistées) —
  // référence sûre ici.
  useMediaSession({
    track: currentTrack,
    cover: playback.cover,
    isPlaying: playback.isPlaying,
    currentTime: playback.currentTime,
    duration: playback.duration,
    onTogglePlay: playback.togglePlay,
    onNext: playNext,
    onPrevious: playPrevious,
    onSeek: playback.seek,
  })
  const theme = useTheme()
  const youtubeCookies = useYoutubeCookiesBrowser()
  const artistImageSources = useArtistImageSources()

  const mergeTracksIntoCache = useCallback((tracks: LibraryTrack[]) => {
    setTrackCache((prev) => {
      const next = new Map(prev)
      for (const t of tracks) next.set(t.id, t)
      return next
    })
  }, [])

  const refreshLibraryTracks = useCallback(
    (search: string, sortBy: typeof librarySortBy, sortDir: typeof librarySortDir) => {
      window.despote.getTracks({ search, sortBy, sortDir }).then((tracks) => {
        setLibraryTracks(tracks)
        mergeTracksIntoCache(tracks)
      })
    },
    [mergeTracksIntoCache],
  )

  // Si le contexte de lecture contient des titres pas encore téléchargés
  // dans les quelques suivants, on les télécharge en fond en priorité —
  // sans jamais bloquer la lecture de ce qui est déjà disponible. Lit le cache
  // via une ref pour rester une closure stable (le cache change souvent, mais
  // jamais sur un tick de lecture — on ne veut pas re-créer cette fonction, ni
  // les callbacks qui en dépendent, à chaque tick).
  const trackCacheRef = useRef(trackCache)
  trackCacheRef.current = trackCache
  // Cache des listes de titres par playlist (id 0 = titres likés) — voir
  // l'effet de navigation vers une playlist pour l'affichage instantané.
  const playlistTrackCacheRef = useRef(new Map<number, LibraryTrack[]>())

  // Reflète en permanence les valeurs nécessaires pour rafraîchir les listes
  // de titres après un téléchargement (cf. performTrackListsRefresh
  // ci-dessous) sans recréer les callbacks qui la lisent — donc sans
  // invalider les effets à deps [] (onDownloadProgress/onPlaylistProgress)
  // qui les capturent au montage — à chaque changement de recherche/tri/vue.
  const trackListsRefreshStateRef = useRef({ librarySearch, librarySortBy, librarySortDir, viewMode, viewPlaylistId })
  trackListsRefreshStateRef.current = { librarySearch, librarySortBy, librarySortDir, viewMode, viewPlaylistId }

  // Un titre vient de finir de télécharger (ou d'échouer) : downloaded/
  // filePath ont changé en base, mais libraryTracks/playlistViewTracks (état
  // React, chargés une fois au montage ou à la navigation) ne le reflètent
  // pas tant qu'on ne les recharge pas explicitement — sans ça, un titre tout
  // juste téléchargé restait affiché comme non téléchargé (pas de bouton
  // Lire, pas de coche "Téléchargé") jusqu'au prochain lancement de l'app,
  // seul moment où le montage initial rappelait getTracks(). Même correctif
  // que handleDownloadTrack (plus bas) applique déjà au téléchargement d'UN
  // SEUL titre depuis le menu — étendu ici aux deux flux qui ne l'avaient pas
  // (file d'attente principale et téléchargement d'une playlist entière).
  const performTrackListsRefresh = useCallback(() => {
    const { librarySearch, librarySortBy, librarySortDir, viewMode, viewPlaylistId } =
      trackListsRefreshStateRef.current
    refreshLibraryTracks(librarySearch, librarySortBy, librarySortDir)

    // Playlists mises en cache (cf. playlistTrackCacheRef) : purgées plutôt
    // que patchées titre par titre — la PROCHAINE ouverture de n'importe
    // quelle playlist (pas seulement celle affichée maintenant, y compris
    // "Titres likés" préchargé au démarrage) doit aussi refléter le nouvel
    // état plutôt que de resservir une liste devenue obsolète.
    playlistTrackCacheRef.current.clear()
    if (viewMode === 'playlist' && viewPlaylistId !== null) {
      window.despote.getPlaylistTrackList(viewPlaylistId).then((tracks) => {
        playlistTrackCacheRef.current.set(viewPlaylistId, tracks)
        setPlaylistViewTracks(tracks)
        mergeTracksIntoCache(tracks)
      })
    }
  }, [refreshLibraryTracks, mergeTracksIntoCache])

  // Même throttle "trailing" que scheduleDownloadStatusRefresh ci-dessus, et
  // pour la même raison (plusieurs téléchargements en parallèle) : un refetch
  // complet de la liste affichée à chaque titre terminé saturerait le
  // renderer, on regroupe donc les rafales en un seul rafraîchissement par
  // fenêtre (~700 ms).
  const trackListsRefreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const scheduleTrackListsRefresh = useCallback(() => {
    if (trackListsRefreshTimer.current) return
    trackListsRefreshTimer.current = setTimeout(() => {
      trackListsRefreshTimer.current = null
      performTrackListsRefresh()
    }, 700)
  }, [performTrackListsRefresh])

  const queueUpcomingDownloads = useCallback(
    (activeIds: number[], fromId: number) => {
      const pos = activeIds.indexOf(fromId)
      if (pos === -1) return
      const upcoming = activeIds.slice(pos, pos + LOOKAHEAD_DOWNLOAD_WINDOW)
      const idsToFetch = upcoming
        .map((id) => trackCacheRef.current.get(id))
        .filter((t): t is LibraryTrack => !!t && !t.downloaded)
        .map((t) => t.id)
      if (idsToFetch.length > 0) {
        window.despote.enqueueAndPrioritize(idsToFetch).then(() => refreshDownloadStatus())
      }
    },
    [refreshDownloadStatus],
  )

  // Établit le contexte de lecture (bibliothèque ou playlist précise) à
  // partir duquel Suivant/Précédent/aléatoire naviguent — répond au fait que
  // jouer un titre depuis une playlist doit faire défiler CETTE playlist,
  // pas retomber sur "Tous les titres".
  const playFromList = useCallback(
    (
      list: LibraryTrack[],
      trackId: number,
      contextMeta: { type: 'library' | 'playlist' | 'album'; playlistId: number | null; albumName?: string },
    ) => {
      mergeTracksIntoCache(list)
      const originalIds = list.map((t) => t.id)
      const activeIds = shuffle ? [trackId, ...shuffleArray(originalIds.filter((id) => id !== trackId))] : originalIds
      setPlaybackContext({
        type: contextMeta.type,
        playlistId: contextMeta.playlistId,
        albumName: contextMeta.albumName,
        originalIds,
        activeIds,
      })
      setCurrentTrackId(trackId)
      setContextTrackId(trackId)
      queueUpcomingDownloads(activeIds, trackId)
    },
    [shuffle, mergeTracksIntoCache, queueUpcomingDownloads],
  )

  function toggleShuffle() {
    setShuffle((prev) => {
      const next = !prev
      setPlaybackContext((ctx) => {
        if (!ctx || contextTrackId === null) return ctx
        const activeIds = next
          ? [contextTrackId, ...shuffleArray(ctx.originalIds.filter((id) => id !== contextTrackId))]
          : ctx.originalIds
        return { ...ctx, activeIds }
      })
      return next
    })
  }

  // Bouton ⏭ et fin de lecture naturelle : la file d'attente manuelle est
  // prioritaire sur le contexte de lecture (comportement attendu d'une vraie
  // file, type lecteur externe), qui ne prend le relais qu'une fois la file
  // manuelle épuisée. contextTrackId (pas currentTrackId) sert de repère pour
  // reprendre la bonne position : un titre joué depuis la file manuelle ne
  // doit jamais faire bouger le curseur dans le contexte.
  //
  // Lecture en boucle : arrivé au bout du contexte (dernier titre de la
  // playlist/bibliothèque), on repart au début (modulo) au lieu de s'arrêter —
  // la lecture ne se termine donc jamais tant qu'un contexte existe.
  function playNext() {
    if (queue.length > 0) {
      const [next, ...rest] = queue
      setQueue(rest)
      setCurrentTrackId(next.id)
      return
    }
    if (!playbackContext || contextTrackId === null) return
    const ids = playbackContext.activeIds
    const pos = ids.indexOf(contextTrackId)
    if (pos === -1 || ids.length === 0) return
    const nextId = ids[(pos + 1) % ids.length]
    setCurrentTrackId(nextId)
    setContextTrackId(nextId)
    queueUpcomingDownloads(ids, nextId)
  }

  function playPrevious() {
    if (!playbackContext || contextTrackId === null) return
    const ids = playbackContext.activeIds
    const pos = ids.indexOf(contextTrackId)
    if (pos === -1 || ids.length === 0) return
    const prevId = ids[(pos - 1 + ids.length) % ids.length]
    setCurrentTrackId(prevId)
    setContextTrackId(prevId)
  }

  // Réordonne la continuation automatique ("Suivant depuis") par
  // glisser-déposer : on déplace l'id dans activeIds. Opère par id (pas par
  // index d'affichage) pour rester correct même quand la fenêtre affichée
  // "boucle" au-delà de la fin du contexte.
  function reorderUpcoming(fromId: number, toId: number) {
    setPlaybackContext((ctx) => {
      if (!ctx) return ctx
      const arr = [...ctx.activeIds]
      const from = arr.indexOf(fromId)
      if (from === -1) return ctx
      const [moved] = arr.splice(from, 1)
      const to = arr.indexOf(toId)
      if (to === -1) return ctx
      arr.splice(to, 0, moved)
      return { ...ctx, activeIds: arr }
    })
  }

  const contextPos = playbackContext && contextTrackId !== null ? playbackContext.activeIds.indexOf(contextTrackId) : -1
  // Boucle infinie : dès qu'un contexte de ≥2 titres existe, Suivant/Précédent
  // sont toujours disponibles (ils bouclent). La file manuelle suffit aussi.
  const contextLoops = !!playbackContext && playbackContext.activeIds.length > 1
  const hasNext = queue.length > 0 || contextLoops
  const hasPrevious = contextLoops
  // Fenêtre "Suivant" qui enroule au-delà de la fin (modulo) : la liste ne se
  // vide jamais en approchant du dernier titre — cohérent avec la lecture en
  // boucle.
  const UP_NEXT_WINDOW = 20
  const upNext: LibraryTrack[] = []
  if (playbackContext && contextPos !== -1) {
    const ids = playbackContext.activeIds
    const count = Math.min(UP_NEXT_WINDOW, ids.length - 1)
    for (let k = 1; k <= count; k++) {
      const t = trackCache.get(ids[(contextPos + k) % ids.length])
      if (t) upNext.push(t)
    }
  }
  // Étiquette "Suivant depuis : <contexte>" du panneau file d'attente (comme
  // externe) — reflète la source de la continuation automatique, pas la file
  // manuelle (qui n'a pas de contexte, l'utilisateur l'a construite lui-même).
  const upNextContextLabel = !playbackContext
    ? null
    : playbackContext.type === 'library'
      ? 'Tous les titres'
      : playbackContext.type === 'album'
        ? (playbackContext.albumName ?? null)
        : playbackContext.playlistId === 0
          ? 'Titres likés'
          : playlists.find((p) => p.id === playbackContext.playlistId)?.name ?? null

  // Vérifié séparément du reste du bootstrap (effet ci-dessous) : ce check
  // doit décider AVANT que quoi que ce soit d'autre ne s'affiche si le
  // wizard doit bloquer l'app (cf. CLAUDE.md, premier lancement).
  useEffect(() => {
    Promise.all([window.despote.getPluginConfig('spotify', 'clientId'), window.despote.getAppState('onboardingSource')]).then(
      ([clientId, source]) => {
        setOnboardingSource(source === 'plugin' ? 'plugin' : source === 'local' ? 'local' : null)
        // clientId non-null = un profil déjà configuré a sa propre valeur en
        // base — l'écran de choix ne doit pas bloquer.
        setWizardOpen(!clientId && source !== 'local')
        setWizardCancelable(false)
      },
    )
  }, [])

  useEffect(() => {
    window.despote.getVersion().then(setElectronVersion)
    window.despote.dbHealth().then(setDbHealth).catch(() => setDbHealth('error'))
    window.despote.getBackupStatus().then(setBackupStatus)
    window.despote.listSources().then(setSources)
    window.despote.listPlugins().then(setPlugins)
    window.despote.authStatus().then((s) => setConnected(s.connected))
    refreshDownloadStatus()
    refreshFailedTracks()
    refreshPlaylists()

    // Préchargement des titres likés en arrière-plan : c'est la plus grosse
    // liste et la plus consultée. La stocker dès le démarrage rend son
    // ouverture instantanée (l'effet de navigation affiche direct le cache).
    window.despote.getPlaylistTrackList(0).then((tracks) => {
      playlistTrackCacheRef.current.set(0, tracks)
      mergeTracksIntoCache(tracks)
    })

    // Bootstrap de la bibliothèque + reprise de la dernière lecture : la
    // restauration a besoin de la bibliothèque complète chargée pour
    // résoudre les ids persistés en vrais titres (titre/artiste/jaquette).
    window.despote.getTracks({ search: '', sortBy: 'added_at', sortDir: 'desc' }).then((tracks) => {
      setLibraryTracks(tracks)
      setLibraryLoaded(true)
      mergeTracksIntoCache(tracks)

      window.despote.getAppState(APP_STATE_KEY).then((raw) => {
        if (!raw) return
        try {
          const persisted = JSON.parse(raw) as PersistedPlaybackState
          setShuffle(persisted.shuffle)
          if (persisted.context) setPlaybackContext(persisted.context)
          setQueue(
            persisted.queueIds
              .map((id) => tracks.find((t) => t.id === id))
              .filter((t): t is LibraryTrack => !!t),
          )
          if (persisted.currentTrackId !== null && tracks.some((t) => t.id === persisted.currentTrackId)) {
            setResumeState({ trackId: persisted.currentTrackId, timeSeconds: persisted.currentTimeSeconds })
            setCurrentTrackId(persisted.currentTrackId)
            // Approximation raisonnable : on suppose le titre repris comme
            // faisant partie du contexte (vrai sauf dans le cas limite d'une
            // fermeture pendant la lecture d'un titre de la file manuelle —
            // se resynchronise de toute façon dès le "Suivant" suivant).
            setContextTrackId(persisted.currentTrackId)
          }
        } catch {
          // État persisté corrompu ou d'un format antérieur : on l'ignore
          // silencieusement plutôt que de bloquer le lancement de l'app.
        }
      })
    })

    const unsubProgress = window.despote.onDownloadProgress((progress) => {
      setDownloadingNow((prev) => {
        const next = { ...prev }
        if (progress.status === 'downloading') {
          next[progress.trackId] = { title: progress.title, artist: progress.artist }
        } else {
          delete next[progress.trackId]
        }
        return next
      })
      if (progress.status !== 'downloading') setLastProgress(progress)
      scheduleDownloadStatusRefresh()
      // 'downloading' seul ne change rien à downloaded/filePath — inutile de
      // programmer un rafraîchissement des listes pour ce statut.
      if (progress.status === 'completed' || progress.status === 'failed') scheduleTrackListsRefresh()
      if (progress.status === 'failed') refreshFailedTracks()
    })
    const unsubFinished = window.despote.onDownloadFinished(({ reason, retryAfterSeconds, message }) => {
      setFinishedReason(reason)
      setRateLimitedSeconds(retryAfterSeconds ?? null)
      setFinishedErrorMessage(reason === 'error' ? message ?? 'Erreur inconnue.' : null)
      setDownloadingNow({})
      // Rafraîchissement final autoritaire : on annule un throttle en attente
      // pour ne pas déclencher un second refresh redondant juste après.
      if (downloadRefreshTimer.current) {
        clearTimeout(downloadRefreshTimer.current)
        downloadRefreshTimer.current = null
      }
      refreshDownloadStatus()
      refreshFailedTracks()
      if (trackListsRefreshTimer.current) {
        clearTimeout(trackListsRefreshTimer.current)
        trackListsRefreshTimer.current = null
      }
      performTrackListsRefresh()
    })
    const unsubPlaylistProgress = window.despote.onPlaylistProgress((progress) => {
      const { playlistId, title, artist } = progress
      setPlaylistDownloadingNow((prev) => {
        const list = prev[playlistId] ?? []
        if (progress.status === 'downloading') {
          return { ...prev, [playlistId]: [...list, { title, artist }] }
        }
        return {
          ...prev,
          [playlistId]: list.filter((t) => t.title !== title || t.artist !== artist),
        }
      })
      if (progress.status === 'copied' || progress.status === 'failed') {
        const finished = { title, artist, status: progress.status, error: progress.error, remaining: progress.remaining }
        setPlaylistProgress((prev) => ({ ...prev, [playlistId]: finished }))
        if (progress.status === 'failed') refreshPlaylistFailedTracks(playlistId)
        // Même besoin que la file d'attente principale ci-dessus : un titre
        // "copié" dans une playlist est un titre de la bibliothèque qui vient
        // de passer downloaded=true — la vue "Tous les titres" (si ouverte en
        // parallèle) et le cache de cette playlist doivent le refléter sans
        // attendre un redémarrage.
        scheduleTrackListsRefresh()
      }
    })
    const unsubPlaylistFinished = window.despote.onPlaylistFinished(
      ({ playlistId, stopReason, message, failed, newlyDownloaded, copied }) => {
        setPlaylistDownloadingNow((prev) => ({ ...prev, [playlistId]: [] }))
        // Tout le lot n'était que du relink (rien de neuf, cf. worker() dans
        // playlistDownload.ts qui n'émet plus de 'copied' par titre dans ce
        // cas) : un seul message de confirmation plutôt que rien du tout.
        if (stopReason === 'done' && failed === 0 && newlyDownloaded === 0 && copied > 0) {
          setPlaylistProgress((prev) => ({
            ...prev,
            [playlistId]: { title: '', artist: '', status: 'up-to-date', remaining: 0 },
          }))
        }
        setPlaylistErrorMessages((prev) => {
          if (stopReason !== 'error') {
            if (!(playlistId in prev)) return prev
            const next = { ...prev }
            delete next[playlistId]
            return next
          }
          return { ...prev, [playlistId]: message ?? 'Erreur inconnue.' }
        })
        refreshPlaylists()
        refreshPlaylistFailedTracks(playlistId)
        if (trackListsRefreshTimer.current) {
          clearTimeout(trackListsRefreshTimer.current)
          trackListsRefreshTimer.current = null
        }
        performTrackListsRefresh()
      },
    )

    const unsubSourceScanProgress = window.despote.onSourceScanProgress((progress) => {
      setSourceScanProgress(progress)
    })

    return () => {
      unsubProgress()
      unsubFinished()
      unsubPlaylistProgress()
      unsubPlaylistFinished()
      unsubSourceScanProgress()
    }
  }, [])

  // Léger debounce : évite un appel IPC par frappe pendant la saisie de la
  // recherche (le tri seul déclenche un refresh immédiat, sans intérêt à
  // attendre puisqu'il ne change pas à chaque frappe).
  useEffect(() => {
    const timeout = setTimeout(() => {
      refreshLibraryTracks(librarySearch, librarySortBy, librarySortDir)
    }, 200)
    return () => clearTimeout(timeout)
  }, [librarySearch, librarySortBy, librarySortDir])

  // Contenu d'une playlist (ou des titres likés) affiché dans la vue
  // principale quand on clique dessus dans la sidebar — distinct de la
  // sélection utilisée pour le téléchargement vers un dossier (Réglages).
  // Cache par playlist (cf. playlistTrackCacheRef) : si on a déjà la liste
  // (préchargée ou visitée), on l'affiche INSTANTANÉMENT, puis on rafraîchit
  // en fond — la page ne "charge" plus visiblement. Les titres likés sont
  // préchargés au démarrage (cf. effet de montage) car c'est la plus grosse
  // liste et celle que l'utilisateur ouvre le plus souvent.
  useEffect(() => {
    if (viewMode === 'playlist' && viewPlaylistId !== null) {
      const cached = playlistTrackCacheRef.current.get(viewPlaylistId)
      if (cached) {
        setPlaylistViewTracks(cached)
        mergeTracksIntoCache(cached)
        return
      }

      window.despote.getPlaylistTrackList(viewPlaylistId).then((tracks) => {
        playlistTrackCacheRef.current.set(viewPlaylistId, tracks)
        setPlaylistViewTracks(tracks)
        mergeTracksIntoCache(tracks)
      })
    }
  }, [viewMode, viewPlaylistId, mergeTracksIntoCache])

  // Persistance de l'état de lecture (reprise au prochain lancement) : via
  // des refs plutôt que des dépendances d'effet directes, pour sauvegarder
  // à intervalle régulier sans recréer le timer à chaque tick de lecture
  // (currentTime change ~4x/seconde, ce qui annulerait un debounce classique).
  const persistRef = useRef({ currentTrackId, queue, shuffle, playbackContext, currentTime: 0 })
  useEffect(() => {
    persistRef.current = { currentTrackId, queue, shuffle, playbackContext, currentTime: playback.currentTime }
  })

  function savePlaybackState(): Promise<void> {
    const s = persistRef.current
    const persisted: PersistedPlaybackState = {
      currentTrackId: s.currentTrackId,
      currentTimeSeconds: s.currentTime,
      queueIds: s.queue.map((t) => t.id),
      shuffle: s.shuffle,
      context: s.playbackContext,
    }
    return window.despote.setAppState(APP_STATE_KEY, JSON.stringify(persisted))
  }

  useEffect(() => {
    const interval = setInterval(savePlaybackState, 5000)
    return () => clearInterval(interval)
  }, [])

  // 'beforeunload' seul ne suffit pas : ipcRenderer.invoke est asynchrone, et
  // le renderer est détruit avant que l'appel n'aboutisse si on ne fait que
  // l'appeler dans le handler (vérifié en pratique — rien n'était jamais
  // écrit). Le main process (cf. readyToClose dans main.ts) intercepte donc
  // la fermeture et attend cette confirmation explicite avant de fermer pour de vrai.
  useEffect(() => {
    return window.despote.onBeforeQuit(() => {
      savePlaybackState().finally(() => window.despote.confirmQuit())
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Le profil actif vient d'être supprimé sans passer par "Changer de
  // profil" (cf. profiles:delete dans main.ts, découvert en E2E) : le main
  // process a déjà fermé la DB et nettoyé son état, il ne reste qu'à
  // démonter <App> — pas besoin de rappeler window.despote.switchProfile(),
  // qui referait juste un travail déjà fait.
  useEffect(() => {
    return window.despote.onActiveProfileDeleted(() => onSwitchProfile())
  }, [onSwitchProfile])

  // Le main process lance déjà une vérification au démarrage (cf. main.ts) ;
  // cet écouteur reçoit aussi bien ce premier résultat que ceux déclenchés
  // par le bouton manuel "Vérifier les mises à jour" dans Réglages.
  useEffect(() => {
    return window.despote.onUpdateStatus(setUpdateStatus)
  }, [])

  async function handleCheckForUpdates() {
    await window.despote.checkForUpdates()
  }

  function handleInstallUpdate() {
    window.despote.installUpdate()
  }

  function handleOpenOnboardingWizard() {
    setWizardCancelable(true)
    setWizardOpen(true)
  }

  // Changement de profil EN VIE (sans redémarrer le process, cf. le
  // commentaire de profiles:switchProfile dans main.ts) : une fois le main
  // process confirmé prêt (base fermée, caches réinitialisés), on prévient
  // AppRoot via onSwitchProfile() pour qu'il démonte <App> et remonte
  // <ProfilePicker> — tout l'état de ce composant (playback, file, cache de
  // pistes...) disparaît avec le démontage, exactement comme un vrai
  // redémarrage l'aurait fait, mais sans jamais fermer la fenêtre.
  async function handleSwitchProfile() {
    await window.despote.switchProfile()
    onSwitchProfile()
  }

  async function handleLogin() {
    setAuthError(null)
    setLoggingIn(true)
    try {
      const status = await window.despote.authLogin()
      setConnected(status.connected)
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoggingIn(false)
    }
  }

  async function handleLogout() {
    const status = await window.despote.authLogout()
    setConnected(status.connected)
  }

  async function handleImport(promptDownloadChoice = false) {
    setImportError(null)
    setSyncResult(null) // sinon l'ancien résultat de sync reste affiché sous le nouveau, laissant croire à un réimport de tout
    setSyncError(null)
    setImporting(true)
    try {
      const result = await window.despote.importFromExternal()
      setImportResult(result)
      refreshPlaylists()
      performTrackListsRefresh()
      if (promptDownloadChoice && result.totalTracksInLibrary > 0) setPostImportChoiceOpen(true)
    } catch (err) {
      setImportError(formatIpcError(err))
    } finally {
      setImporting(false)
    }
  }

  async function handleCreateBackup() {
    setBackupActionError(null)
    setBackupInProgress(true)
    try {
      const result = await window.despote.createBackup()
      if (!result.success) setBackupActionError(result.error ?? 'Échec de la sauvegarde.')
    } finally {
      setBackupInProgress(false)
      window.despote.getBackupStatus().then(setBackupStatus)
    }
  }

  async function handleChooseBackupDestination() {
    const result = await window.despote.chooseBackupDestination()
    if (result.chosen) window.despote.getBackupStatus().then(setBackupStatus)
  }

  async function handleRestoreBackup() {
    setRestoreMessage(null)
    setRestoreInProgress(true)
    try {
      // Premier appel avec mode=null : le sélecteur de fichier s'ouvre, et si
      // la bibliothèque actuelle n'est pas vide, main.ts renvoie
      // 'needs-confirmation' avec un message qui nomme le profil d'origine
      // du backup s'il diffère de l'actif (cf. main.ts::backup:restore). Le
      // choix Fusionner/Remplacer/Annuler s'affiche alors (restoreChoice) au
      // lieu de continuer ici — handleRestoreChoice reprend la suite.
      const result = await window.despote.restoreBackup(null)
      if (result.canceled) return
      if (result.code === 'needs-confirmation') {
        setRestoreChoice({ filePath: result.filePath!, message: result.error ?? 'Ta bibliothèque actuelle contient déjà des titres.' })
        return
      }
      if (!result.success) {
        setRestoreMessage(`Erreur : ${result.error ?? 'échec de la restauration.'}`)
        return
      }
      setRestoreMessage('Bibliothèque restaurée. Reconnecte-toi à externe si besoin.')
      refreshPlaylists()
      performTrackListsRefresh()
    } finally {
      setRestoreInProgress(false)
    }
  }

  async function handleRestoreChoice(mode: 'overwrite' | 'merge') {
    const filePath = restoreChoice?.filePath
    setRestoreChoice(null)
    if (!filePath) return
    setRestoreInProgress(true)
    try {
      const result = await window.despote.restoreBackup(mode, filePath)
      if (!result.success) {
        setRestoreMessage(`Erreur : ${result.error ?? 'échec de la restauration.'}`)
        return
      }
      if (result.merge) {
        const m = result.merge
        const duplicatesHint =
          m.duplicateCandidateCount > 0
            ? ` ${m.duplicateCandidateCount} doublon(s) potentiel(s) détecté(s) — vois la section Doublons ci-dessus pour les passer en revue.`
            : ''
        setRestoreMessage(
          `Fusion terminée : ${m.tracksAdded} titre(s) ajouté(s), ${m.tracksMatched} déjà présent(s), ${m.playlistsAdded} playlist(s) ajoutée(s).${duplicatesHint}`,
        )
      } else {
        setRestoreMessage('Bibliothèque restaurée. Reconnecte-toi à externe si besoin.')
      }
      refreshPlaylists()
      performTrackListsRefresh()
    } finally {
      setRestoreInProgress(false)
    }
  }

  async function handleSync() {
    setSyncError(null)
    setImportResult(null) // sinon l'ancien résultat d'import complet reste affiché au-dessus du nouveau
    setImportError(null)
    setSyncing(true)
    try {
      const result = await window.despote.syncIncremental()
      setSyncResult(result)
      refreshPlaylists()
      performTrackListsRefresh()
    } catch (err) {
      setSyncError(formatIpcError(err))
    } finally {
      setSyncing(false)
    }
  }

  async function handleReconcileLikedTracks() {
    setReconcileError(null)
    setReconciling(true)
    try {
      const result = await window.despote.reconcileLikedTracks()
      setReconcileResult(result)
      performTrackListsRefresh()
    } catch (err) {
      setReconcileError(formatIpcError(err))
    } finally {
      setReconciling(false)
    }
  }

  async function handleSyncDiscographies() {
    setSyncDiscographiesError(null)
    setSyncDiscographiesResult(null)
    setSyncingDiscographies(true)
    try {
      const result = await window.despote.syncAllDiscographies()
      setSyncDiscographiesResult(result)
    } catch (err) {
      setSyncDiscographiesError(formatIpcError(err))
    } finally {
      setSyncingDiscographies(false)
    }
  }

  async function handleDownloadAllFromChoice() {
    setPostImportChoiceOpen(false)
    try {
      await handleEnqueue()
      await handleStartDownloads()
    } finally {
      // Toujours atterrir sur Réglages, même en cas d'échec IPC : c'est là
      // que l'état du téléchargement (et ses erreurs) reste visible, plutôt
      // que de laisser l'utilisateur sur la bibliothèque vide sans modal ni
      // message.
      goToView('settings')
    }
  }

  function handleChoosePlaylistsFromChoice() {
    setPostImportChoiceOpen(false)
    goToView('playlists-grid')
  }

  async function handleEnqueue() {
    await window.despote.enqueueDownloads()
    refreshDownloadStatus()
  }

  async function handleStartDownloads() {
    setFinishedReason(null)
    setFinishedErrorMessage(null)
    await window.despote.startDownloads()
    refreshDownloadStatus()
  }

  async function handleStopDownloads() {
    await window.despote.stopDownloads()
  }

  async function handleOpenMusicFolder() {
    await window.despote.openMusicFolder()
  }

  async function handleOpenErrorLog() {
    await window.despote.openErrorLog()
  }

  async function handleOpenBackupFolder() {
    await window.despote.openBackupFolder()
  }

  function refreshSources() {
    window.despote.listSources().then(setSources)
  }

  async function handleTogglePlugin(pluginId: string, enable: boolean) {
    if (enable) {
      await window.despote.enablePlugin(pluginId)
    } else {
      await window.despote.disablePlugin(pluginId)
    }
    window.despote.listPlugins().then(setPlugins)
  }

  async function handleCreateSource(
    type: Parameters<typeof window.despote.createSource>[0],
    label: string,
    config: Parameters<typeof window.despote.createSource>[2],
    password: string | null,
    hostKeyFingerprint: string | null,
  ) {
    const result = await window.despote.createSource(type, label, config, password, hostKeyFingerprint)
    if (result.ok) refreshSources()
    return result
  }

  async function handleDeleteSource(id: number) {
    await window.despote.deleteSource(id)
    refreshSources()
  }

  // Le résumé de scan alimente aussi la bibliothèque (nouveaux titres) et la
  // liste des sources (last_scan_at) — mêmes rafraîchissements qu'après un
  // import/sync classique.
  async function handleScanSource(id: number) {
    setScanningSourceId(id)
    setSourceScanProgress(null)
    setSourceScanResult(null)
    setSourceScanError(null)
    try {
      const result = await window.despote.scanSource(id)
      if (result.ok) {
        setSourceScanResult(result.summary ?? null)
        refreshLibraryTracks(librarySearch, librarySortBy, librarySortDir)
        refreshSources()
      } else {
        setSourceScanError(result.error ?? 'Échec du scan.')
      }
    } finally {
      setScanningSourceId(null)
    }
  }

  async function handleRetryFailed() {
    await window.despote.retryFailedDownloads()
    refreshDownloadStatus()
    refreshFailedTracks()
  }

  async function handleRetryFailedTrack(externalId: string) {
    await window.despote.retryFailedTrack(externalId)
    refreshDownloadStatus()
    refreshFailedTracks()
  }

  async function handleIgnoreFailedTrack(externalId: string) {
    await window.despote.ignoreFailedTrack(externalId)
    refreshDownloadStatus()
    refreshFailedTracks()
  }

  async function handleDownloadPlaylist(playlistId: number) {
    setPlaylistFailedTracks((prev) => ({ ...prev, [playlistId]: [] }))
    setPlaylistErrorMessages((prev) => {
      if (!(playlistId in prev)) return prev
      const next = { ...prev }
      delete next[playlistId]
      return next
    })
    await window.despote.downloadPlaylist(playlistId)
  }

  async function handlePausePlaylist(playlistId: number) {
    await window.despote.pausePlaylistDownload(playlistId)
  }

  async function handleCreatePlaylist() {
    if (!newPlaylistName.trim()) return
    await window.despote.createPlaylist(newPlaylistName)
    setNewPlaylistName('')
    refreshPlaylists()
  }

  async function handleConfirmRename(playlistId: number) {
    if (!renameValue.trim()) return
    await window.despote.renamePlaylist(playlistId, renameValue)
    setRenamingPlaylistId(null)
    refreshPlaylists()
  }

  async function handleDeletePlaylist(playlistId: number) {
    await window.despote.deletePlaylist(playlistId)
    // Retour à la grille (pas "Tous les titres") : si on supprime en
    // regardant la playlist elle-même (PlaylistView), c'est l'endroit d'où
    // on est vraisemblablement venu.
    if (viewMode === 'playlist' && viewPlaylistId === playlistId) goToView('playlists-grid')
    refreshPlaylists()
  }

  // setPlaylistCover ouvre un sélecteur de fichier natif côté main process
  // (dialog.showOpenDialog) — { updated: false } signifie juste que
  // l'utilisateur a annulé, pas une erreur : rien à afficher dans ce cas.
  async function handleChangePlaylistCover(playlistId: number) {
    const result = await window.despote.setPlaylistCover(playlistId)
    if (result.updated) refreshPlaylists()
  }

  async function handleRemovePlaylistCover(playlistId: number) {
    await window.despote.removePlaylistCover(playlistId)
    refreshPlaylists()
  }

  // performTrackListsRefresh() vide playlistTrackCacheRef ENTIER (pas
  // seulement l'entrée de playlistId) avant de refetch la vue actuelle —
  // nécessaire ici : ajouter/retirer un titre à une playlist qu'on n'est PAS
  // en train de regarder laissait jusque-là son entrée de cache intacte,
  // jamais invalidée. Rouvrir cette playlist plus tard resservait donc la
  // liste d'avant l'action (titre manquant, ou titre retiré qui réapparaît)
  // jusqu'au prochain événement de téléchargement qui vide ce cache par
  // effet de bord. Même correctif que handleDeleteTrack ci-dessous, pour la
  // même raison — cf. le commentaire de performTrackListsRefresh.
  const handleAddTrackToPlaylist = useCallback(
    async (playlistId: number, trackId: number) => {
      await window.despote.addTrackToPlaylist(playlistId, trackId)
      refreshPlaylists()
      performTrackListsRefresh()
    },
    [refreshPlaylists, performTrackListsRefresh],
  )

  const handleRemoveTrackFromPlaylist = useCallback(
    async (playlistId: number, trackId: number) => {
      await window.despote.removeTrackFromPlaylist(playlistId, trackId)
      refreshPlaylists()
      performTrackListsRefresh()
    },
    [refreshPlaylists, performTrackListsRefresh],
  )

  const addToQueue = useCallback(
    (track: LibraryTrack) => {
      setQueue((q) => [...q, track])
      addToast(`Ajouté à la file : ${track.title}`)
    },
    [addToast],
  )

  function removeFromQueue(index: number) {
    setQueue((q) => q.filter((_, i) => i !== index))
  }

  // Double-clic sur un titre de la file manuelle (QueuePanel) : lecture
  // immédiate en priorité. Le titre est retiré de la file (il est en train
  // de jouer, plus "à venir") mais les autres gardent leur ordre relatif —
  // un simple filter, jamais un réordonnancement.
  function playFromQueue(index: number) {
    const track = queue[index]
    if (!track) return
    setQueue((q) => q.filter((_, i) => i !== index))
    setCurrentTrackId(track.id)
  }

  function moveInQueue(index: number, direction: -1 | 1) {
    setQueue((q) => {
      const target = index + direction
      if (target < 0 || target >= q.length) return q
      const copy = [...q]
      ;[copy[index], copy[target]] = [copy[target], copy[index]]
      return copy
    })
  }

  // Glisser-déposer dans QueuePanel : déplace l'élément à sa nouvelle
  // position plutôt que de l'échanger avec un seul voisin (cf. moveInQueue).
  function reorderQueue(fromIndex: number, toIndex: number) {
    setQueue((q) => {
      const copy = [...q]
      const [moved] = copy.splice(fromIndex, 1)
      copy.splice(toIndex, 0, moved)
      return copy
    })
  }

  function clearQueue() {
    setQueue([])
  }

  // Retire un titre de la continuation automatique ("Suivant depuis :
  // <contexte>") sans toucher à la playlist elle-même — comme "Retirer de la
  // file" sur un titre à venir dans externe, ça ne modifie que cette lecture.
  function removeFromContext(trackId: number) {
    setPlaybackContext((ctx) => {
      if (!ctx) return ctx
      return {
        ...ctx,
        activeIds: ctx.activeIds.filter((id) => id !== trackId),
        originalIds: ctx.originalIds.filter((id) => id !== trackId),
      }
    })
  }

  // Double-clic sur un titre de "Suivant depuis" (QueuePanel) : avance
  // directement le repère de lecture jusqu'à lui, sans toucher à activeIds —
  // contrairement à reorderUpcoming, l'ordre du contexte reste intact.
  function playFromUpNext(trackId: number) {
    setCurrentTrackId(trackId)
    setContextTrackId(trackId)
    if (playbackContext) queueUpcomingDownloads(playbackContext.activeIds, trackId)
  }

  // Enveloppé dans withViewTransition : fondu entre menus + morph de la
  // jaquette en sens inverse quand on quitte "En cours de lecture" (le nom
  // partagé now-playing-cover n'est porté par PlayerBar que si expanded
  // redevient false ici, cf. PlayerBar.tsx).
  function goToView(mode: ViewMode, playlistId: number | null = null) {
    withViewTransition(() => {
      setViewMode(mode)
      setViewPlaylistId(playlistId)
      setNowPlayingExpanded(false)
    })
    mainContentRef.current?.scrollTo({ top: 0, behavior: 'instant' })
  }

  // Breadcrumb/sidebar : si un artiste a déjà été visité et qu'on n'est pas
  // déjà sur sa page (ou l'album), "Artistes" y ramène plutôt que d'afficher
  // la grille — un second clic (depuis l'artiste/l'album) affiche la grille.
  function handleSelectArtists() {
    if (viewMode !== 'artist' && viewMode !== 'album' && viewArtistId !== null) {
      goToView('artist')
    } else {
      goToView('artists-grid')
    }
  }

  // Module 04 — Pages Artiste/Album. Nom passé directement par l'appelant
  // (déjà dans la ligne cliquée côté TrackTable) : zéro aller-retour IPC
  // juste pour l'affichage du header.
  function handleOpenArtist(artistId: number, artistName: string, _from: 'library' | 'artists-grid' = 'library') {
    withViewTransition(() => {
      setViewMode('artist')
      setViewArtistId(artistId)
      setViewArtistName(artistName)
      setNowPlayingExpanded(false)
    })
    mainContentRef.current?.scrollTo({ top: 0, behavior: 'instant' })
  }

  function openAlbumByExternalId(externalAlbumId: string, fallbackName: string, meta: AlbumMeta | null) {
    withViewTransition(() => {
      setViewMode('album')
      setViewAlbumExternalId(externalAlbumId)
      setViewAlbumFallbackName(fallbackName)
      setViewAlbumMeta(meta)
      setNowPlayingExpanded(false)
    })
    mainContentRef.current?.scrollTo({ top: 0, behavior: 'instant' })
  }

  // Depuis la grille de la page Artiste : la réponse de fetchArtistAlbums a
  // déjà tout (pochette/année/type) — pas d'appel supplémentaire.
  function handleOpenAlbumFromDiscography(album: ExternalArtistAlbum) {
    openAlbumByExternalId(album.id, album.name, {
      images: album.images,
      releaseDate: album.release_date,
      albumType: album.album_type,
    })
  }

  // Depuis un titre déjà local (TrackTable/PlaylistView) : on n'a que l'id
  // local de l'album, à résoudre en id externe (cf. resolveAlbumExternalId,
  // artistAlbum.ts) avant de pouvoir charger sa page — null si cet album n'a
  // jamais été importé avec ses métadonnées externe (ex. source 100% locale,
  // module 03), auquel cas il n'y a simplement rien à afficher.
  // viewArtistId remis à null : "Retour" depuis AlbumView doit revenir à la
  // bibliothèque, pas à un ancien passage sur une page Artiste sans rapport.
  async function handleOpenAlbumFromLocal(albumId: number, albumName: string) {
    setViewArtistId(null)
    const externalAlbumId = await window.despote.resolveAlbumExternalId(albumId)
    if (!externalAlbumId) {
      addToast(`Pas de données externe pour l'album "${albumName}".`)
      return
    }
    openAlbumByExternalId(externalAlbumId, albumName, null)
  }

  const activePlaylistInfo = playlists.find((p) => p.id === viewPlaylistId) ?? null

  // TrackTable est mémoïsé (memo) pour survivre aux ~4 rendus/seconde de la
  // lecture — mais lui passer `playlists` tel quel casserait ce memo à
  // chaque refreshPlaylists() (renommage, pochette, titre ajouté à une
  // playlist...), même quand la liste id+nom affichée par le menu "Ajouter à
  // une playlist" n'a pas changé. La clé dérivée ci-dessous ne fait
  // recalculer playlistOptions (et donc changer sa référence) que si cette
  // liste id+nom a réellement changé, jamais sur un simple changement de
  // compteur/pochette.
  const playlistOptionsKey = playlists.map((p) => `${p.id}:${p.name}`).join('|')
  const playlistOptions: PlaylistOption[] = useMemo(
    () => playlists.map((p) => ({ id: p.id, name: p.name })),
    [playlistOptionsKey],
  )

  const handlePlayFromLibrary = useCallback(
    (trackId: number) => playFromList(libraryTracks, trackId, { type: 'library', playlistId: null }),
    [libraryTracks, playFromList],
  )

  const handlePlayFromPlaylist = useCallback(
    (trackId: number) => playFromList(playlistViewTracks, trackId, { type: 'playlist', playlistId: viewPlaylistId }),
    [playlistViewTracks, playFromList, viewPlaylistId],
  )

  // Lecture directe d'un album (module 04, discographie + page Album) : la
  // liste jouée vient de l'appelant (ArtistView/AlbumView résolvent eux-mêmes
  // leur tracklist externe vers les titres locaux, cf. getTracksByexterneIds)
  // plutôt que d'un état déjà connu d'App.tsx, contrairement à
  // handlePlayFromLibrary/handlePlayFromPlaylist ci-dessus.
  const handlePlayAlbumTracks = useCallback(
    (tracks: LibraryTrack[], trackId: number, albumName: string) =>
      playFromList(tracks, trackId, { type: 'album', playlistId: null, albumName }),
    [playFromList],
  )

  const handleRemoveFromCurrentPlaylist = useCallback(
    (trackId: number) => {
      if (viewPlaylistId !== null) handleRemoveTrackFromPlaylist(viewPlaylistId, trackId)
    },
    [viewPlaylistId, handleRemoveTrackFromPlaylist],
  )

  // Télécharge UN SEUL titre depuis le menu déroulant (TrackMenu) : passe par
  // downloadTrack (download:track), PAS par enqueueAndPrioritize — cette
  // dernière relance toute la queue partagée (download_queue), ce qui
  // retéléchargeait tout un backlog en attente (ex. "Titres likés" mis en
  // pause) au lieu du seul titre cliqué. Rafraîchit la liste affichée pour
  // que la coche "téléchargé" apparaisse sans attendre un changement de
  // tri/recherche.
  const handleDownloadTrack = useCallback(
    (trackId: number) => {
      window.despote.downloadTrack(trackId).then(() => {
        refreshDownloadStatus()
        refreshLibraryTracks(librarySearch, librarySortBy, librarySortDir)
        if (viewMode === 'playlist' && viewPlaylistId !== null) {
          window.despote.getPlaylistTrackList(viewPlaylistId).then((tracks) => {
            setPlaylistViewTracks(tracks)
            mergeTracksIntoCache(tracks)
          })
        }
      })
    },
    [
      refreshDownloadStatus,
      refreshLibraryTracks,
      librarySearch,
      librarySortBy,
      librarySortDir,
      viewMode,
      viewPlaylistId,
      mergeTracksIntoCache,
    ],
  )

  // Suppression définitive d'un titre (fichier + ligne SQL, cf.
  // electron/library/tracks.ts::deleteTrack) — rafraîchit toutes les listes
  // qui peuvent contenir ce titre plutôt que de deviner laquelle est affichée
  // (playlist_tracks/liked_tracks suivent en cascade côté base, mais les
  // compteurs de playlists et les listes déjà chargées côté renderer ne se
  // mettent pas à jour tout seuls).
  const handleDeleteTrack = useCallback(
    (trackId: number) => {
      window.despote.deleteTrack(trackId).then(() => {
        refreshPlaylists()
        performTrackListsRefresh()
        setQueue((q) => q.filter((t) => t.id !== trackId))
      })
    },
    [refreshPlaylists, performTrackListsRefresh],
  )

  // Un doublon vient d'être fusionné : le titre absorbé (droppedId) a été
  // supprimé en base — mêmes conséquences côté renderer qu'une suppression de
  // titre (rafraîchir listes/compteurs, le retirer de la file de lecture).
  const handleMerged = useCallback(
    (droppedId: number) => {
      refreshPlaylists()
      performTrackListsRefresh()
      // mergeTracks a retiré le job du titre absorbé de download_queue : le
      // compteur "En attente" (Réglages) doit refléter ce retrait sans attendre.
      refreshDownloadStatus()
      setQueue((q) => q.filter((t) => t.id !== droppedId))
    },
    [refreshPlaylists, performTrackListsRefresh, refreshDownloadStatus],
  )

  if (wizardOpen === null) {
    // Bref instant entre le montage et la réponse IPC plugins:getPreActivationConfig
    // — rien à afficher plutôt qu'un flash de l'app normale ou du wizard.
    return null
  }

  const showEmptyLibraryCta = libraryLoaded && connected && libraryTracks.length === 0 && librarySearch === ''
  // Même état vide, mais pas connecté — quelle qu'en soit la raison (choix
  // "sans externe" à l'onboarding, profil configuré mais pas encore connecté,
  // déconnexion...) : toujours proposer LES DEUX chemins plutôt qu'un seul
  // CTA conditionné à onboardingSource, qui pouvait rester `null` (profil
  // antérieur à ce champ) et laisser une bibliothèque vide sans aucune action
  // possible — jamais une page blanche.
  const showGetStartedCta =
    libraryLoaded && !connected && libraryTracks.length === 0 && librarySearch === ''

  // <OnboardingWizard> et l'app-shell sont mutuellement exclusifs à l'écran
  // (l'un des deux seulement est visible, cf. .onboarding-overlay en
  // position:fixed/inset:0/opaque dans index.css qui couvre tout), mais
  // JAMAIS démontés l'un sans l'autre au même niveau que <audio> ci-dessous :
  // l'élément <audio> reste un frère toujours monté des deux, pas un enfant
  // de app-shell. Avant ce fix, ouvrir "Modifier ma clé externe" (Réglages)
  // remplaçait tout l'arbre par le wizard, démontant <audio> — la lecture en
  // cours s'arrêtait net sans passer par pause() (donc isPlaying restait
  // bloqué à true), et à la fermeture du wizard un <audio> tout neuf sans
  // src remontait : le curseur de la barre de lecture bougeait toujours
  // (état React préservé) mais Play ne relançait plus rien, parce que
  // l'effet qui pose audio.src ne se redéclenche que sur un changement de
  // currentTrack.id (cf. usePlayback.ts), jamais sur un simple remount.
  return (
    <>
      {wizardOpen ? (
        <OnboardingWizard
          onComplete={(source) => {
            setWizardOpen(false)
            setOnboardingSource(source)
            // Seul le chemin 'plugin' vient de réussir un vrai authLogin() —
            // le choix 'local' ("Mes fichiers") ne doit jamais se faire passer pour connecté.
            setConnected(source === 'plugin')
          }}
          onCancel={wizardCancelable ? () => setWizardOpen(false) : undefined}
        />
      ) : (
        <div className={`app-shell${sidebarCollapsed ? ' sidebar-collapsed' : ''}`}>
      {postImportChoiceOpen && (
        <div className="onboarding-overlay">
          <div className="onboarding-card card">
            <h2>Bibliothèque importée</h2>
            <p>
              {importResult?.totalTracksInLibrary ?? 0} titre
              {(importResult?.totalTracksInLibrary ?? 0) > 1 ? 's' : ''} dans votre bibliothèque. Téléchargez-les
              pour les écouter hors ligne.
            </p>
            <div className="settings-row">
              {spotifyEnabled && (
                <button className="btn-primary" onClick={handleDownloadAllFromChoice}>
                  Tout télécharger
                </button>
              )}
              <button onClick={handleChoosePlaylistsFromChoice}>Choisir des playlists</button>
            </div>
          </div>
        </div>
      )}

      {restoreChoice && (
        <div className="onboarding-overlay">
          <div className="onboarding-card card">
            <h2>Restaurer une sauvegarde</h2>
            <p>{restoreChoice.message}</p>
            <div className="settings-row">
              <button className="btn-primary" onClick={() => handleRestoreChoice('merge')}>
                Fusionner
              </button>
              <button onClick={() => handleRestoreChoice('overwrite')}>Remplacer</button>
              <button onClick={() => setRestoreChoice(null)}>Annuler</button>
            </div>
          </div>
        </div>
      )}

      <Sidebar
        viewMode={viewMode}
        viewPlaylistId={viewPlaylistId}
        collapsed={sidebarCollapsed}
        onToggleCollapse={() => setSidebarCollapsed((v) => !v)}
        onSelectLibrary={() => goToView('library')}
        onSelectLiked={() => goToView('playlist', 0)}
        onSelectPlaylistsGrid={() => goToView('playlists-grid')}
        onSelectArtistsGrid={handleSelectArtists}
        onSelectSettings={() => goToView('settings')}
        onSelectAchievements={() => goToView('achievements')}
      />

      <main className="main-content" ref={mainContentRef}>
        {nowPlayingExpanded ? (
          <div className="now-playing-enter">
            <NowPlayingView
              currentTrack={currentTrack}
              playback={playback}
              hasNext={hasNext}
              hasPrevious={hasPrevious}
              onNext={playNext}
              onPrevious={playPrevious}
              shuffle={shuffle}
              onToggleShuffle={toggleShuffle}
              queue={queue}
              upNext={upNext}
              upNextContextLabel={upNextContextLabel}
              onClearQueue={clearQueue}
              onMoveInQueue={moveInQueue}
              onReorderQueue={reorderQueue}
              onRemoveFromQueue={removeFromQueue}
              onPlayFromQueue={playFromQueue}
              onReorderUpcoming={reorderUpcoming}
              onRemoveUpcoming={removeFromContext}
              onPlayUpcoming={playFromUpNext}
            />
          </div>
        ) : (
          <>
            {viewMode === 'library' && showEmptyLibraryCta && (
              <div className="card empty-library-card">
                <h2>Bienvenue dans Déspote Hi-Fi</h2>
                <p>Commencez par importer vos playlists et titres likés depuis externe.</p>
                <button className="btn-primary" onClick={() => handleImport(true)} disabled={importing}>
                  {importing ? (
                    <>
                      <Spinner /> Import en cours (peut prendre plusieurs minutes)...
                    </>
                  ) : (
                    'Importer depuis externe'
                  )}
                </button>
                {importError && <p className="error-text">Erreur : {importError}</p>}
              </div>
            )}

            {viewMode === 'library' && showGetStartedCta && (
              <div className="get-started">
                <h2>Aucun titre pour l'instant</h2>
                <p className="small-text">Connectez externe ou ajoutez vos propres fichiers pour commencer.</p>
                {/* Même grille de choix que l'écran 1 du wizard (OnboardingWizard.tsx)
                    — poids visuel égal entre les deux options, pas de bouton principal
                    + lien annexe. SourcesSection est le même composant que Réglages →
                    Sources (§08, SettingsView.tsx), réutilisé tel quel plutôt que
                    dupliqué : ajouter sa première source se fait sans quitter cette
                    page. */}
                <div className="choice-grid">
                  <div className="card">
                    <h3>externe</h3>
                    <p className="small-text">Importe automatiquement playlists et titres likés.</p>
                    <button className="btn-primary" onClick={handleLogin} disabled={loggingIn}>
                      {loggingIn ? (
                        <>
                          <Spinner /> Connexion en cours (voir le navigateur)...
                        </>
                      ) : (
                        'Se connecter à externe'
                      )}
                    </button>
                    {authError && <p className="error-text">Erreur : {authError}</p>}
                  </div>
                  <div>
                    <h3>Mes fichiers</h3>
                    <SourcesSection
                      sources={sources}
                      onChooseFolder={window.despote.chooseSourceFolder}
                      onTestSftp={window.despote.testSftpSource}
                      onCreate={handleCreateSource}
                      onDelete={handleDeleteSource}
                      onScan={handleScanSource}
                      scanningSourceId={scanningSourceId}
                      scanProgress={sourceScanProgress}
                      scanResult={sourceScanResult}
                      scanError={sourceScanError}
                    />
                  </div>
                </div>
              </div>
            )}

            {viewMode === 'library' && !showEmptyLibraryCta && !showGetStartedCta && (
              <div className="library-view">
                <h2>Tous les titres</h2>
                <div className="library-toolbar">
                  <label htmlFor="library-search" className="sr-only">
                    Rechercher un titre, artiste ou album
                  </label>
                  <input
                    id="library-search"
                    type="text"
                    placeholder="Rechercher un titre, artiste ou album..."
                    value={librarySearch}
                    onChange={(e) => setLibrarySearch(e.target.value)}
                    className="library-search-input"
                  />
                  <select value={librarySortBy} onChange={(e) => setLibrarySortBy(e.target.value as typeof librarySortBy)}>
                    <option value="added_at">Date d'ajout</option>
                    <option value="title">Titre</option>
                    <option value="artist">Artiste</option>
                    <option value="album">Album</option>
                  </select>
                  <button onClick={() => setLibrarySortDir((d) => (d === 'asc' ? 'desc' : 'asc'))}>
                    {librarySortDir === 'asc' ? '↑ Croissant' : '↓ Décroissant'}
                  </button>
                </div>
                <p className="small-text">
                  {libraryTracks.length} résultat{libraryTracks.length > 1 ? 's' : ''}
                </p>
                <TrackTable
                  tracks={libraryTracks}
                  currentTrackId={currentTrackId}
                  isPlaying={playback.isPlaying}
                  playlists={playlistOptions}
                  spotifyEnabled={spotifyEnabled}
                  onPlay={handlePlayFromLibrary}
                  onTogglePlay={playback.togglePlay}
                  onAddToQueue={addToQueue}
                  onAddToPlaylist={handleAddTrackToPlaylist}
                  onDownloadTrack={handleDownloadTrack}
                  onDeleteTrack={handleDeleteTrack}
                  onOpenArtist={handleOpenArtist}
                  onOpenAlbum={handleOpenAlbumFromLocal}
                />
              </div>
            )}

            {viewMode === 'playlist' && viewPlaylistId !== null && activePlaylistInfo && (
              <PlaylistView
                playlistInfo={activePlaylistInfo}
                canManage={viewPlaylistId !== 0}
                onBack={viewPlaylistId !== 0 ? () => goToView('playlists-grid') : undefined}
                tracks={playlistViewTracks}
                currentTrackId={currentTrackId}
                isPlaying={playback.isPlaying}
                playlists={playlistOptions}
                spotifyEnabled={spotifyEnabled}
                onPlay={handlePlayFromPlaylist}
                onTogglePlay={playback.togglePlay}
                onAddToQueue={addToQueue}
                onAddToPlaylist={handleAddTrackToPlaylist}
                onRemoveFromPlaylist={viewPlaylistId !== 0 ? handleRemoveFromCurrentPlaylist : undefined}
                onDownloadTrack={handleDownloadTrack}
                onDeleteTrack={handleDeleteTrack}
                onOpenArtist={handleOpenArtist}
                onOpenAlbum={handleOpenAlbumFromLocal}
                isDownloading={(playlistDownloadingNow[viewPlaylistId]?.length ?? 0) > 0}
                downloadingNow={playlistDownloadingNow[viewPlaylistId] ?? []}
                progress={playlistProgress[viewPlaylistId]}
                errorMessage={playlistErrorMessages[viewPlaylistId]}
                failures={playlistFailedTracks[viewPlaylistId] ?? []}
                onDownload={() => handleDownloadPlaylist(viewPlaylistId)}
                onPause={() => handlePausePlaylist(viewPlaylistId)}
                isRenaming={renamingPlaylistId === viewPlaylistId}
                renameValue={renameValue}
                onRenameValueChange={setRenameValue}
                onStartRename={() => {
                  setRenamingPlaylistId(viewPlaylistId)
                  setRenameValue(activePlaylistInfo.name)
                }}
                onConfirmRename={() => handleConfirmRename(viewPlaylistId)}
                onCancelRename={() => setRenamingPlaylistId(null)}
                onDelete={() => handleDeletePlaylist(viewPlaylistId)}
                onChangeCover={() => handleChangePlaylistCover(viewPlaylistId)}
                onRemoveCover={() => handleRemovePlaylistCover(viewPlaylistId)}
              />
            )}

            {viewMode === 'playlists-grid' && (
              <>
                <h2>Playlists</h2>
                <PlaylistsGrid
                  playlists={playlists}
                  onSelectPlaylist={(id) => goToView('playlist', id)}
                  newPlaylistName={newPlaylistName}
                  onNewPlaylistNameChange={setNewPlaylistName}
                  onCreatePlaylist={handleCreatePlaylist}
                  playlistDownloadingNow={playlistDownloadingNow}
                  onDownloadPlaylist={handleDownloadPlaylist}
                  onPausePlaylist={handlePausePlaylist}
                  renamingPlaylistId={renamingPlaylistId}
                  renameValue={renameValue}
                  onRenameValueChange={setRenameValue}
                  onStartRename={(id, name) => {
                    setRenamingPlaylistId(id)
                    setRenameValue(name)
                  }}
                  onConfirmRename={handleConfirmRename}
                  onCancelRename={() => setRenamingPlaylistId(null)}
                  onDeletePlaylist={handleDeletePlaylist}
                  onChangeCover={handleChangePlaylistCover}
                  onRemoveCover={handleRemovePlaylistCover}
                />
              </>
            )}

            {viewMode === 'artists-grid' && (
              <div className="library-view">
                <h2>Artistes</h2>
                <ArtistsGrid onSelectArtist={(id, name) => handleOpenArtist(id, name, 'artists-grid')} />
              </div>
            )}

            {(viewMode === 'artist' || (viewArtistId !== null)) && viewArtistId !== null && (
              <div style={{ display: viewMode === 'artist' ? undefined : 'none' }}>
                <ArtistView
                  key={viewArtistId}
                  artistId={viewArtistId}
                  artistName={viewArtistName}
                  spotifyEnabled={spotifyEnabled}
                  onGoToArtistsGrid={() => goToView('artists-grid')}
                  onOpenAlbum={handleOpenAlbumFromDiscography}
                  onPlayAlbum={handlePlayAlbumTracks}
                  onError={addToast}
                />
              </div>
            )}

            {(viewMode === 'album' || (viewAlbumExternalId !== null)) && viewAlbumExternalId !== null && (
              <div style={{ display: viewMode === 'album' ? undefined : 'none' }}>
                <AlbumView
                  key={viewAlbumExternalId}
                  albumExternalId={viewAlbumExternalId}
                  fallbackName={viewAlbumFallbackName}
                  meta={viewAlbumMeta}
                  spotifyEnabled={spotifyEnabled}
                  artistName={viewArtistId !== null ? viewArtistName : null}
                  onBack={() => goToView(viewArtistId !== null ? 'artist' : 'library')}
                  onGoToArtistsGrid={() => goToView('artists-grid')}
                  onGoToArtist={() => goToView('artist')}
                  playlists={playlistOptions}
                  currentTrackId={currentTrackId}
                  isPlaying={playback.isPlaying}
                  onPlayAlbum={handlePlayAlbumTracks}
                  onTogglePlay={playback.togglePlay}
                  onAddToQueue={addToQueue}
                  onAddToPlaylist={handleAddTrackToPlaylist}
                  onDownloadTrack={handleDownloadTrack}
                  onDeleteTrack={handleDeleteTrack}
                />
              </div>
            )}

            {viewMode === 'duplicates' && (
              <DuplicatesView
                onMerged={handleMerged}
                onBack={() => goToView('settings')}
                volume={playback.volume}
                onDuckMainPlayer={playback.duck}
                onUnduckMainPlayer={playback.unduck}
              />
            )}

            {viewMode === 'settings' && (
              <SettingsView
                electronVersion={electronVersion}
                updateStatus={updateStatus}
                onCheckForUpdates={handleCheckForUpdates}
                onInstallUpdate={handleInstallUpdate}
                dbHealth={dbHealth}
                activeProfileName={activeProfile.name}
                onSwitchProfile={handleSwitchProfile}
                onOpenDuplicates={() => goToView('duplicates')}
                themeMode={theme.mode}
                themeAccent={theme.accent}
                onThemeModeChange={theme.setMode}
                onThemeAccentChange={theme.setAccent}
                youtubeCookiesBrowser={youtubeCookies.browser}
                onYoutubeCookiesBrowserChange={youtubeCookies.setBrowser}
                artistImageProprietarySources={artistImageSources.proprietaryEnabled}
                onArtistImageProprietarySourcesChange={artistImageSources.setProprietaryEnabled}
                artistImageSync={artistImageSources.sync}
                onSyncArtistImages={artistImageSources.startSync}
                onStopArtistImageSync={artistImageSources.stopSync}
                connected={connected}
                usingExternalSource={onboardingSource === 'local'}
                authError={authError}
                loggingIn={loggingIn}
                onLogin={handleLogin}
                onLogout={handleLogout}
                onOpenOnboardingWizard={handleOpenOnboardingWizard}
                importing={importing}
                importResult={importResult}
                importError={importError}
                onImport={handleImport}
                syncing={syncing}
                syncResult={syncResult}
                syncError={syncError}
                onSync={handleSync}
                reconciling={reconciling}
                reconcileResult={reconcileResult}
                reconcileError={reconcileError}
                onReconcile={handleReconcileLikedTracks}
                syncingDiscographies={syncingDiscographies}
                syncDiscographiesResult={syncDiscographiesResult}
                syncDiscographiesError={syncDiscographiesError}
                onSyncDiscographies={handleSyncDiscographies}
                downloadStatus={downloadStatus}
                lastProgress={lastProgress}
                finishedReason={finishedReason}
                rateLimitedSeconds={rateLimitedSeconds}
                finishedErrorMessage={finishedErrorMessage}
                failedTracks={failedTracks}
                downloadingNow={downloadingNow}
                onEnqueue={handleEnqueue}
                onStartDownloads={handleStartDownloads}
                onStopDownloads={handleStopDownloads}
                onOpenMusicFolder={handleOpenMusicFolder}
                onOpenErrorLog={handleOpenErrorLog}
                onRetryFailed={handleRetryFailed}
                onRetryFailedTrack={handleRetryFailedTrack}
                onIgnoreFailedTrack={handleIgnoreFailedTrack}
                backupStatus={backupStatus}
                backupInProgress={backupInProgress}
                backupActionError={backupActionError}
                onCreateBackup={handleCreateBackup}
                onChooseBackupDestination={handleChooseBackupDestination}
                onOpenBackupFolder={handleOpenBackupFolder}
                restoreInProgress={restoreInProgress}
                restoreMessage={restoreMessage}
                onRestoreBackup={handleRestoreBackup}
                sources={sources}
                onChooseSourceFolder={window.despote.chooseSourceFolder}
                onTestSftpSource={window.despote.testSftpSource}
                onCreateSource={handleCreateSource}
                onDeleteSource={handleDeleteSource}
                onScanSource={handleScanSource}
                scanningSourceId={scanningSourceId}
                sourceScanProgress={sourceScanProgress}
                sourceScanResult={sourceScanResult}
                sourceScanError={sourceScanError}

                plugins={plugins}
                onTogglePlugin={handleTogglePlugin}
              />
            )}

            {viewMode === 'achievements' && <AchievementsView />}
          </>
        )}
      </main>

      <div className="player-bar" style={{ position: 'relative', display: 'flex', alignItems: 'center', gap: '1rem' }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <PlayerBar
            currentTrack={currentTrack}
            playback={playback}
            hasNext={hasNext}
            hasPrevious={hasPrevious}
            onNext={playNext}
            onPrevious={playPrevious}
            shuffle={shuffle}
            onToggleShuffle={toggleShuffle}
            expanded={nowPlayingExpanded}
            onExpand={() => withViewTransition(() => setNowPlayingExpanded((v) => !v))}
          />
        </div>
        {/* Masqués en vue "En cours de lecture" : son onglet "File" (cf.
            NowPlayingView) affiche déjà le même QueuePanel — éviter le doublon
            plutôt que de synchroniser deux instances. */}
        {!nowPlayingExpanded && (
          <>
            <button ref={queueBtnRef} onClick={() => setQueueOpen((v) => !v)} title="File d'attente">
              <ListMusic size={16} /> {queue.length > 0 ? queue.length : ''}
            </button>
            {queueOpen && (
              <div ref={queuePopoverRef} className="queue-popover">
                <QueuePanel
                  currentTrack={currentTrack}
                  cover={playback.cover}
                  isPlaying={playback.isPlaying}
                  contextLabel={upNextContextLabel}
                  queue={queue}
                  upNext={upNext}
                  onClear={clearQueue}
                  onMove={moveInQueue}
                  onReorder={reorderQueue}
                  onRemove={removeFromQueue}
                  onPlay={playFromQueue}
                  onReorderUpcoming={reorderUpcoming}
                  onRemoveUpcoming={removeFromContext}
                  onPlayUpcoming={playFromUpNext}
                />
              </div>
            )}
          </>
        )}
      </div>

      <div className="toast-container">
        {toasts.map((t) => (
          <div key={t.id} className="toast">
            {t.message}
          </div>
        ))}
      </div>
        </div>
      )}

      <audio
        ref={playback.audioRef}
        onTimeUpdate={playback.handleTimeUpdate}
        onLoadedMetadata={playback.handleLoadedMetadata}
        onEnded={() => {
          playback.handleEnded()
          if (playback.repeatMode === 'one') {
            playback.seek(0)
            playback.audioRef.current?.play()
          } else {
            playNext()
          }
        }}
        onPlay={playback.handlePlay}
        onPause={playback.handlePause}
      />
    </>
  )
}
