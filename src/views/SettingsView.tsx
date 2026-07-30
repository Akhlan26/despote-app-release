import { Ban, Check, CheckCircle2, CopyCheck, RotateCcw, XCircle } from 'lucide-react'
import { ProgressBar, Spinner } from '../components/Indicators'
import SourcesSection from '../components/SourcesSection'
import { THEME_ACCENTS, type ThemeAccent, type ThemeMode } from '../hooks/useTheme'
import { COOKIE_BROWSERS } from '../hooks/useYoutubeCookiesBrowser'
import type {
  UpdateStatus,
  SourceSummary,
  SourceType,
  SourceConfig,
  ScanProgress,
  ScanSummary,
} from '../../electron/preload'

function updateStatusLabel(status: UpdateStatus | null): string {
  if (!status) return ''
  switch (status.state) {
    case 'checking':
      return 'Recherche de mise à jour...'
    case 'available':
      return `Mise à jour ${status.version} trouvée, téléchargement...`
    case 'not-available':
      return 'Déjà à jour.'
    case 'downloading':
      return `Téléchargement en cours... ${status.percent}%`
    case 'downloaded':
      return `Mise à jour ${status.version} prête à installer.`
    case 'error':
      return `Erreur de mise à jour : ${status.message}`
  }
}

function formatWaitDuration(seconds: number): string {
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.round((seconds % 3600) / 60)
  if (hours === 0) return `${minutes} min`
  return `${hours} h${minutes > 0 ? ` ${minutes} min` : ''}`
}

interface DownloadProgressInfo {
  title: string
  artist: string
  status: 'downloading' | 'completed' | 'failed'
  error?: string
}

interface FailedTrack {
  externalId: string
  title: string
  artist: string
  error: string
}

interface SettingsViewProps {
  electronVersion: string | null
  updateStatus: UpdateStatus | null
  onCheckForUpdates: () => void
  onInstallUpdate: () => void
  dbHealth: { encrypted: boolean; tables: string[]; trackCount: number } | 'error' | null
  activeProfileName: string
  onSwitchProfile: () => void

  themeMode: ThemeMode
  themeAccent: ThemeAccent
  onThemeModeChange: (mode: ThemeMode) => void
  onThemeAccentChange: (accent: ThemeAccent) => void

  youtubeCookiesBrowser: string | null
  onYoutubeCookiesBrowserChange: (browser: string | null) => void

  artistImageProprietarySources: boolean
  onArtistImageProprietarySourcesChange: (enabled: boolean) => void
  // null = aucun passage en cours.
  artistImageSync: { done: number; total: number; found: number; currentArtist: string } | null
  onSyncArtistImages: () => void
  onStopArtistImageSync: () => void

  onOpenDuplicates: () => void

  connected: boolean
  // A choisi "sans externe" à l'onboarding (cf. OnboardingWizard.tsx) — évite
  // que "non connecté" se lise comme une erreur pour ce profil.
  usingExternalSource: boolean
  authError: string | null
  loggingIn: boolean
  onLogin: () => void
  onLogout: () => void
  onOpenOnboardingWizard: () => void

  importing: boolean
  importResult: {
    playlistsImported: number
    playlistsSkipped: { name: string; reason: string }[]
    totalTracksInLibrary: number
  } | null
  importError: string | null
  onImport: () => void

  syncing: boolean
  syncResult: {
    playlistsFastPathSkipped: number
    playlistsRefetched: number
    playlistsSkipped: { name: string; reason: string }[]
    likedTracksAdded: number
    likedTracksRemoved: number
    totalTracksInLibrary: number
  } | null
  syncError: string | null
  onSync: () => void
  reconciling: boolean
  reconcileResult: { likedTracksAdded: number; likedTracksRemoved: number } | null
  reconcileError: string | null
  onReconcile: () => void

  syncingDiscographies: boolean
  syncDiscographiesResult: {
    reason: 'done' | 'rate-limited' | 'already-running'
    total: number
    synced: number
    skipped: number
    retryAfterSeconds?: number
  } | null
  syncDiscographiesError: string | null
  onSyncDiscographies: () => void

  downloadStatus: {
    pending: number
    failed: number
    totalTracks: number
    downloadedTracks: number
    isDownloading: boolean
  } | null
  lastProgress: DownloadProgressInfo | null
  finishedReason: string | null
  rateLimitedSeconds: number | null
  finishedErrorMessage: string | null
  failedTracks: FailedTrack[]
  downloadingNow: Record<number, { title: string; artist: string }>
  onEnqueue: () => void
  onStartDownloads: () => void
  onStopDownloads: () => void
  onOpenMusicFolder: () => void
  onOpenErrorLog: () => void
  onRetryFailed: () => void
  onRetryFailedTrack: (externalId: string) => void
  onIgnoreFailedTrack: (externalId: string) => void

  backupStatus: {
    lastBackupAt: string | null
    lastBackupOk: boolean | null
    lastBackupError: string | null
    destination: string
  } | null
  backupInProgress: boolean
  backupActionError: string | null
  onCreateBackup: () => void
  onChooseBackupDestination: () => void
  onOpenBackupFolder: () => void
  restoreInProgress: boolean
  restoreMessage: string | null
  onRestoreBackup: () => void

  sources: SourceSummary[]
  onChooseSourceFolder: () => Promise<{ chosen: boolean; path?: string }>
  onTestSftpSource: (
    config: { host: string; port: number; username: string; remotePath: string },
    password: string,
  ) => Promise<{ ok: boolean; fingerprint?: string; error?: string }>
  onCreateSource: (
    type: SourceType,
    label: string,
    config: SourceConfig,
    password: string | null,
    hostKeyFingerprint: string | null,
  ) => Promise<{ ok: boolean; error?: string }>
  onDeleteSource: (id: number) => void
  onScanSource: (id: number) => void
  scanningSourceId: number | null
  sourceScanProgress: ScanProgress | null
  sourceScanResult: ScanSummary | null
  sourceScanError: string | null

  plugins: { id: string; version: string; displayName: string | null; description: string | null; enabled: boolean }[]
  onTogglePlugin: (pluginId: string, enable: boolean) => void
}

// Les playlists (créer/renommer/supprimer/télécharger) ne sont plus gérées
// ici : ces actions vivent maintenant directement dans PlaylistsGrid et
// PlaylistView, au plus près de la playlist concernée plutôt que dans un menu
// séparé qui obligeait à choisir dans un menu déroulant.
export default function SettingsView(props: SettingsViewProps) {
  const {
    electronVersion,
    updateStatus,
    onCheckForUpdates,
    onInstallUpdate,
    dbHealth,
    activeProfileName,
    onSwitchProfile,
    onOpenDuplicates,
    themeMode,
    themeAccent,
    onThemeModeChange,
    onThemeAccentChange,
    youtubeCookiesBrowser,
    artistImageProprietarySources,
    onArtistImageProprietarySourcesChange,
    artistImageSync,
    onSyncArtistImages,
    onStopArtistImageSync,
    onYoutubeCookiesBrowserChange,
    connected,
    usingExternalSource,
    authError,
    loggingIn,
    onLogin,
    onLogout,
    onOpenOnboardingWizard,
    importing,
    importResult,
    importError,
    onImport,
    syncing,
    syncResult,
    syncError,
    onSync,
    reconciling,
    reconcileResult,
    reconcileError,
    onReconcile,
    syncingDiscographies,
    syncDiscographiesResult,
    syncDiscographiesError,
    onSyncDiscographies,
    downloadStatus,
    lastProgress,
    finishedReason,
    rateLimitedSeconds,
    finishedErrorMessage,
    failedTracks,
    downloadingNow,
    onEnqueue,
    onStartDownloads,
    onStopDownloads,
    onOpenMusicFolder,
    onOpenErrorLog,
    onRetryFailed,
    onRetryFailedTrack,
    onIgnoreFailedTrack,
    backupStatus,
    backupInProgress,
    backupActionError,
    onCreateBackup,
    onChooseBackupDestination,
    onOpenBackupFolder,
    restoreInProgress,
    restoreMessage,
    onRestoreBackup,
    sources,
    onChooseSourceFolder,
    onTestSftpSource,
    onCreateSource,
    onDeleteSource,
    onScanSource,
    scanningSourceId,
    sourceScanProgress,
    sourceScanResult,
    sourceScanError,
    plugins,
    onTogglePlugin,
  } = props

  const spotifyEnabled = plugins.some((p) => p.id === 'spotify' && p.enabled)

  return (
    <>
      <section className="settings-section">
        <div className="settings-section-header">
          <span className="settings-section-index">01</span>
          <h2>Apparence</h2>
        </div>
        <div className="card">
          <p className="field-label">Mode</p>
          <div className="settings-row">
            <div className="segmented" role="group" aria-label="Mode d'affichage">
              <button aria-pressed={themeMode === 'dark'} onClick={() => onThemeModeChange('dark')}>
                Sombre
              </button>
              <button aria-pressed={themeMode === 'light'} onClick={() => onThemeModeChange('light')}>
                Clair
              </button>
            </div>
          </div>

          <p className="field-label settings-field-label-mt">
            Couleur des boutons
          </p>
          <div className="settings-row" role="group" aria-label="Couleur des boutons">
            {THEME_ACCENTS.map((a) => (
              <button
                key={a.key}
                className="settings-swatch"
                onClick={() => onThemeAccentChange(a.key)}
                title={a.label}
                aria-pressed={themeAccent === a.key}
                style={{ background: a.color }}
              >
                {themeAccent === a.key && <Check size={16} className="settings-swatch-check" />}
              </button>
            ))}
          </div>
        </div>
      </section>

      <section className="settings-section">
        <div className="settings-section-header">
          <span className="settings-section-index">02</span>
          <h2>Profil</h2>
        </div>
        <div className="card">
          <p>
            Connecté en tant que <strong>{activeProfileName}</strong>
          </p>
          <p className="small-text">
            Chaque profil a sa propre bibliothèque, son propre compte externe et son propre code de verrouillage.
          </p>
          <button onClick={onSwitchProfile}>Changer de profil</button>
        </div>
      </section>

      <section className="settings-section">
        <div className="settings-section-header">
          <span className="settings-section-index">03</span>
          <h2>Compte &amp; bibliothèque</h2>
        </div>
        <div className="card">
          <p className="small-text">
            Version app : {electronVersion ?? '...'}
            {dbHealth && dbHealth !== 'error' && ` — base chiffrée : ${dbHealth.encrypted ? 'oui' : 'non'} — ${dbHealth.trackCount} titres en base`}
            {dbHealth === 'error' && ' — erreur d\'ouverture de la base'}
          </p>
          <div className="settings-row">
            <button onClick={onOpenErrorLog}>Voir les logs d'erreurs</button>
            {updateStatus?.state === 'downloaded' ? (
              <button className="btn-primary" onClick={onInstallUpdate}>
                Redémarrer et installer la mise à jour
              </button>
            ) : (
              <button onClick={onCheckForUpdates} disabled={updateStatus?.state === 'checking' || updateStatus?.state === 'downloading'}>
                Vérifier les mises à jour
              </button>
            )}
          </div>
          {updateStatus && <p className="small-text">{updateStatusLabel(updateStatus)}</p>}

          {spotifyEnabled ? (
            <>
              <p className="settings-external-status">externe : {connected ? 'connecté' : 'non connecté'}</p>
              {!connected && usingExternalSource && (
                <p className="small-text">
                  Vous utilisez une source externe (dossier, NAS, SFTP) — connecter externe reste
                  possible à tout moment.
                </p>
              )}
              <div className="settings-row">
                {connected ? (
                  <button onClick={onLogout}>Se déconnecter</button>
                ) : (
                  <button className="btn-primary" onClick={onLogin} disabled={loggingIn}>
                    {loggingIn ? 'Connexion en cours (voir le navigateur)...' : 'Se connecter à externe'}
                  </button>
                )}
                <button onClick={onOpenOnboardingWizard}>Modifier ma clé externe</button>
              </div>
              {authError && <p className="error-text">Erreur : {authError}</p>}

              {connected && (
                <>
                  <div className="settings-row settings-row-mt">
                    <button className="btn-primary" onClick={onImport} disabled={importing}>
                      {importing ? 'Import en cours (peut prendre plusieurs minutes)...' : 'Importer playlists + titres likés'}
                    </button>
                    <button onClick={onSync} disabled={syncing}>
                      {syncing ? 'Synchronisation...' : 'Synchroniser (rapide)'}
                    </button>
                  </div>
                  {importResult && (
                    <ul className="small-text">
                      <li>Playlists importées : {importResult.playlistsImported}</li>
                      {importResult.playlistsSkipped.length > 0 && (
                        <li>
                          Playlists ignorées (inaccessibles via l'API, ex. playlists de marque) :{' '}
                          {importResult.playlistsSkipped.map((p) => p.name).join(', ')}
                        </li>
                      )}
                      <li>Titres dans la bibliothèque : {importResult.totalTracksInLibrary}</li>
                    </ul>
                  )}
                  {importError && <p className="error-text">Erreur : {importError}</p>}
                  {syncResult && (
                    <ul className="small-text">
                      <li>Playlists inchangées (ignorées, aucun appel réseau) : {syncResult.playlistsFastPathSkipped}</li>
                      <li>Playlists resynchronisées : {syncResult.playlistsRefetched}</li>
                      {syncResult.playlistsSkipped.length > 0 && (
                        <li>
                          Playlists ignorées (inaccessibles via l'API) :{' '}
                          {syncResult.playlistsSkipped.map((p) => p.name).join(', ')}
                        </li>
                      )}
                      <li>Nouveaux titres likés : {syncResult.likedTracksAdded}</li>
                      {syncResult.likedTracksRemoved > 0 && (
                        <li>Titres retirés des likés (conservés dans la bibliothèque) : {syncResult.likedTracksRemoved}</li>
                      )}
                      <li>Titres dans la bibliothèque : {syncResult.totalTracksInLibrary}</li>
                    </ul>
                  )}
                  {syncError && <p className="error-text">Erreur : {syncError}</p>}
                  <div className="settings-row settings-row-mt-sm">
                    <button onClick={onReconcile} disabled={reconciling}>
                      {reconciling ? 'Réconciliation...' : 'Réconciliation complète des titres likés'}
                    </button>
                  </div>
                  {reconcileResult && (
                    <p className="small-text">
                      {reconcileResult.likedTracksAdded} ajout(s), {reconcileResult.likedTracksRemoved} retrait(s) détecté(s).
                    </p>
                  )}
                  {reconcileError && <p className="error-text">Erreur : {reconcileError}</p>}
                  <div className="settings-row settings-row-mt-sm">
                    <button onClick={onSyncDiscographies} disabled={syncingDiscographies}>
                      {syncingDiscographies ? 'Synchronisation...' : 'Synchroniser les discographies (Pages Artiste)'}
                    </button>
                  </div>
                  <p className="small-text">
                    Pré-charge la discographie de chaque artiste connu depuis externe, en une seule fois — évite qu'ouvrir
                    une page Artiste jamais visitée déclenche un appel réseau à chaque clic (endpoint au quota serré).
                  </p>
                  {syncDiscographiesResult && (
                    <p className="small-text">
                      {syncDiscographiesResult.reason === 'already-running' && 'Une synchronisation est déjà en cours.'}
                      {syncDiscographiesResult.reason === 'done' &&
                        `Terminé : ${syncDiscographiesResult.synced} synchronisé(s), ${syncDiscographiesResult.skipped} déjà à jour ou ignoré(s), sur ${syncDiscographiesResult.total} artiste(s).`}
                      {syncDiscographiesResult.reason === 'rate-limited' &&
                        `Limite externe atteinte après ${syncDiscographiesResult.synced} artiste(s) synchronisé(s) sur ${syncDiscographiesResult.total} — réessayez dans ${formatWaitDuration(syncDiscographiesResult.retryAfterSeconds ?? 0)}. Les artistes déjà synchronisés sont conservés, relancer reprendra là où ça s'est arrêté.`}
                    </p>
                  )}
                  {syncDiscographiesError && <p className="error-text">Erreur : {syncDiscographiesError}</p>}
                </>
              )}
            </>
          ) : null}
        </div>
      </section>

      <section className="settings-section">
        <div className="settings-section-header">
          <span className="settings-section-index">04</span>
          <h2>Doublons</h2>
        </div>
        <div className="card">
          <p className="small-text">
            Détecte les titres probablement identiques dans votre bibliothèque (par similarité titre / artiste /
            durée) et vous laisse les fusionner un par un — jamais automatiquement.
          </p>
          <button className="btn-primary" onClick={onOpenDuplicates}>
            <CopyCheck size={14} /> Gérer les doublons
          </button>
        </div>
      </section>

      {spotifyEnabled && (
        <section className="settings-section">
          <div className="settings-section-header">
            <span className="settings-section-index">05</span>
            <h2>Téléchargement de la bibliothèque</h2>
        </div>
        <div className="card">
          {downloadStatus && (
            <>
              <ul className="small-text">
                <li>
                  Téléchargés : {downloadStatus.downloadedTracks} / {downloadStatus.totalTracks}
                </li>
                <li>En attente : {downloadStatus.pending}</li>
                <li>Échecs définitifs : {downloadStatus.failed}</li>
              </ul>
              <ProgressBar
                percent={
                  downloadStatus.totalTracks > 0
                    ? (100 * downloadStatus.downloadedTracks) / downloadStatus.totalTracks
                    : 0
                }
              />
            </>
          )}
          <div className="settings-row">
            <button onClick={onEnqueue}>Mettre en file les titres non téléchargés</button>
            {downloadStatus?.isDownloading ? (
              <button onClick={onStopDownloads}>Mettre en pause (après le titre en cours)</button>
            ) : (
              <button className="btn-primary" onClick={onStartDownloads}>
                Démarrer le téléchargement
              </button>
            )}
            <button onClick={onOpenMusicFolder}>Ouvrir le dossier des musiques</button>
            {failedTracks.length > 0 && (
              <button onClick={onRetryFailed}>Réessayer les échecs ({failedTracks.length})</button>
            )}
          </div>
          <div className="settings-downloading-list">
            {Object.values(downloadingNow).map((t, i) => (
              <div key={i} className="settings-downloading-item">
                <Spinner />
                <span className="settings-downloading-name">{t.artist} — {t.title}</span>
              </div>
            ))}
          </div>
          {failedTracks.length > 0 && (
            <div className="failed-tracks-list">
              {failedTracks.map((f) => (
                <div key={f.externalId} className="failed-track-row">
                  <div className="failed-track-info">
                    <span className="failed-track-title">{f.title}</span>
                    <span className="failed-track-artist">{f.artist}</span>
                    <span className="failed-track-error" title={f.error}>
                      {f.error}
                    </span>
                  </div>
                  <div className="failed-track-actions">
                    <button onClick={() => onRetryFailedTrack(f.externalId)} title="Réessayer ce titre">
                      <RotateCcw size={14} />
                    </button>
                    <button
                      onClick={() => onIgnoreFailedTrack(f.externalId)}
                      title="Ignorer ce titre (ne sera plus jamais retenté, même après un nouvel import externe)"
                    >
                      <Ban size={14} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
          {lastProgress && (
            <p className="small-text settings-last-progress">
              {lastProgress.status === 'completed' && (
                <>
                  <CheckCircle2 size={14} /> {lastProgress.artist} — {lastProgress.title}
                </>
              )}
              {lastProgress.status === 'failed' && (
                <>
                  <XCircle size={14} /> {lastProgress.artist} — {lastProgress.title} ({lastProgress.error})
                </>
              )}
            </p>
          )}
          {finishedReason === 'empty' && <p className="small-text">File d'attente terminée.</p>}
          {finishedReason === 'rate-limited' && (
            <p className="error-text">
              Arrêté : limite de débit externe atteinte{rateLimitedSeconds ? ` — réessaie dans ${formatWaitDuration(rateLimitedSeconds)}` : ''}.
              Les titres restants sont toujours en attente, rien n'est perdu — relance simplement plus tard.
            </p>
          )}
          {finishedReason === 'error' && (
            <p className="error-text">
              Le téléchargement s'est arrêté à cause d'une erreur inattendue : {finishedErrorMessage ?? 'raison inconnue.'}
            </p>
          )}
        </div>
      </section>
      )}

      {spotifyEnabled && (
      <section className="settings-section">
        <div className="settings-section-header">
          <span className="settings-section-index">06</span>
          <h2>Réduire les blocages YouTube</h2>
        </div>
        <div className="card">
          <p className="small-text">
            YouTube peut temporairement bloquer les téléchargements ("Sign in to confirm you're not a bot") après
            plusieurs titres d'affilée. Choisir un navigateur ici fait lire ses cookies de session par le
            téléchargeur — les requêtes ressemblent alors à celles d'un compte connecté plutôt qu'à un script
            anonyme, ce qui réduit nettement ces blocages.
          </p>
          <p className="small-text">
            Aucun cookie n'est copié ni stocké par Déspote Hi-Fi : ils restent dans le navigateur choisi, qui doit
            être fermé pendant le téléchargement (Windows verrouille son magasin de cookies tant qu'il est ouvert) et
            être connecté à YouTube. Désactivé par défaut — à activer seulement si les blocages deviennent gênants.
          </p>
          <select
            value={youtubeCookiesBrowser ?? ''}
            onChange={(e) => onYoutubeCookiesBrowserChange(e.target.value || null)}
          >
            <option value="">Désactivé</option>
            {COOKIE_BROWSERS.map((b) => (
              <option key={b.key} value={b.key}>
                {b.label}
              </option>
            ))}
          </select>
        </div>
      </section>
      )}

      <section className="settings-section">
        <div className="settings-section-header">
          <span className="settings-section-index">07</span>
          <h2>Portraits d'artiste</h2>
        </div>
        <div className="card">
          <p className="small-text">
            Les portraits sont cherchés d'abord dans des bases ouvertes (MusicBrainz, Wikidata, Wikimedia Commons),
            dont les images sont sous licence libre et affichées ici avec leur auteur et leur licence. Ces bases
            seules ne couvrent qu'environ deux tiers des artistes.
          </p>
          <p className="small-text">
            Deezer et Apple Music comblent le tiers restant (couverture quasi totale une fois activés), mais leurs
            conditions d'utilisation encadrent l'usage commercial. Les laisser activés est sans conséquence pour un
            usage privé ; les désactiver ramène l'app à des sources 100 % libres, au prix de portraits manquants.
          </p>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={artistImageProprietarySources}
              onChange={(e) => onArtistImageProprietarySourcesChange(e.target.checked)}
            />
            Autoriser Deezer et Apple Music comme sources de portraits
          </label>
          <p className="small-text">
            L'affichage d'un portrait ne déclenche jamais d'appel réseau : une grille d'artistes se peint
            instantanément, avec la pochette d'un album de l'artiste tant qu'aucun portrait n'a encore été récupéré.
            La récupération se fait ici, en une passe, et se poursuit là où elle s'est arrêtée si elle est
            interrompue.
          </p>
          <div className="settings-actions">
            <button onClick={onSyncArtistImages} disabled={artistImageSync !== null}>
              {artistImageSync !== null ? <Spinner /> : null} Récupérer les portraits manquants
            </button>
            {artistImageSync !== null && <button onClick={onStopArtistImageSync}>Arrêter</button>}
          </div>
          {artistImageSync !== null && (
            <p className="small-text">
              {artistImageSync.done} / {artistImageSync.total} artistes — {artistImageSync.found} portraits trouvés
              {artistImageSync.currentArtist ? ` · ${artistImageSync.currentArtist}` : ''}
            </p>
          )}
        </div>
      </section>

      <section className="settings-section">
        <div className="settings-section-header">
          <span className="settings-section-index">08</span>
          <h2>Sauvegarde</h2>
        </div>
        <div className="card">
          <p className="small-text">
            Exporte ta bibliothèque (playlists, titres likés, doublons déjà tranchés...) dans un fichier JSON sans
            aucun secret — stockable où tu veux (NAS, cloud perso). Ne sauvegarde pas les fichiers audio eux-mêmes,
            ton dossier Musique s'en charge déjà. Sauvegarde automatique silencieuse au lancement si la dernière
            date de plus de 7 jours.
          </p>
          <p className="small-text">Dossier de destination : {backupStatus?.destination ?? '...'}</p>
          <p className="small-text">
            {backupStatus?.lastBackupAt
              ? `Dernière sauvegarde : ${new Date(backupStatus.lastBackupAt).toLocaleString('fr-FR')} — ${backupStatus.lastBackupOk ? 'réussie' : 'échouée'}`
              : 'Aucune sauvegarde encore effectuée.'}
          </p>
          {backupStatus?.lastBackupOk === false && backupStatus.lastBackupError && (
            <p className="error-text">Erreur : {backupStatus.lastBackupError}</p>
          )}
          <div className="settings-row">
            <button className="btn-primary" onClick={onCreateBackup} disabled={backupInProgress}>
              {backupInProgress ? 'Sauvegarde en cours...' : 'Sauvegarder maintenant'}
            </button>
            <button onClick={onChooseBackupDestination}>Choisir un dossier</button>
            <button onClick={onOpenBackupFolder}>Ouvrir le dossier</button>
            <button onClick={onRestoreBackup} disabled={restoreInProgress}>
              {restoreInProgress ? 'Restauration en cours...' : 'Restaurer depuis un fichier'}
            </button>
          </div>
          {backupActionError && <p className="error-text">Erreur : {backupActionError}</p>}
          {restoreMessage && <p className="small-text">{restoreMessage}</p>}
        </div>
      </section>

      <section className="settings-section">
        <div className="settings-section-header">
          <span className="settings-section-index">09</span>
          <h2>Sources</h2>
        </div>
        <SourcesSection
          sources={sources}
          onChooseFolder={onChooseSourceFolder}
          onTestSftp={onTestSftpSource}
          onCreate={onCreateSource}
          onDelete={onDeleteSource}
          onScan={onScanSource}
          scanningSourceId={scanningSourceId}
          scanProgress={sourceScanProgress}
          scanResult={sourceScanResult}
          scanError={sourceScanError}
        />
      </section>

      {plugins.length > 0 && (
        <section className="settings-section">
          <div className="settings-section-header">
            <span className="settings-section-index">10</span>
            <h2>Modules</h2>
          </div>
          <div className="card">
            <p className="small-text">
              Les modules ajoutent des fonctionnalités à l'app (import externe, téléchargement
              de titres...). Chaque module s'active et se désactive ici — désactivé, aucun de
              ses boutons ou menus ne sera visible ailleurs dans l'app.
            </p>
            {plugins.map((p) => (
              <div key={p.id} className="settings-row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                <div>
                  <strong>{pluginLabel(p)}</strong>{' '}
                  <span className="small-text">v{p.version}</span>
                  <br />
                  <span className="small-text">{pluginDescription(p)}</span>
                </div>
                <div className="segmented" role="group" aria-label={`État du module ${p.id}`}>
                  <button
                    aria-pressed={p.enabled}
                    onClick={() => onTogglePlugin(p.id, true)}
                  >
                    Activé
                  </button>
                  <button
                    aria-pressed={!p.enabled}
                    onClick={() => onTogglePlugin(p.id, false)}
                  >
                    Désactivé
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
    </>
  )
}

function pluginLabel(p: { id: string; displayName: string | null }): string {
  return p.displayName ?? (p.id.charAt(0).toUpperCase() + p.id.slice(1))
}

function pluginDescription(p: { id: string; description: string | null }): string {
  return p.description ?? ''
}
