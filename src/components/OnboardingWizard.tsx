import { useEffect, useState } from 'react'
import { Spinner } from './Indicators'

interface OnboardingWizardProps {
  // Le chemin emprunté : App.tsx en a besoin pour ne mettre `connected` à
  // true QUE si une vraie connexion plugin vient
  // d'aboutir (handleConnect → 'plugin'), jamais pour le choix "mes fichiers"
  // (handleUseExternalSource → 'local'). Ces deux valeurs DOIVENT rester
  // distinctes — un renommage global les avait fait
  // collisionner par le passé (les deux devenaient 'external'), cassant tout
  // gating post-onboarding (bug du 30/07/2026).
  onComplete: (source: 'plugin' | 'local') => void
  // Absent lors du premier lancement (wizard bloquant, pas d'échappatoire
  // tant qu'aucun Client ID n'est configuré) — présent quand rouvert depuis
  // Réglages ("Modifier ma clé externe"), où annuler doit ramener à l'app.
  onCancel?: () => void
}

type Screen = 1 | 2 | 3 | 4 | 5

export default function OnboardingWizard({ onComplete, onCancel }: OnboardingWizardProps) {
  const [screen, setScreen] = useState<Screen>(1)
  const [redirectUri, setRedirectUri] = useState('')
  const [copied, setCopied] = useState(false)

  const [clientIdInput, setClientIdInput] = useState('')
  const [validating, setValidating] = useState(false)
  const [validated, setValidated] = useState(false)
  const [validationError, setValidationError] = useState<string | null>(null)

  const [connecting, setConnecting] = useState(false)
  const [connectError, setConnectError] = useState<string | null>(null)

  const [choosingExternal, setChoosingExternal] = useState(false)

  // Présence d'un plugin externe : détermine si l'entrée "Se connecter à
  // externe" est affichée à l'écran d'accueil (module 13, Option B).
  const [spotifyAvailable, setSpotifyAvailable] = useState(false)

  useEffect(() => {
    window.despote.getRedirectUri().then(setRedirectUri)
    window.despote.getPluginConfig('spotify', 'clientId').then((clientId) => {
      if (clientId) setClientIdInput(clientId)
    })
    window.despote.isPluginEnabled('spotify').then(setSpotifyAvailable)
  }, [])

  async function handleCopyRedirectUri() {
    await navigator.clipboard.writeText(redirectUri)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  async function handleValidate() {
    setValidating(true)
    setValidationError(null)
    try {
      const result = await window.despote.validateClientId(clientIdInput)
      if (result.valid) {
        setValidated(true)
      } else {
        setValidated(false)
        setValidationError(result.message ?? 'Client ID invalide.')
      }
    } finally {
      setValidating(false)
    }
  }

  // Modifier le Client ID invalide une validation précédente : sans ça, on
  // pourrait passer à l'écran 5 avec un champ modifié après coup mais jamais
  // revalidé.
  function handleClientIdChange(value: string) {
    setClientIdInput(value)
    setValidated(false)
    setValidationError(null)
  }

  async function handleConnect() {
    setConnecting(true)
    setConnectError(null)
    try {
      await window.despote.setPluginConfig('spotify', 'clientId', clientIdInput)
      await window.despote.authLogin()
      await window.despote.setAppState('onboardingSource', 'plugin')
      onComplete('plugin')
    } catch (err) {
      setConnectError(err instanceof Error ? err.message : String(err))
    } finally {
      setConnecting(false)
    }
  }

  // Choix "Mes fichiers" de l'écran 1 (premier lancement uniquement, cf.
  // !onCancel plus bas) : termine l'onboarding directement, sans jamais poser
  // de Client ID ni ouvrir de flow OAuth. onboardingSource='local' est ce
  // que App.tsx lit ensuite pour ne plus jamais rouvrir ce wizard au
  // démarrage (cf. le gating dans App.tsx).
  async function handleUseExternalSource() {
    setChoosingExternal(true)
    try {
      await window.despote.setAppState('onboardingSource', 'local')
      onComplete('local')
    } finally {
      setChoosingExternal(false)
    }
  }

  return (
    <div className="onboarding-overlay">
      <div className="onboarding-card card" role="dialog" aria-modal="true" aria-label="Assistant de connexion externe">
        {onCancel && (
          <button className="onboarding-cancel" onClick={onCancel}>
            Annuler
          </button>
        )}

        {screen === 1 && (
          <>
            {/* SCREENSHOT: écran de bienvenue */}
            <img src="/icons/icon.png" alt="" className="onboarding-logo" width={64} height={64} />
            <h2>Bienvenue dans Déspote Hi-Fi</h2>
            <p className="small-text">
              Choisissez comment remplir votre bibliothèque — vous pourrez changer d'avis plus tard
              dans Réglages.
            </p>
            <div className="choice-grid">
              {spotifyAvailable && (
                <div className="card">
                  <h3>Spotify</h3>
                  <p className="small-text">
                    Importe automatiquement playlists et titres likés. Nécessite votre propre clé
                    d'accès Spotify (quelques minutes, une seule fois).
                  </p>
                  <button className="btn-primary" onClick={() => setScreen(2)}>
                    Se connecter à Spotify
                  </button>
                </div>
              )}
              <div
                className="card"
                style={
                  !spotifyAvailable
                    ? { borderColor: '#1db954', borderWidth: '2px' }
                    : undefined
                }
              >
                <h3>Mes fichiers</h3>
                <p className="small-text">
                  Dossier local, NAS, ou serveur SFTP — copiés dans votre bibliothèque.
                </p>
                <button onClick={handleUseExternalSource} disabled={choosingExternal}>
                  {choosingExternal ? 'Un instant...' : 'Utiliser mes fichiers'}
                </button>
              </div>
            </div>
            {spotifyAvailable && (
              <p className="small-text">
                Usage strictement privé, sans garantie. Si vous connectez Spotify, le téléchargement
                des musiques passe par des sources tierces (YouTube) : une zone grise légale assumée
                pour un usage personnel — ne partagez jamais les fichiers obtenus. En continuant,
                vous acceptez ces conditions.
              </p>
            )}
          </>
        )}

        {screen === 2 && (
          <>
            {/* SCREENSHOT: dashboard externe Developer, bouton "Create app" */}
            <h2>Créez votre clé d'accès</h2>
            <ol className="onboarding-steps">
              <li>Cliquez sur le bouton ci-dessous pour ouvrir le site des développeurs externe.</li>
              <li>Connectez-vous avec votre compte externe habituel.</li>
              <li>Cliquez sur « Create app ».</li>
              <li>Donnez-lui n'importe quel nom, par exemple « Ma bibliothèque ».</li>
              <li>Une description : n'importe laquelle convient.</li>
              <li>Cochez la case « Web API ».</li>
              <li>Ne fermez pas cette fenêtre : l'adresse à coller est à l'écran suivant.</li>
            </ol>
            <button onClick={() => window.despote.openExternalDashboard()}>Ouvrir le site externe</button>{' '}
            <button className="btn-primary" onClick={() => setScreen(3)}>
              Suivant
            </button>
            <p className="small-text">
              <button className="onboarding-back" onClick={() => setScreen(1)}>
                Retour
              </button>
            </p>
          </>
        )}

        {screen === 3 && (
          <>
            {/* SCREENSHOT: champ "Redirect URI" dans le formulaire externe */}
            <h2>Collez cette adresse dans externe</h2>
            <p>
              Dans le formulaire externe, trouvez le champ « Redirect URI ». Copiez l'adresse
              ci-dessous, collez-la dans ce champ, cliquez sur « Add », puis enregistrez (Save).
            </p>
            <label htmlFor="onboarding-redirect-uri" className="field-label">
              Adresse de redirection
            </label>
            <input
              id="onboarding-redirect-uri"
              type="text"
              value={redirectUri}
              readOnly
              className="onboarding-input-full"
            />
            <p>
              <button onClick={handleCopyRedirectUri}>{copied ? 'Copié !' : 'Copier'}</button>{' '}
              <button className="btn-primary" onClick={() => setScreen(4)}>
                Suivant
              </button>
            </p>
            <p className="small-text">
              <button className="onboarding-back" onClick={() => setScreen(2)}>
                Retour
              </button>
            </p>
          </>
        )}

        {screen === 4 && (
          <>
            {/* SCREENSHOT: page Settings de l'app externe, Client ID visible en haut */}
            <h2>Récupérez votre Client ID</h2>
            <p>
              Une fois votre app créée et enregistrée, ouvrez ses paramètres (Settings). Le
              « Client ID » s'affiche en haut de la page. Copiez-le et collez-le ici.
            </p>
            <label htmlFor="onboarding-client-id" className="field-label">
              Client ID
            </label>
            <input
              id="onboarding-client-id"
              type="text"
              value={clientIdInput}
              onChange={(e) => handleClientIdChange(e.target.value)}
              placeholder="Collez votre Client ID ici"
              className="onboarding-input-full"
            />
            <p>
              <button onClick={handleValidate} disabled={validating || clientIdInput.trim().length === 0}>
                {validating ? (
                  <>
                    <Spinner />
                    Validation...
                  </>
                ) : (
                  'Valider'
                )}
              </button>{' '}
              <button className="btn-primary" onClick={() => setScreen(5)} disabled={!validated}>
                Suivant
              </button>
            </p>
            {validationError && <p className="error-text">{validationError}</p>}
            {validated && <p className="small-text">Client ID valide.</p>}
            <p className="small-text">
              <button className="onboarding-back" onClick={() => setScreen(3)}>
                Retour
              </button>
            </p>
          </>
        )}

        {screen === 5 && (
          <>
            <h2>Tout est prêt</h2>
            <p>
              Cliquez sur le bouton ci-dessous pour vous connecter à Spotify et commencer à
              importer votre bibliothèque.
            </p>
            <button className="btn-primary" onClick={handleConnect} disabled={!validated || connecting}>
              {connecting ? (
                <>
                  <Spinner />
                  Connexion en cours (voir le navigateur)...
                </>
              ) : (
                'Se connecter à Spotify'
              )}
            </button>
            {connectError && <p className="error-text">Erreur : {connectError}</p>}
            <p className="small-text">
              <button className="onboarding-back" onClick={() => setScreen(4)} disabled={connecting}>
                Retour
              </button>
            </p>
          </>
        )}
      </div>
    </div>
  )
}
