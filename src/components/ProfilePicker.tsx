import { useEffect, useState } from 'react'
import { ArrowLeft, ImagePlus, KeyRound, Lock, MoreVertical, Trash2, User, UserPlus, X } from 'lucide-react'

interface ProfileSummary {
  id: string
  name: string
  hasPin: boolean
  createdAt: string
  isLegacy: boolean
  pictureVersion: number | null
}

interface ProfilePickerProps {
  onActivated: (profile: { id: string; name: string }) => void
}

// Deux échecs distincts, tous deux survenant APRÈS un code correct, à
// l'ouverture de la base — jamais confondus avec "Code incorrect" :
//   - 'encryption-key-unavailable' : accès au trousseau Windows impossible
//     (cf. electron/db/encryptionKey.ts::EncryptionKeyUnavailableError) —
//     souvent transitoire, "Réessayer" a du sens.
//   - 'database-key-or-corruption' : clé lue avec succès mais qui n'ouvre pas
//     cette base, OU fichier .db endommagé (indistinguables, cf.
//     electron/db/connection.ts::DatabaseKeyOrCorruptionError) — "Réessayer"
//     ne résout que le cas transitoire, le message reste honnête là-dessus.
//   - 'migration-failed' : la base s'est ouverte et déchiffrée normalement,
//     c'est la mise à niveau du schéma (ALTER TABLE d'une migration, cf.
//     electron/db/migrations.ts) qui a échoué — bibliothèque intacte sur son
//     ancienne version, "Réessayer" a du sens (rejoue la migration depuis le
//     début, transaction annulée proprement en cas de nouvel échec).
type ActivationErrorReason = 'encryption-key-unavailable' | 'database-key-or-corruption' | 'migration-failed'

// 'pin' sert deux intentions : déverrouiller pour ACTIVER le profil, ou
// déverrouiller pour le GÉRER (renommer, changer le code, supprimer).
// Indispensable de bien distinguer les deux — sans "intent", n'importe qui
// pourrait ouvrir le menu "..." d'un profil protégé et changer/retirer son
// code ou le supprimer sans jamais prouver qu'il connaît le code actuel,
// ce qui annulerait complètement la protection.
type Screen =
  | { name: 'grid' }
  | { name: 'pin'; profile: ProfileSummary; intent: 'activate' | 'manage' }
  | { name: 'create' }
  // verifiedPin : le code tapé à l'écran précédent (null si le profil n'en a
  // pas) — transmis tel quel aux actions sensibles (changer le code,
  // supprimer) pour que le MAIN PROCESS le revérifie lui-même avant
  // d'agir, cf. profileStore.ts::setProfilePin/deleteProfile. Ce n'est pas
  // juste une formalité UI : window.despote.* est appelable directement
  // (console DevTools...), donc c'est cette revérification côté main qui
  // protège réellement, pas le simple fait d'être arrivé sur cet écran.
  | { name: 'manage'; profile: ProfileSummary; verifiedPin: string | null }
  // Le code (si présent) était CORRECT — l'échec survient après, à
  // l'ouverture de la base (cf. ActivationErrorReason ci-dessus). Distinct
  // de 'pin' : jamais "Code incorrect" affiché à tort. `pin` est reconduit
  // tel quel pour que "Réessayer" n'oblige pas à le retaper ; `reason`
  // choisit le message affiché.
  | { name: 'activation-error'; profile: ProfileSummary; pin: string | null; reason: ActivationErrorReason }

// Sélecteur affiché avant tout le reste de l'app (cf. AppRoot.tsx) : usage
// partagé d'une même session Windows entre plusieurs personnes, chacune avec
// sa propre bibliothèque, son propre compte externe, son propre chiffrement
// (cf. CLAUDE.md et profiles/profileStore.ts côté main process). Jamais
// d'auto-connexion silencieuse au dernier profil utilisé — juste mis en
// avant (badge) pour aller plus vite, une sélection explicite reste requise
// à chaque lancement.
export default function ProfilePicker({ onActivated }: ProfilePickerProps) {
  const [profiles, setProfiles] = useState<ProfileSummary[]>([])
  const [lastActiveId, setLastActiveId] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [screen, setScreen] = useState<Screen>({ name: 'grid' })

  function refresh(): Promise<ProfileSummary[]> {
    return window.despote.listProfiles().then((list) => {
      setProfiles(list)
      return list
    })
  }

  useEffect(() => {
    Promise.all([refresh(), window.despote.getLastActiveProfile()]).then(([, lastId]) => {
      setLastActiveId(lastId)
      setLoading(false)
    })
  }, [])

  // pin: null pour un profil sans code (activation directe) — pour un
  // profil protégé, l'appel repasse quand même par ici avec le code tapé
  // pour qu'il soit revérifié CÔTÉ MAIN PROCESS (cf. le commentaire de
  // 'profiles:activate' dans main.ts) : ne jamais activer sur la seule foi
  // qu'un écran de code a été traversé côté renderer.
  async function activate(
    profileId: string,
    pin: string | null,
  ): Promise<{ ok: boolean; lockedForSeconds?: number; reason?: ActivationErrorReason }> {
    const result = await window.despote.activateProfile(profileId, pin)
    if (result.ok) {
      onActivated({ id: result.id, name: result.name })
      return { ok: true }
    }
    return { ok: false, lockedForSeconds: result.lockedForSeconds, reason: result.reason }
  }

  // async (contrairement à avant) : un profil sans code passait jusque-là
  // par activate() sans jamais attendre ni vérifier le résultat — un échec
  // du trousseau Windows (cf. Screen['activation-error']) ne faisait
  // strictement rien de visible, le clic sur la tuile semblait ignoré.
  async function handleSelect(profile: ProfileSummary) {
    if (profile.hasPin) {
      setScreen({ name: 'pin', profile, intent: 'activate' })
      return
    }
    const result = await activate(profile.id, null)
    if (!result.ok && result.reason) {
      setScreen({ name: 'activation-error', profile, pin: null, reason: result.reason })
    }
  }

  // Même exigence de code que pour activer le profil : gérer (renommer,
  // changer/retirer le code, supprimer) un profil protégé sans jamais avoir
  // prouvé qu'on connaît son code actuel serait une porte dérobée évidente.
  function handleManage(profile: ProfileSummary) {
    if (profile.hasPin) {
      setScreen({ name: 'pin', profile, intent: 'manage' })
    } else {
      setScreen({ name: 'manage', profile, verifiedPin: null })
    }
  }

  if (loading) return <div className="profile-picker-overlay" />

  return (
    <div className="profile-picker-overlay">
      <div className="profile-picker-card card" role="dialog" aria-modal="true" aria-label="Sélection de profil">
        {screen.name === 'grid' && (
          <GridScreen
            profiles={profiles}
            lastActiveId={lastActiveId}
            onSelect={handleSelect}
            onCreate={() => setScreen({ name: 'create' })}
            onManage={handleManage}
          />
        )}
        {screen.name === 'pin' && (
          <PinScreen
            profile={screen.profile}
            onBack={() => setScreen({ name: 'grid' })}
            // Deux vérifications différentes selon l'intention : 'activate'
            // passe par activate() (qui fait à la fois vérifier ET ouvrir le
            // profil, cf. profiles:activate), 'manage' par un simple
            // unlockProfile (vérifie sans rien activer, juste pour débloquer
            // l'écran de gestion).
            onSubmit={
              screen.intent === 'activate'
                ? (pin) => activate(screen.profile.id, pin)
                : (pin) => window.despote.unlockProfile(screen.profile.id, pin)
            }
            onSuccess={(pin) => {
              if (screen.intent === 'manage') setScreen({ name: 'manage', profile: screen.profile, verifiedPin: pin })
              // 'activate' n'a rien de plus à faire ici : onActivated() a
              // déjà été déclenché à l'intérieur de activate() ci-dessus.
            }}
            onActivationError={(pin, reason) =>
              setScreen({ name: 'activation-error', profile: screen.profile, pin, reason })
            }
          />
        )}
        {screen.name === 'create' && (
          <CreateScreen
            onBack={() => setScreen({ name: 'grid' })}
            onCreated={async (profile, pin) => {
              const result = await activate(profile.id, pin)
              if (!result.ok && result.reason) {
                setScreen({ name: 'activation-error', profile, pin, reason: result.reason })
              }
            }}
          />
        )}
        {screen.name === 'activation-error' && (
          <ActivationErrorScreen
            profile={screen.profile}
            reason={screen.reason}
            onBack={() => setScreen({ name: 'grid' })}
            onRetry={() => activate(screen.profile.id, screen.pin)}
          />
        )}
        {screen.name === 'manage' && (
          <ManageScreen
            profile={screen.profile}
            verifiedPin={screen.verifiedPin}
            onBack={() => setScreen({ name: 'grid' })}
            onChanged={async () => {
              const list = await refresh()
              const updated = list.find((p) => p.id === screen.profile.id)
              if (updated) setScreen({ name: 'manage', profile: updated, verifiedPin: screen.verifiedPin })
            }}
            // Distinct de onChanged : le code qu'on vient de prouver connaître
            // change ICI (nouveau code, ou plus de code du tout) — sans ce
            // callback dédié, une suppression tentée juste après un
            // changement de code enverrait l'ANCIEN code au main process, qui
            // le rejetterait à raison (cf. le commentaire de verifiedPin).
            onPinChanged={async (newPin) => {
              const list = await refresh()
              const updated = list.find((p) => p.id === screen.profile.id)
              if (updated) setScreen({ name: 'manage', profile: updated, verifiedPin: newPin })
            }}
            onDeleted={async () => {
              await refresh()
              setScreen({ name: 'grid' })
            }}
          />
        )}
      </div>
    </div>
  )
}

// pictureVersion vient du mtime du fichier (cf. son commentaire dans
// profileStore.ts) : sert de cache-buster dans l'URL despote-media pour que
// le renderer recharge bien l'image après un changement de photo, plutôt que
// de continuer à servir l'ancienne depuis son cache.
function ProfileAvatar({ id, name, pictureVersion }: { id: string; name: string; pictureVersion: number | null }) {
  if (pictureVersion !== null) {
    return (
      <img
        src={`despote-media://profile-picture/${id}?v=${pictureVersion}`}
        alt=""
        aria-hidden
        className="profile-avatar profile-avatar-picture"
      />
    )
  }
  const initial = name.trim().charAt(0).toUpperCase() || '?'
  return (
    <div className="profile-avatar" aria-hidden>
      {initial}
    </div>
  )
}

function GridScreen({
  profiles,
  lastActiveId,
  onSelect,
  onCreate,
  onManage,
}: {
  profiles: ProfileSummary[]
  lastActiveId: string | null
  onSelect: (profile: ProfileSummary) => void
  onCreate: () => void
  onManage: (profile: ProfileSummary) => void
}) {
  return (
    <>
      <img src="/icons/icon.png" alt="" className="profile-picker-logo" width={48} height={48} />
      <h2>Qui utilise Déspote Hi-Fi ?</h2>
      <p className="small-text">Chaque profil a sa propre bibliothèque, son propre compte externe.</p>

      <div className="profile-grid">
        {profiles.length === 0 && (
          <div className="empty-state">
            <User size={40} opacity={0.25} />
            <p className="small-text">Aucun profil — crée-en un pour commencer.</p>
          </div>
        )}
        {profiles.map((p) => (
          <div key={p.id} className="profile-tile-wrap">
            <button className="profile-tile" onClick={() => onSelect(p)}>
              <ProfileAvatar id={p.id} name={p.name} pictureVersion={p.pictureVersion} />
              <span className="profile-tile-name">{p.name}</span>
              <div className="profile-tile-status">
                {p.hasPin && (
                  <span className="small-text profile-tile-pin">
                    <Lock size={12} /> Verrouillé
                  </span>
                )}
                {p.id === lastActiveId && <span className="small-text profile-tile-last">Dernier utilisé</span>}
              </div>
            </button>
            <button className="profile-tile-menu-btn" onClick={() => onManage(p)} title="Gérer ce profil">
              <MoreVertical size={14} />
            </button>
          </div>
        ))}

        <button className="profile-tile profile-tile-create" onClick={onCreate}>
          <div className="profile-avatar profile-avatar-add" aria-hidden>
            <UserPlus size={20} />
          </div>
          <span className="profile-tile-name">Nouveau profil</span>
          <div className="profile-tile-status" />
        </button>
      </div>
    </>
  )
}

function PinScreen({
  profile,
  onBack,
  onSubmit,
  onSuccess,
  onActivationError,
}: {
  profile: ProfileSummary
  onBack: () => void
  // La vérification elle-même diffère selon ce qu'on compte faire du code
  // (activer le profil vs. juste débloquer l'écran de gestion) — cf. les
  // deux points d'appel dans ProfilePicker. PinScreen ne fait que collecter
  // le code et afficher le résultat, il ne décide jamais lui-même de ce que
  // "code correct" déclenche.
  onSubmit: (pin: string) => Promise<{ ok: boolean; lockedForSeconds?: number; reason?: ActivationErrorReason }>
  // Reçoit le code qui vient d'être vérifié (pas juste "ok") : nécessaire
  // pour le transmettre plus loin comme preuve côté main process (cf. le
  // commentaire de Screen['manage'].verifiedPin).
  onSuccess: (pin: string) => void
  // Le code ÉTAIT correct (la vérification a réussi côté main) — l'échec
  // vient d'ailleurs (ouverture de la base, cf. ActivationErrorReason).
  // Jamais atteint pour intent==='manage' (unlockProfile ne touche jamais à
  // la base), seulement pour 'activate'.
  onActivationError: (pin: string, reason: ActivationErrorReason) => void
}) {
  const [pin, setPin] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [lockedForSeconds, setLockedForSeconds] = useState<number | null>(null)
  const [checking, setChecking] = useState(false)

  async function submit() {
    setChecking(true)
    setError(null)
    try {
      const result = await onSubmit(pin)
      if (result.ok) {
        onSuccess(pin)
        return
      }
      if (result.reason) {
        onActivationError(pin, result.reason)
        return
      }
      if (result.lockedForSeconds) {
        setLockedForSeconds(result.lockedForSeconds)
        setError(`Trop d'essais — réessaie dans ${result.lockedForSeconds} secondes.`)
      } else {
        setError('Code incorrect.')
      }
      setPin('')
    } finally {
      setChecking(false)
    }
  }

  return (
    <>
      <button className="profile-picker-back" onClick={onBack}>
        <ArrowLeft size={14} /> Retour
      </button>
      <div className="profile-picker-centered">
        <ProfileAvatar id={profile.id} name={profile.name} pictureVersion={profile.pictureVersion} />
        <h2>{profile.name}</h2>
        <p className="small-text">Ce profil est protégé par un code.</p>
        <label htmlFor="profile-pin-code" className="field-label">
          Code
        </label>
        <input
          id="profile-pin-code"
          type="password"
          inputMode="numeric"
          placeholder="Code"
          value={pin}
          autoFocus
          disabled={checking || lockedForSeconds !== null}
          onChange={(e) => setPin(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && pin.length >= 4 && submit()}
          className="profile-pin-input"
        />
        <button
          className="btn-primary"
          onClick={submit}
          disabled={pin.length < 4 || checking || lockedForSeconds !== null}
        >
          Déverrouiller
        </button>
        {error && <p className="error-text">{error}</p>}
      </div>
    </>
  )
}

// Écran dédié (distinct de "Code incorrect") pour un échec survenant à
// l'ouverture de la base après un code correct — cf. Screen['activation-error']
// et ActivationErrorReason. "Réessayer" rappelle activate() avec le même
// profil/code, sans repasser par tout le flow (retaper le code notamment).
// Le message dépend de `reason` : le cas trousseau est souvent transitoire,
// le cas clé/corruption ne l'est pas forcément — le texte reste honnête sur
// l'ambiguïté (la clé ne correspond pas OU le fichier est endommagé, les deux
// étant indistinguables côté lib, cf. connection.ts::DatabaseKeyOrCorruptionError).
function ActivationErrorScreen({
  profile,
  reason,
  onBack,
  onRetry,
}: {
  profile: ProfileSummary
  reason: ActivationErrorReason
  onBack: () => void
  onRetry: () => Promise<{ ok: boolean }>
}) {
  const [retrying, setRetrying] = useState(false)
  const [stillFailing, setStillFailing] = useState(false)

  async function handleRetry() {
    setRetrying(true)
    setStillFailing(false)
    try {
      const result = await onRetry()
      if (!result.ok) setStillFailing(true)
      // Si ok : onActivated() a déjà été déclenché à l'intérieur de
      // activate() — rien de plus à faire ici, AppRoot démonte ce composant.
    } finally {
      setRetrying(false)
    }
  }

  return (
    <>
      <button className="profile-picker-back" onClick={onBack}>
        <ArrowLeft size={14} /> Retour
      </button>
      <div className="profile-picker-centered">
        <ProfileAvatar id={profile.id} name={profile.name} pictureVersion={profile.pictureVersion} />
        <h2>{profile.name}</h2>
        {reason === 'encryption-key-unavailable' && (
          <>
            <p className="error-text">
              Impossible d'accéder au trousseau Windows (Gestionnaire d'identifiants) pour ouvrir ce profil.
            </p>
            <p className="small-text">
              Ça peut être temporaire (service tout juste redémarré, session qui vient de s'ouvrir) — réessaie. Si ça
              persiste, vérifie que le service « Gestionnaire d'identifiants Windows » est actif (services.msc).
            </p>
          </>
        )}
        {reason === 'database-key-or-corruption' && (
          <>
            <p className="error-text">Impossible d'ouvrir la base de ce profil.</p>
            <p className="small-text">
              La clé stockée dans le Gestionnaire d'identifiants Windows pour ce profil ne correspond pas à cette base
              — ou le fichier est endommagé. Réessayer ne résoudra le problème que si c'est un souci temporaire de
              trousseau ; si l'erreur persiste, la base ou la clé de ce profil sont probablement irrécupérables sans
              sauvegarde.
            </p>
          </>
        )}
        {reason === 'migration-failed' && (
          <>
            <p className="error-text">La mise à niveau de la base de ce profil a échoué.</p>
            <p className="small-text">
              Ta bibliothèque n'a rien perdu (la mise à jour est annulée entièrement si elle échoue, jamais à moitié
              appliquée) — mais elle reste sur son ancienne version tant que ça ne réussit pas. Souvent transitoire
              (disque plein, fichier momentanément verrouillé) — réessaie.
            </p>
          </>
        )}
        <button className="btn-primary" onClick={handleRetry} disabled={retrying}>
          {retrying ? 'Nouvelle tentative...' : 'Réessayer'}
        </button>
        {stillFailing && <p className="error-text">Toujours indisponible.</p>}
      </div>
    </>
  )
}

function CreateScreen({
  onBack,
  onCreated,
}: {
  onBack: () => void
  // Transmet aussi le code tout juste défini (null si aucun) : la première
  // activation qui suit doit prouver ce code au main process comme
  // n'importe quelle autre (cf. profiles:activate) — le profil vient d'être
  // créé, mais "vient d'être créé" n'est pas une preuve de code.
  onCreated: (profile: ProfileSummary, pin: string | null) => void
}) {
  const [name, setName] = useState('')
  const [wantsPin, setWantsPin] = useState(false)
  const [pin, setPin] = useState('')
  const [pinConfirm, setPinConfirm] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)

  async function submit() {
    setError(null)
    if (!name.trim()) {
      setError('Le nom ne peut pas être vide.')
      return
    }
    if (wantsPin) {
      if (pin.length < 4) {
        setError('Le code doit faire au moins 4 caractères.')
        return
      }
      if (pin !== pinConfirm) {
        setError('Les deux codes ne correspondent pas.')
        return
      }
    }

    setCreating(true)
    try {
      const finalPin = wantsPin ? pin : null
      const profile = await window.despote.createProfile(name, finalPin)
      onCreated(profile, finalPin)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setCreating(false)
    }
  }

  return (
    <>
      <button className="profile-picker-back" onClick={onBack}>
        <ArrowLeft size={14} /> Retour
      </button>
      <h2>Nouveau profil</h2>
      <label htmlFor="create-profile-name" className="field-label">
        Nom affiché
      </label>
      <input
        id="create-profile-name"
        type="text"
        value={name}
        onChange={(e) => setName(e.target.value)}
        autoFocus
        className="profile-input-full"
      />

      <p className="small-text profile-field-mt">
        <label className="profile-checkbox-label">
          <input type="checkbox" checked={wantsPin} onChange={(e) => setWantsPin(e.target.checked)} />
          Protéger ce profil par un code (recommandé si d'autres personnes utilisent cet ordinateur)
        </label>
      </p>

      {wantsPin && (
        <>
          <label htmlFor="create-profile-pin" className="field-label profile-field-label-mt">
            Code
          </label>
          <input
            id="create-profile-pin"
            type="password"
            inputMode="numeric"
            placeholder="Code (4 caractères minimum)"
            value={pin}
            onChange={(e) => setPin(e.target.value)}
            className="profile-input-full"
          />
          <label htmlFor="create-profile-pin-confirm" className="field-label profile-field-label-mt">
            Confirmer le code
          </label>
          <input
            id="create-profile-pin-confirm"
            type="password"
            inputMode="numeric"
            placeholder="Confirmer le code"
            value={pinConfirm}
            onChange={(e) => setPinConfirm(e.target.value)}
            className="profile-input-full"
          />
        </>
      )}

      {error && <p className="error-text">{error}</p>}

      <button className="btn-primary profile-submit-btn-mt" onClick={submit} disabled={creating}>
        {creating ? 'Création...' : 'Créer et continuer'}
      </button>
    </>
  )
}

function ManageScreen({
  profile,
  verifiedPin,
  onBack,
  onChanged,
  onPinChanged,
  onDeleted,
}: {
  profile: ProfileSummary
  // Le code déjà prouvé pour atteindre cet écran (null si le profil n'en a
  // pas) — transmis au main process comme preuve pour les actions
  // sensibles, cf. le commentaire de Screen['manage'].verifiedPin.
  verifiedPin: string | null
  onBack: () => void
  onChanged: () => void
  onPinChanged: (newPin: string | null) => void
  onDeleted: () => void
}) {
  const [name, setName] = useState(profile.name)
  const [pin, setPin] = useState('')
  const [pinConfirm, setPinConfirm] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [deleteArmed, setDeleteArmed] = useState(false)

  // updated: false == l'utilisateur a annulé le sélecteur de fichier système,
  // pas une erreur — rien à afficher dans ce cas (même convention que
  // handleChangePlaylistCover dans App.tsx).
  async function pickPicture() {
    setBusy(true)
    setError(null)
    try {
      const result = await window.despote.setProfilePicture(profile.id, verifiedPin)
      if (result.updated) onChanged()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  async function removePicture() {
    setBusy(true)
    setError(null)
    try {
      await window.despote.removeProfilePicture(profile.id, verifiedPin)
      onChanged()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  async function saveName() {
    if (!name.trim() || name.trim() === profile.name) return
    setBusy(true)
    setError(null)
    try {
      await window.despote.renameProfile(profile.id, verifiedPin, name)
      onChanged()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  async function savePin() {
    setError(null)
    if (pin.length > 0) {
      if (pin.length < 4) {
        setError('Le code doit faire au moins 4 caractères.')
        return
      }
      if (pin !== pinConfirm) {
        setError('Les deux codes ne correspondent pas.')
        return
      }
    }
    setBusy(true)
    try {
      const newPin = pin.length > 0 ? pin : null
      await window.despote.setProfilePin(profile.id, verifiedPin, newPin)
      setPin('')
      setPinConfirm('')
      onPinChanged(newPin)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  async function confirmDelete() {
    setBusy(true)
    setError(null)
    try {
      await window.despote.deleteProfile(profile.id, verifiedPin)
      onDeleted()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      setBusy(false)
    }
  }

  return (
    <>
      <button className="profile-picker-back" onClick={onBack}>
        <ArrowLeft size={14} /> Retour
      </button>
      <h2 className="profile-manage-title">
        <User size={18} /> {profile.name}
      </h2>

      <div className="profile-manage-avatar-row">
        <ProfileAvatar id={profile.id} name={profile.name} pictureVersion={profile.pictureVersion} />
        <div className="profile-manage-avatar-actions">
          <button onClick={pickPicture} disabled={busy}>
            <ImagePlus size={14} /> {profile.pictureVersion !== null ? 'Changer la photo' : 'Ajouter une photo'}
          </button>
          {profile.pictureVersion !== null && (
            <button onClick={removePicture} disabled={busy}>
              <X size={14} /> Retirer la photo
            </button>
          )}
        </div>
      </div>

      <label htmlFor="manage-profile-name" className="field-label">
        Renommer
      </label>
      <div className="profile-manage-rename-row">
        <input id="manage-profile-name" type="text" value={name} onChange={(e) => setName(e.target.value)} className="profile-input-flex" />
        <button onClick={saveName} disabled={busy || !name.trim() || name.trim() === profile.name}>
          Enregistrer
        </button>
      </div>

      <p className="small-text profile-pin-section-label">
        <KeyRound size={14} /> {profile.hasPin ? 'Changer le code' : 'Ajouter un code'}
      </p>
      <label htmlFor="manage-profile-pin" className="field-label">
        {profile.hasPin ? 'Nouveau code' : 'Code'}
      </label>
      <input
        id="manage-profile-pin"
        type="password"
        inputMode="numeric"
        placeholder={profile.hasPin ? 'Nouveau code (laisser vide pour retirer)' : 'Nouveau code'}
        value={pin}
        onChange={(e) => setPin(e.target.value)}
        className="profile-input-full"
      />
      <label htmlFor="manage-profile-pin-confirm" className="field-label profile-field-label-mt">
        Confirmer
      </label>
      <input
        id="manage-profile-pin-confirm"
        type="password"
        inputMode="numeric"
        placeholder="Confirmer"
        value={pinConfirm}
        onChange={(e) => setPinConfirm(e.target.value)}
        disabled={pin.length === 0}
        className="profile-input-full"
      />
      <button onClick={savePin} disabled={busy} className="profile-field-btn-mt">
        {pin.length === 0 && profile.hasPin ? 'Retirer le code' : 'Enregistrer le code'}
      </button>

      {error && <p className="error-text">{error}</p>}

      {!profile.isLegacy && (
        <div className="profile-manage-danger">
          <p className="small-text">
            Supprimer ce profil retire sa bibliothèque, sa connexion externe et son code — définitivement. Les
            titres déjà téléchargés restent sur le disque.
          </p>
          {deleteArmed ? (
            <div className="profile-delete-row">
              <button onClick={confirmDelete} disabled={busy} className="profile-delete-confirm">
                <Trash2 size={14} /> Confirmer la suppression
              </button>
              <button onClick={() => setDeleteArmed(false)} disabled={busy}>
                Annuler
              </button>
            </div>
          ) : (
            <button onClick={() => setDeleteArmed(true)}>
              <Trash2 size={14} /> Supprimer ce profil
            </button>
          )}
        </div>
      )}
    </>
  )
}
