import { useState } from 'react'
import { Trash2 } from 'lucide-react'
import type { SourceSummary, SourceType, SourceConfig, ScanProgress, ScanSummary } from '../../electron/preload'

interface SourcesSectionProps {
  sources: SourceSummary[]
  onChooseFolder: () => Promise<{ chosen: boolean; path?: string }>
  onTestSftp: (
    config: { host: string; port: number; username: string; remotePath: string },
    password: string,
  ) => Promise<{ ok: boolean; fingerprint?: string; error?: string }>
  onCreate: (
    type: SourceType,
    label: string,
    config: SourceConfig,
    password: string | null,
    hostKeyFingerprint: string | null,
  ) => Promise<{ ok: boolean; error?: string }>
  onDelete: (id: number) => void
  onScan: (id: number) => void
  scanningSourceId: number | null
  scanProgress: ScanProgress | null
  scanResult: ScanSummary | null
  scanError: string | null
}

// État du formulaire d'ajout entièrement local : aucune autre partie de
// l'app n'a besoin d'observer "un champ SFTP en cours de saisie" — seule la
// liste des sources (props.sources) et l'état de scan sont partagés,
// remontés dans App.tsx comme le reste (import/sync/backup).
export default function SourcesSection({
  sources,
  onChooseFolder,
  onTestSftp,
  onCreate,
  onDelete,
  onScan,
  scanningSourceId,
  scanProgress,
  scanResult,
  scanError,
}: SourcesSectionProps) {
  const [type, setType] = useState<SourceType>('folder')
  const [label, setLabel] = useState('')
  const [folderPath, setFolderPath] = useState<string | null>(null)
  const [host, setHost] = useState('')
  const [port, setPort] = useState('22')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [remotePath, setRemotePath] = useState('/')
  // Empreinte de l'hôte une fois testée (TOFU, §3 du doc) : tant que ceci est
  // null, la création SFTP reste bloquée — on ne stocke jamais une source
  // SFTP sans que l'utilisateur ait vu et confirmé l'empreinte rencontrée.
  const [testedFingerprint, setTestedFingerprint] = useState<string | null>(null)
  const [testing, setTesting] = useState(false)
  const [creating, setCreating] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)

  function resetForm() {
    setLabel('')
    setFolderPath(null)
    setHost('')
    setPort('22')
    setUsername('')
    setPassword('')
    setRemotePath('/')
    setTestedFingerprint(null)
    setFormError(null)
  }

  async function handleChooseFolder() {
    const result = await onChooseFolder()
    if (result.chosen && result.path) {
      setFolderPath(result.path)
      if (!label) setLabel(result.path.split(/[\\/]/).pop() ?? result.path)
    }
  }

  async function handleTestSftp() {
    setFormError(null)
    setTestedFingerprint(null)
    setTesting(true)
    try {
      const result = await onTestSftp({ host, port: Number(port), username, remotePath }, password)
      if (!result.ok || !result.fingerprint) {
        setFormError(result.error ?? 'Échec de la connexion.')
        return
      }
      setTestedFingerprint(result.fingerprint)
    } finally {
      setTesting(false)
    }
  }

  async function handleCreate() {
    setFormError(null)
    if (!label.trim()) {
      setFormError('Donne un nom à cette source.')
      return
    }
    setCreating(true)
    try {
      const config: SourceConfig =
        type === 'folder' ? { path: folderPath ?? '' } : { host, port: Number(port), username, remotePath }
      const password_ = type === 'sftp' ? password : null
      if (type === 'folder' && !folderPath) {
        setFormError('Choisis un dossier.')
        return
      }
      if (type === 'sftp' && !testedFingerprint) {
        setFormError("Teste la connexion d'abord — l'empreinte du serveur doit être validée avant de créer la source.")
        return
      }
      const result = await onCreate(type, label.trim(), config, password_, type === 'sftp' ? testedFingerprint : null)
      if (!result.ok) {
        setFormError(result.error ?? 'Échec de la création.')
        return
      }
      resetForm()
    } finally {
      setCreating(false)
    }
  }

  return (
    <>
      <div className="card">
        <p className="small-text">
          Importe des fichiers audio que tu possèdes déjà ailleurs — dossier local, lecteur réseau (NAS) déjà monté
          par Windows, ou serveur SFTP. Les fichiers sont copiés dans ta bibliothèque, jamais référencés à distance.
        </p>

        {sources.length > 0 && (
          <ul className="small-text" style={{ listStyle: 'none', padding: 0 }}>
            {sources.map((s) => (
              <li key={s.id} className="settings-row" style={{ justifyContent: 'space-between', margin: '0.3em 0' }}>
                <span>
                  {s.label} ({s.type === 'folder' ? 'dossier' : 'SFTP'})
                  {s.lastScanAt && ` — dernier scan : ${new Date(s.lastScanAt).toLocaleString('fr-FR')}`}
                </span>
                <span className="settings-row">
                  <button onClick={() => onScan(s.id)} disabled={scanningSourceId !== null}>
                    {scanningSourceId === s.id ? 'Scan en cours...' : 'Scanner'}
                  </button>
                  <button onClick={() => onDelete(s.id)} title="Supprimer" disabled={scanningSourceId !== null}>
                    <Trash2 size={14} />
                  </button>
                </span>
              </li>
            ))}
          </ul>
        )}

        {scanningSourceId !== null && scanProgress && (
          <p className="small-text">
            {scanProgress.processed} / {scanProgress.total} — {scanProgress.current}
          </p>
        )}
        {scanResult && (
          <p className="small-text">
            {scanResult.imported} importé(s), {scanResult.failed} échec(s)
            {scanResult.likelyDuplicates > 0 &&
              ` — ${scanResult.likelyDuplicates} doublon(s) probable(s) parmi eux, vérifie l'onglet Doublons`}
            .
          </p>
        )}
        {scanError && <p className="error-text">Erreur : {scanError}</p>}
      </div>

      <div className="card" style={{ marginTop: '0.6em' }}>
        <p className="field-label">Ajouter une source</p>
        <div className="settings-row">
          <div className="segmented" role="group" aria-label="Type de source">
            <button
              aria-pressed={type === 'folder'}
              onClick={() => {
                setType('folder')
                setFormError(null)
                setTestedFingerprint(null)
              }}
            >
              Dossier / réseau
            </button>
            <button
              aria-pressed={type === 'sftp'}
              onClick={() => {
                setType('sftp')
                setFormError(null)
                setTestedFingerprint(null)
              }}
            >
              SFTP
            </button>
          </div>
        </div>

        <input
          type="text"
          placeholder="Nom de la source"
          aria-label="Nom de la source"
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          style={{ marginTop: '0.5em' }}
        />

        {type === 'folder' ? (
          <div className="settings-row" style={{ marginTop: '0.5em' }}>
            <button onClick={handleChooseFolder}>Choisir un dossier</button>
            {folderPath && <span className="small-text">{folderPath}</span>}
          </div>
        ) : (
          <>
            <div className="settings-row" style={{ marginTop: '0.5em' }}>
              <input
                type="text"
                placeholder="Hôte"
                aria-label="Hôte"
                value={host}
                onChange={(e) => {
                  setHost(e.target.value)
                  setTestedFingerprint(null)
                }}
              />
              <input
                type="text"
                placeholder="Port"
                aria-label="Port"
                value={port}
                onChange={(e) => {
                  setPort(e.target.value)
                  setTestedFingerprint(null)
                }}
                style={{ width: '5em' }}
              />
            </div>
            <div className="settings-row" style={{ marginTop: '0.5em' }}>
              <input
                type="text"
                placeholder="Utilisateur"
                aria-label="Utilisateur"
                value={username}
                onChange={(e) => {
                  setUsername(e.target.value)
                  setTestedFingerprint(null)
                }}
              />
              <input
                type="password"
                placeholder="Mot de passe"
                aria-label="Mot de passe"
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value)
                  setTestedFingerprint(null)
                }}
              />
            </div>
            <input
              type="text"
              placeholder="Dossier distant (ex. /music)"
              aria-label="Dossier distant"
              value={remotePath}
              onChange={(e) => {
                setRemotePath(e.target.value)
                setTestedFingerprint(null)
              }}
              style={{ marginTop: '0.5em' }}
            />
            <div className="settings-row" style={{ marginTop: '0.5em' }}>
              <button onClick={handleTestSftp} disabled={testing || !host || !username}>
                {testing ? 'Test en cours...' : 'Tester la connexion'}
              </button>
              {testedFingerprint && (
                <span className="small-text">
                  Empreinte du serveur : {testedFingerprint} — vérifie qu'elle correspond bien à ton serveur avant de
                  continuer.
                </span>
              )}
            </div>
          </>
        )}

        {formError && <p className="error-text">Erreur : {formError}</p>}

        <div className="settings-row" style={{ marginTop: '0.5em' }}>
          <button className="btn-primary" onClick={handleCreate} disabled={creating}>
            {creating ? 'Ajout...' : 'Ajouter la source'}
          </button>
        </div>
      </div>
    </>
  )
}
