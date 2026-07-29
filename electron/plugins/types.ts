// Points d'extension exposés par le noyau aux plugins (10_ARCHITECTURE_PLUGINS.md §5).
// Chaque interface est versionnée indépendamment — un plugin peut n'implémenter
// qu'une seule des quatre interfaces, et le numéro de version permet au noyau de
// savoir à quel contrat s'attendre sans casser les plugins existants quand le
// contrat évolue (un bump de version majeure sur une interface = tous les plugins
// qui l'implémentent doivent être mis à jour, jamais silencieusement ignorés).

// ═══════════ MetadataProvider v1 ═══════════
// Résout un artiste/album/titre local vers des métadonnées enrichies (image,
// genre, année, biographie…). Le noyau en fournit une implémentation par défaut
// (MusicBrainz, cf. 12_METADONNEES_NOYAU.md) ; un plugin peut en proposer une
// autre ou en complément.

export interface EnrichedArtist {
  name: string
  imageUrl?: string
  genres?: string[]
  biography?: string
}

export interface EnrichedAlbum {
  title: string
  artistName: string
  coverUrl?: string
  releaseYear?: number
  genres?: string[]
  trackCount?: number
}

export interface EnrichedTrack {
  title: string
  artistName: string
  albumTitle?: string
  durationSeconds?: number
  trackNumber?: number
  discNumber?: number
  isrc?: string
  releaseYear?: number
}

export interface MetadataProviderV1 {
  readonly extension: 'metadata-provider'
  readonly version: 1
  readonly name: string
  resolveArtist(artistName: string): Promise<EnrichedArtist | null>
  resolveAlbum(artistName: string, albumTitle: string): Promise<EnrichedAlbum | null>
  resolveTrack(artistName: string, albumTitle: string, trackTitle: string): Promise<EnrichedTrack | null>
}

export type MetadataProvider = MetadataProviderV1

// ═══════════ ImportSource v1 ═══════════
// Scanne une origine externe (service tiers, dossier réseau…) et produit des
// candidats à insérer en bibliothèque. Le module 03 (dossier/SFTP) en est déjà
// une implémentation noyau-native ; un plugin peut en fournir une autre
// (import de playlists/likes).

export interface TrackCandidate {
  title: string
  artistName: string
  albumTitle?: string
  durationSeconds?: number
  externalId: string
  externalMetadata?: Record<string, unknown>
}

export interface PlaylistCandidate {
  name: string
  description?: string
  coverUrl?: string
  externalId: string
  tracks: TrackCandidate[]
}

export interface ImportSourceV1 {
  readonly extension: 'import-source'
  readonly version: 1
  readonly name: string
  readonly description: string
  listPlaylists(): Promise<PlaylistCandidate[]>
  listLikedTracks(): Promise<TrackCandidate[]>
  listChangedPlaylists(since: Date): Promise<string[]>
  listChangedLikedTracks(since: Date): Promise<{ added: string[]; removed: string[] }>
}

export type ImportSource = ImportSourceV1

// ═══════════ AudioFileProvider v1 ═══════════
// Étant donné un titre non encore possédé localement, obtient le fichier audio.
// Un service de téléchargement externe (via spotDL) en est une implémentation plugin ; une future source
// d'achat légal (Bandcamp, Qobuz) en serait une autre.

export interface AudioFileRequest {
  title: string
  artistName: string
  albumTitle?: string
  durationSeconds?: number
  externalId?: string
  externalMetadata?: Record<string, unknown>
}

export interface AudioFileResult {
  // Chemin absolu vers le fichier téléchargé (temporaire ou définitif).
  // Si needsMove est true, le noyau déplacera ce fichier vers le répertoire
  // musique avec un renommage atomique (atomicMove.ts).
  filePath: string
  format: string
  needsMove: boolean
}

export interface AudioFileProviderV1 {
  readonly extension: 'audio-file-provider'
  readonly version: 1
  readonly name: string
  downloadTrack(
    request: AudioFileRequest,
    onProgress: (percent: number) => void,
    signal: AbortSignal,
  ): Promise<AudioFileResult>
  // Annule tout téléchargement en cours, nettoie les fichiers temporaires.
  cancelAll(): Promise<void>
}

export type AudioFileProvider = AudioFileProviderV1

// ═══════════ LyricsSource v1 ═══════════
// Étant donné un titre, propose des paroles synchronisées (.lrc).

export interface LyricsResult {
  lrcContent: string
  source: string
  isSynced: boolean
}

export interface LyricsSourceV1 {
  readonly extension: 'lyrics-source'
  readonly version: 1
  readonly name: string
  fetchLyrics(artistName: string, trackTitle: string, durationSeconds?: number): Promise<LyricsResult | null>
}

export type LyricsSource = LyricsSourceV1

// ═══════════ Manifeste de plugin ═══════════

export interface PluginCapabilities {
  network?: {
    domains: string[]
  }
  filesystem?: {
    // Chemins exprimés relativement à la racine musique du profil actif,
    // jamais un chemin absolu arbitraire.
    paths: string[]
  }
  database?: {
    tablePrefix: string
    // Tables noyau → colonnes que le plugin y ajoute (ex. { "tracks": ["external_id", "external_metadata_json"] })
    columns: Record<string, string[]>
  }
  processes?: {
    // Noms de binaires autorisés (ex. "spotdl.exe"), jamais un chemin absolu.
    allowed: string[]
  }
  ipcChannels: string[]
}

export interface PluginManifest {
  id: string
  version: string
  coreVersionRange: string
  capabilities: PluginCapabilities
  // Noms des points d'extension implémentés : 'metadata-provider', 'import-source',
  // 'audio-file-provider', 'lyrics-source'.
  extensions: string[]
}

// ═══════════ Module de plugin (exporté par son index) ═══════════

// Contexte passé à un plugin lors de son activation. Les fonctions
// d'enforcement vérifient le manifeste À L'USAGE, pas seulement au
// chargement — cf. 10_ARCHITECTURE_PLUGINS.md §4 et §8.
export interface PluginContext {
  id: string
  manifest: PluginManifest
  musicRoot: string
  // Lève si le domaine n'est pas déclaré dans capabilities.network.domains.
  checkNetworkAccess(domain: string): void
  // Lève si le chemin n'est pas déclaré dans capabilities.filesystem.paths.
  checkFileAccess(requestedPath: string): void
  // Lève si le canal IPC n'est pas déclaré dans capabilities.ipcChannels.
  checkIpcAccess(channel: string): void
  // Lève si le binaire n'est pas déclaré dans capabilities.processes.allowed.
  checkProcessAccess(binaryName: string): void
}

export interface PluginModule {
  metadataProviders?: MetadataProvider[]
  importSources?: ImportSource[]
  audioFileProviders?: AudioFileProvider[]
  lyricsSources?: LyricsSource[]
  // Migrations de schéma propres au plugin, triées par version.
  migrations?: PluginMigration[]
  // Appelé à l'activation (enregistrement IPC, initialisation…).
  activate?(ctx: PluginContext): void | Promise<void>
  // Appelé à la désactivation (nettoyage IPC, arrêt processus…).
  deactivate?(): void | Promise<void>
  // Appelé après l'activation d'un profil — le plugin peut initialiser
  // ses ressources (resetStaleDownloads, etc.). Le noyau appelle ce hook
  // UNE fois pour chaque plugin actif, dans l'ordre de chargement.
  onProfileActivate?(): void | Promise<void>
  // Appelé AVANT la désactivation ou le changement de profil — le plugin
  // doit nettoyer son état (resetQueueState, requestStop, etc.).
  // Le noyau appelle ce hook sur tous les plugins actifs.
  onProfileDeactivate?(): void | Promise<void>
  // Appelé AVANT que l'app ne quitte (before-quit). Le plugin doit
  // arrêter ses processus externes (killActiveSpotdlProcesses, etc.).
  onAppQuit?(): void
}

// ═══════════ Migration de schéma par plugin ═══════════

import type Database from 'better-sqlite3-multiple-ciphers'

export interface PluginMigration {
  version: number
  up(db: Database.Database): void
}

// ═══════════ État interne du chargeur ═══════════

export interface LoadedPlugin {
  module: PluginModule
  manifest: PluginManifest
  dirPath: string
  enabled: boolean
  schemaVersion: number
}
