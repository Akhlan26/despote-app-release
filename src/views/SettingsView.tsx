import { Check, CheckCircle2, CopyCheck, XCircle } from 'lucide-react'
import { ProgressBar, Spinner } from '../components/Indicators'
import { THEME_ACCENTS, type ThemeAccent, type ThemeMode } from '../hooks/useTheme'
import { COOKIE_BROWSERS } from '../hooks/useYoutubeCookiesBrowser'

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
  title: string
  artist: string
  error: string
}

interface SettingsViewProps {
  electronVersion: string | null
  dbHealth: { encrypted: boolean; tables: string[]; trackCount: number } | 'error' | null
  activeProfileName: string
  onSwitchProfile: () => void

  themeMode: ThemeMode
  themeAccent: ThemeAccent
  onThemeModeChange: (mode: ThemeMode) => void
  onThemeAccentChange: (accent: ThemeAccent) => void

  youtubeCookiesBrowser: string | null
  onYoutubeCookiesBrowserChange: (browser: string | null) => void

  onOpenDuplicates: () => void

  connected: boolean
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
}

// Les playlists (créer/renommer/supprimer/télécharger) ne sont plus gérées
// ici : ces actions vivent maintenant directement dans PlaylistsGrid et
// PlaylistView, au plus près de la playlist concernée plutôt que dans un menu
// séparé qui obligeait à choisir dans un menu déroulant.
export default function SettingsView(props: SettingsViewProps) {
  const {
    electronVersion,
    dbHealth,
    activeProfileName,
    onSwitchProfile,
    onOpenDuplicates,
    themeMode,
    themeAccent,
    onThemeModeChange,
    onThemeAccentChange,
    youtubeCookiesBrowser,
    onYoutubeCookiesBrowserChange,
    connected,
    authError,
    loggingIn,
    onLogin,
    onLogout,
    onOpenOnboardingWizard,
    importing,
    importResult,
    importError,
    onImport,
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
  } = props

  return (
    <>
      <h2>Apparence</h2>
      <div className="card">
        <p className="small-text">Mode</p>
        <div style={{ display: 'flex', gap: '0.5em', marginBottom: '1em' }}>
          <button
            className={themeMode === 'dark' ? 'btn-primary' : undefined}
            aria-pressed={themeMode === 'dark'}
            onClick={() => onThemeModeChange('dark')}
          >
            Sombre
          </button>
          <button
            className={themeMode === 'light' ? 'btn-primary' : undefined}
            aria-pressed={themeMode === 'light'}
            onClick={() => onThemeModeChange('light')}
          >
            Clair
          </button>
        </div>

        <p className="small-text">Couleur des boutons</p>
        <div style={{ display: 'flex', gap: '0.5em' }}>
          {THEME_ACCENTS.map((a) => (
            <button
              key={a.key}
              onClick={() => onThemeAccentChange(a.key)}
              title={a.label}
              aria-pressed={themeAccent === a.key}
              style={{
                width: 36,
                height: 36,
                padding: 0,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                background: a.color,
              }}
            >
              {themeAccent === a.key && <Check size={16} color="#0a0a0a" />}
            </button>
          ))}
        </div>
      </div>

      <h2>Profil</h2>
      <div className="card">
        <p>
          Connecté en tant que <strong>{activeProfileName}</strong>
        </p>
        <p className="small-text">
          Chaque profil a sa propre bibliothèque, son propre compte Spotify et son propre code de verrouillage.
        </p>
        <button onClick={onSwitchProfile}>Changer de profil</button>
      </div>

      <h2>Compte &amp; bibliothèque</h2>
      <div className="card">
        <p className="small-text">
          Version app : {electronVersion ?? '...'}
          {dbHealth && dbHealth !== 'error' && ` — base chiffrée : ${dbHealth.encrypted ? 'oui' : 'non'} — ${dbHealth.trackCount} titres en base`}
          {dbHealth === 'error' && ' — erreur d\'ouverture de la base'}
        </p>
        <button onClick={onOpenErrorLog}>Voir les logs d'erreurs</button>

        <p>Spotify : {connected ? 'connecté' : 'non connecté'}</p>
        {connected ? (
          <button onClick={onLogout}>Se déconnecter</button>
        ) : (
          <button className="btn-primary" onClick={onLogin} disabled={loggingIn}>
            {loggingIn ? 'Connexion en cours (voir le navigateur)...' : 'Se connecter à Spotify'}
          </button>
        )}{' '}
        <button onClick={onOpenOnboardingWizard}>Modifier ma clé Spotify</button>
        {authError && <p className="error-text">Erreur : {authError}</p>}

        {connected && (
          <>
            <div style={{ marginTop: '0.8em' }}>
              <button className="btn-primary" onClick={onImport} disabled={importing}>
                {importing ? 'Import en cours (peut prendre plusieurs minutes)...' : 'Importer playlists + titres likés'}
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
          </>
        )}
      </div>

      <h2>Doublons</h2>
      <div className="card">
        <p className="small-text">
          Détecte les titres probablement identiques dans votre bibliothèque (par similarité titre / artiste /
          durée) et vous laisse les fusionner un par un — jamais automatiquement.
        </p>
        <button onClick={onOpenDuplicates}>
          <CopyCheck size={14} /> Gérer les doublons
        </button>
      </div>

      <h2>Téléchargement de la bibliothèque</h2>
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
        <button onClick={onEnqueue}>Mettre en file les titres non téléchargés</button>{' '}
        {downloadStatus?.isDownloading ? (
          <button onClick={onStopDownloads}>Mettre en pause (après le titre en cours)</button>
        ) : (
          <button className="btn-primary" onClick={onStartDownloads}>
            Démarrer le téléchargement
          </button>
        )}{' '}
        <button onClick={onOpenMusicFolder}>Ouvrir le dossier des musiques</button>{' '}
        {failedTracks.length > 0 && (
          <button onClick={onRetryFailed}>Réessayer les échecs ({failedTracks.length})</button>
        )}
        {Object.values(downloadingNow).map((t, i) => (
          <p key={i} className="small-text" style={{ margin: '0.3em 0' }}>
            <Spinner />
            {t.artist} — {t.title}
          </p>
        ))}
        {failedTracks.length > 0 && (
          <div className="scroll-box" style={{ marginTop: '0.4em' }}>
            {failedTracks.map((f, i) => (
              <div key={i}>
                {f.artist} — {f.title} : {f.error}
              </div>
            ))}
          </div>
        )}
        {lastProgress && (
          <p className="small-text" style={{ display: 'flex', alignItems: 'center', gap: '0.4em' }}>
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
            Arrêté : limite de débit Spotify atteinte{rateLimitedSeconds ? ` — réessaie dans ${formatWaitDuration(rateLimitedSeconds)}` : ''}.
            Les titres restants sont toujours en attente, rien n'est perdu — relance simplement plus tard.
          </p>
        )}
        {finishedReason === 'error' && (
          <p className="error-text">
            Le téléchargement s'est arrêté à cause d'une erreur inattendue : {finishedErrorMessage ?? 'raison inconnue.'}
          </p>
        )}
      </div>

      <h2>Réduire les blocages YouTube</h2>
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
    </>
  )
}
