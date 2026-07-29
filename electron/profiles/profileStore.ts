import fs from 'node:fs/promises'
import path from 'node:path'
import { randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto'
import { app } from 'electron'
import { Entry } from '@napi-rs/keyring'
import { COVER_EXT_CONTENT_TYPE } from '../lib/imageContentType'
import { isWithinRoot } from '../lib/pathGuard'

// Id spécial du profil "hérité" : celui qui existait avant l'introduction du
// multi-profil (une seule despote.db, un seul dossier musique, une seule
// entrée Credential Manager, tous à des emplacements FIXES historiques,
// cf. db/connection.ts et download/downloadManager.ts::getMusicRoot).
// Créé automatiquement au premier lancement après cette mise à jour
// (cf. ensureLegacyProfileMigrated) plutôt que déplacé/rechiffré : bouger ou
// rechiffrer une base pouvant déjà contenir des milliers de titres serait
// risqué pour un gain nul. Ce profil pointe pour toujours vers les anciens
// emplacements fixes ; seuls les NOUVEAUX profils utilisent le schéma isolé
// par id (profiles/<id>/...).
export const LEGACY_PROFILE_ID = 'legacy'
const LEGACY_PROFILE_NAME = 'Profil principal'

interface ProfileRecord {
  id: string
  name: string
  // Hash scrypt (hex) + sel (hex) — jamais le PIN en clair. `null` == pas de
  // PIN, le profil s'ouvre sans confirmation (choix explicite du
  // propriétaire du profil, pas un défaut imposé).
  pinHash: string | null
  pinSalt: string | null
  createdAt: string
  // Chemin absolu vers la photo de profil importée par l'utilisateur (copiée
  // dans profilePicturesDir, jamais une référence vers son emplacement
  // d'origine — même raisonnement que playlists.cover_path, cf.
  // library/playlists.ts). `null` == avatar par défaut (initiale du nom,
  // cf. ProfileAvatar dans ProfilePicker.tsx).
  picturePath: string | null
}

export interface ProfileSummary {
  id: string
  name: string
  hasPin: boolean
  createdAt: string
  // Le profil migré depuis une installation mono-profil (cf. LEGACY_PROFILE_ID
  // ci-dessus) ne peut pas être supprimé via deleteProfile — exposé pour que
  // l'UI masque l'option plutôt que de laisser l'utilisateur cliquer sur un
  // bouton qui échouera systématiquement.
  isLegacy: boolean
  // mtime du fichier de photo (cf. getPlaylistCoverVersion dans
  // library/playlists.ts pour le même raisonnement) : sert à forcer le
  // rafraîchissement de l'<img> despote-media://profile-picture/<id> côté
  // renderer après un changement, sans quoi l'URL resterait identique
  // avant/après et le navigateur servirait l'ancienne image en cache. `null`
  // si pas de photo personnalisée.
  pictureVersion: number | null
}

interface ProfilesManifest {
  // Juste un indice UX (présélectionner/mettre en avant dans le picker) —
  // ne débloque jamais un profil tout seul, le picker redemande toujours une
  // sélection explicite (+ le PIN s'il y en a un) à chaque lancement : voir
  // CLAUDE.md, l'app tourne dans une session Windows partagée entre
  // plusieurs personnes, jamais d'auto-connexion silencieuse.
  lastActiveProfileId: string | null
  profiles: ProfileRecord[]
}

function manifestPath(): string {
  return path.join(app.getPath('userData'), 'profiles.json')
}

// Contient un id + un nom + un hash de PIN à sens unique — jamais de donnée
// personnelle (pas de titres, pas de token). Stockage en clair volontaire,
// même raisonnement que external_client_id (cf. CLAUDE.md) : il faut pouvoir
// lire "quels profils existent" AVANT d'avoir ouvert la moindre base
// chiffrée (c'est justement ce qui détermine laquelle ouvrir), et un hash à
// sens unique n'est de toute façon pas un secret réversible.
async function readManifest(): Promise<ProfilesManifest> {
  try {
    const raw = await fs.readFile(manifestPath(), 'utf-8')
    return JSON.parse(raw) as ProfilesManifest
  } catch {
    return { lastActiveProfileId: null, profiles: [] }
  }
}

async function writeManifest(manifest: ProfilesManifest): Promise<void> {
  await fs.writeFile(manifestPath(), JSON.stringify(manifest, null, 2), 'utf-8')
}

// async : a besoin de stat() le fichier de photo pour calculer pictureVersion
// (mtime) — cf. son commentaire dans ProfileSummary ci-dessus.
async function toSummary(p: ProfileRecord): Promise<ProfileSummary> {
  return {
    id: p.id,
    name: p.name,
    hasPin: p.pinHash !== null,
    createdAt: p.createdAt,
    isLegacy: p.id === LEGACY_PROFILE_ID,
    pictureVersion: await getPictureVersion(p.picturePath),
  }
}

async function getPictureVersion(picturePath: string | null): Promise<number | null> {
  if (!picturePath) return null
  try {
    const stat = await fs.stat(picturePath)
    return Math.round(stat.mtimeMs)
  } catch {
    return null
  }
}

// Premier lancement après l'introduction du multi-profil : si l'ancienne
// despote.db existe déjà (emplacement fixe historique) et qu'aucun manifeste
// de profils n'existe encore, on enregistre le profil "legacy" qui pointe
// dessus SANS RIEN DÉPLACER NI RECHIFFRER. Idempotent (ne fait rien si le
// manifeste existe déjà ou si aucune despote.db historique n'est présente —
// installation neuve).
export async function ensureLegacyProfileMigrated(): Promise<void> {
  const manifest = await readManifest()
  if (manifest.profiles.length > 0) return

  const legacyDbPath = path.join(app.getPath('userData'), 'despote.db')
  const legacyDbExists = await fs.access(legacyDbPath).then(
    () => true,
    () => false,
  )
  if (!legacyDbExists) return

  manifest.profiles.push({
    id: LEGACY_PROFILE_ID,
    name: LEGACY_PROFILE_NAME,
    pinHash: null,
    pinSalt: null,
    createdAt: new Date().toISOString(),
    picturePath: null,
  })
  manifest.lastActiveProfileId = LEGACY_PROFILE_ID
  await writeManifest(manifest)
}

export async function listProfiles(): Promise<ProfileSummary[]> {
  const manifest = await readManifest()
  return Promise.all(manifest.profiles.map(toSummary))
}

// Utilisée par profiles:activate (main.ts) pour retrouver le nom canonique
// à partir du seul id — jamais faire confiance à un nom fourni par le
// renderer pour ça : c'est ce nom qui sert ensuite à construire le
// sous-dossier musique du profil (cf. downloadManager.ts::getMusicRoot).
export async function getProfile(profileId: string): Promise<ProfileSummary | null> {
  const manifest = await readManifest()
  const record = manifest.profiles.find((p) => p.id === profileId)
  return record ? await toSummary(record) : null
}

export async function getLastActiveProfileId(): Promise<string | null> {
  return (await readManifest()).lastActiveProfileId
}

function hashPin(pin: string, salt: Buffer): string {
  return scryptSync(pin, salt, 64).toString('hex')
}

export async function createProfile(name: string, pin: string | null): Promise<ProfileSummary> {
  const trimmed = name.trim()
  if (!trimmed) throw new Error('Le nom du profil ne peut pas être vide.')
  if (pin !== null && pin.length < 4) throw new Error('Le code doit faire au moins 4 caractères.')

  const manifest = await readManifest()
  const id = randomUUID()

  let pinHash: string | null = null
  let pinSalt: string | null = null
  if (pin !== null) {
    const salt = randomBytes(16)
    pinHash = hashPin(pin, salt)
    pinSalt = salt.toString('hex')
  }

  const record: ProfileRecord = {
    id,
    name: trimmed,
    pinHash,
    pinSalt,
    createdAt: new Date().toISOString(),
    picturePath: null,
  }
  manifest.profiles.push(record)
  await writeManifest(manifest)

  return toSummary(record)
}

// currentPin vérifié ICI par cohérence avec setProfilePin/deleteProfile
// ci-dessous (même raisonnement : window.despote.renameProfile est appelable
// directement, sans passer par l'écran de déverrouillage du picker) — enjeu
// plus faible qu'un changement de code ou une suppression (juste un nom
// affiché), mais aucune raison de laisser cette action-là sans protection
// alors que le code déjà vérifié est disponible côté appelant.
export async function renameProfile(profileId: string, currentPin: string | null, name: string): Promise<void> {
  const trimmed = name.trim()
  if (!trimmed) throw new Error('Le nom du profil ne peut pas être vide.')

  const manifest = await readManifest()
  const record = manifest.profiles.find((p) => p.id === profileId)
  if (!record) throw new Error('Profil introuvable.')

  if (record.pinHash !== null && !(currentPin !== null && verifyPinAgainstRecord(record, currentPin))) {
    throw new Error('Code actuel incorrect.')
  }

  record.name = trimmed
  await writeManifest(manifest)
}

// Comparaison en temps constant (timingSafeEqual) : sur un hash de PIN à 4
// chiffres, une comparaison naïve (===) fuiterait le nombre de caractères
// corrects via le temps de réponse — peu exploitable en pratique pour cette
// menace (accès physique déjà nécessaire), mais ne coûte rien à éviter.
function verifyPinAgainstRecord(record: ProfileRecord, pin: string): boolean {
  if (record.pinHash === null || record.pinSalt === null) return true // pas de PIN configuré

  const candidate = hashPin(pin, Buffer.from(record.pinSalt, 'hex'))
  const expected = Buffer.from(record.pinHash, 'hex')
  const actual = Buffer.from(candidate, 'hex')
  return expected.length === actual.length && timingSafeEqual(expected, actual)
}

export async function verifyProfilePin(profileId: string, pin: string): Promise<boolean> {
  const manifest = await readManifest()
  const record = manifest.profiles.find((p) => p.id === profileId)
  if (!record) return false
  return verifyPinAgainstRecord(record, pin)
}

// currentPin est vérifié ICI, côté main process — jamais faire confiance à
// "l'UI a déjà fait passer par l'écran de déverrouillage" : le renderer
// expose window.despote.setProfilePin directement (cf. preload.ts), donc
// n'importe quel script y ayant accès (console DevTools, notamment) pourrait
// l'appeler en contournant le picker. Sans cette vérification ICI, changer
// ou retirer le code de N'IMPORTE QUEL profil protégé serait aussi simple
// qu'un appel IPC direct — la protection ne vaudrait alors rien du tout.
export async function setProfilePin(profileId: string, currentPin: string | null, newPin: string | null): Promise<void> {
  if (newPin !== null && newPin.length < 4) throw new Error('Le code doit faire au moins 4 caractères.')

  const manifest = await readManifest()
  const record = manifest.profiles.find((p) => p.id === profileId)
  if (!record) throw new Error('Profil introuvable.')

  if (record.pinHash !== null && !(currentPin !== null && verifyPinAgainstRecord(record, currentPin))) {
    throw new Error('Code actuel incorrect.')
  }

  if (newPin === null) {
    record.pinHash = null
    record.pinSalt = null
  } else {
    const salt = randomBytes(16)
    record.pinHash = hashPin(newPin, salt)
    record.pinSalt = salt.toString('hex')
  }
  await writeManifest(manifest)
}

export async function profileHasPin(profileId: string): Promise<boolean> {
  const manifest = await readManifest()
  return manifest.profiles.find((p) => p.id === profileId)?.pinHash !== null
}

export async function setLastActiveProfile(profileId: string): Promise<void> {
  const manifest = await readManifest()
  manifest.lastActiveProfileId = profileId
  await writeManifest(manifest)
}

function keyringAccountFor(profileId: string): string {
  // Le profil legacy garde l'ancien nom de compte fixe (cf. commentaire de
  // LEGACY_PROFILE_ID) : changer ce nom reviendrait à perdre l'accès à la
  // clé existante, donc à rendre la base actuelle illisible.
  return profileId === LEGACY_PROFILE_ID ? 'sqlcipher-db-key' : `sqlcipher-db-key-${profileId}`
}

export function getProfileKeyringEntry(profileId: string): Entry {
  return new Entry('DespoteHiFi', keyringAccountFor(profileId))
}

export function getProfileDbPath(profileId: string): string {
  // Idem : le profil legacy garde l'ancien chemin fixe.
  return profileId === LEGACY_PROFILE_ID
    ? path.join(app.getPath('userData'), 'despote.db')
    : path.join(app.getPath('userData'), 'profiles', profileId, 'despote.db')
}

// Dossier de données du profil (despote.db + tout ce qui en dépend : cache
// de pochettes de titres, pochettes de playlist importées...). Pour le
// profil legacy, c'est userData/ lui-même (mêmes emplacements fixes
// qu'avant le multi-profil, cf. LEGACY_PROFILE_ID) — les caches déjà
// existants restent exactement où ils sont, aucune migration nécessaire.
//
// IMPORTANT : les ids (tracks.id, playlists.id) repartent de 1 dans CHAQUE
// base de profil (AUTOINCREMENT indépendant) — sans ce dossier séparé par
// profil, le titre n°5 du profil A et le titre n°5 du profil B écraseraient
// la même vignette en cache, une vraie fuite de pochettes entre profils.
export function getProfileDataDir(profileId: string): string {
  return path.dirname(getProfileDbPath(profileId))
}

// Dossier des photos de profil : GLOBAL (userData/profile-pictures), PAS dans
// getProfileDataDir — doit rester lisible avant même qu'un profil ne soit
// actif, puisque la grille du picker affiche la photo de TOUS les profils
// avant que getActiveProfile() (qui détermine getProfileDataDir) ne soit
// utilisable. Nommé par profileId, jamais de collision possible entre profils
// (contrairement au cache de pochettes de titres, où c'est justement pour
// éviter une collision par id de piste qu'un dossier par profil est requis).
function profilePicturesDir(): string {
  return path.join(app.getPath('userData'), 'profile-pictures')
}

// Même principe que setPlaylistCoverFromFile (library/playlists.ts) : le
// sélecteur de fichier tourne dans le main process (dialog.showOpenDialog,
// cf. main.ts) — le renderer ne fournit jamais de chemin lui-même. Le fichier
// choisi est copié dans profilePicturesDir plutôt que référencé à son
// emplacement d'origine (qui pourrait être déplacé/supprimé sans que l'app ne
// le sache).
// currentPin vérifié ICI pour la même raison que renameProfile ci-dessus :
// window.despote.setProfilePicture est appelable directement, jamais faire
// confiance au seul fait que l'UI a fait passer par l'écran de déverrouillage.
export async function setProfilePictureFromFile(
  profileId: string,
  currentPin: string | null,
  sourcePath: string,
): Promise<void> {
  const manifest = await readManifest()
  const record = manifest.profiles.find((p) => p.id === profileId)
  if (!record) throw new Error('Profil introuvable.')

  if (record.pinHash !== null && !(currentPin !== null && verifyPinAgainstRecord(record, currentPin))) {
    throw new Error('Code actuel incorrect.')
  }

  const dir = profilePicturesDir()
  await fs.mkdir(dir, { recursive: true })

  const ext = path.extname(sourcePath).toLowerCase()
  const destPath = path.join(dir, `${profileId}${ext}`)

  // Nettoie une éventuelle photo précédente d'extension différente (jpg
  // remplacé par png, etc.) : sans ça, l'ancien fichier resterait orphelin
  // sur le disque indéfiniment. isWithinRoot(...) : même raisonnement que
  // deleteTrack (library/tracks.ts) — trouvé lors de l'audit du 17/07/2026,
  // non exploitable aujourd'hui mais évite qu'un futur bug transforme ce
  // nettoyage en suppression arbitraire.
  if (record.picturePath && record.picturePath !== destPath && (await isWithinRoot(record.picturePath, dir))) {
    await fs.rm(record.picturePath, { force: true })
  }

  await fs.copyFile(sourcePath, destPath)
  record.picturePath = destPath
  await writeManifest(manifest)
}

export async function removeProfilePicture(profileId: string, currentPin: string | null): Promise<void> {
  const manifest = await readManifest()
  const record = manifest.profiles.find((p) => p.id === profileId)
  if (!record) return

  if (record.pinHash !== null && !(currentPin !== null && verifyPinAgainstRecord(record, currentPin))) {
    throw new Error('Code actuel incorrect.')
  }

  if (record.picturePath && (await isWithinRoot(record.picturePath, profilePicturesDir()))) {
    await fs.rm(record.picturePath, { force: true })
  }
  record.picturePath = null
  await writeManifest(manifest)
}

// Sert la photo via le protocole despote-media (route "profile-picture", cf.
// main.ts) — même principe que getPlaylistCoverFile/getTrackCoverFile.
// Utilisable AVANT qu'un profil ne soit actif (cf. profilePicturesDir
// ci-dessus) : ne dépend jamais de getActiveProfile(), lit directement le
// manifeste par profileId comme le reste de ce fichier.
export async function getProfilePictureFile(
  profileId: string,
): Promise<{ path: string; contentType: string } | null> {
  const manifest = await readManifest()
  const record = manifest.profiles.find((p) => p.id === profileId)
  if (!record?.picturePath) return null

  const contentType =
    COVER_EXT_CONTENT_TYPE[path.extname(record.picturePath).toLowerCase()] ?? 'application/octet-stream'
  return { path: record.picturePath, contentType }
}

// Supprime le profil ET tout ce qui lui appartient : entrée manifeste,
// clé Credential Manager, dossier de la base (contient despote.db + les
// caches de pochettes). NE touche PAS au dossier musique (cf. son propre
// avertissement dans downloadManager.ts::getMusicRoot) — les fichiers audio
// déjà téléchargés (potentiellement des dizaines de Go) ne sont jamais
// supprimés automatiquement par cette app, cohérent avec le reste de son
// comportement (jamais de suppression de fichier utilisateur sans action
// explicite dédiée).
// currentPin vérifié ICI pour la même raison que dans setProfilePin
// ci-dessus (jamais faire confiance au fait que l'UI a déjà fait passer par
// l'écran de déverrouillage) — supprimer un profil est encore plus sensible
// qu'en changer le code : ce serait sinon la façon la plus simple de
// contourner la protection d'un profil (le supprimer entièrement plutôt que
// d'y entrer).
//
// beforeFileRemoval : hook optionnel appelé juste avant de toucher au disque
// (dbDir), une fois le code déjà vérifié — main.ts (seul appelant) l'utilise
// pour fermer la connexion SQLite du profil s'il est actif, AVANT de
// supprimer son dossier. Sans ça, sur Windows, un despote.db (ou ses
// fichiers -wal/-shm) encore ouvert par CE process fait échouer fs.rm avec
// EBUSY — trouvé en E2E (tests/app.spec.ts) quand la suppression du profil
// actif était déclenchée directement via IPC, sans passer par "Changer de
// profil" (qui ferme déjà la base lui-même). Passé en callback plutôt
// qu'importé ici : ce module ne connaît ni db/connection.ts (import
// circulaire : connection.ts importe déjà profileStore.ts pour le chemin de
// la base) ni le reste de l'orchestration (téléchargements en cours...),
// qui reste dans main.ts avec profiles:switchProfile.
export async function deleteProfile(
  profileId: string,
  currentPin: string | null,
  beforeFileRemoval?: () => void | Promise<void>,
): Promise<void> {
  if (profileId === LEGACY_PROFILE_ID) {
    throw new Error('Le profil principal (migré depuis une installation existante) ne peut pas être supprimé ici.')
  }

  const manifest = await readManifest()
  const index = manifest.profiles.findIndex((p) => p.id === profileId)
  if (index === -1) return

  const record = manifest.profiles[index]
  if (record.pinHash !== null && !(currentPin !== null && verifyPinAgainstRecord(record, currentPin))) {
    throw new Error('Code actuel incorrect.')
  }

  manifest.profiles.splice(index, 1)
  if (manifest.lastActiveProfileId === profileId) manifest.lastActiveProfileId = null
  await writeManifest(manifest)

  try {
    getProfileKeyringEntry(profileId).deletePassword()
  } catch {
    // Pas d'entrée à supprimer (profil jamais vraiment initialisé) : rien à faire.
  }

  await beforeFileRemoval?.()

  const dbDir = path.dirname(getProfileDbPath(profileId))
  await fs.rm(dbDir, { recursive: true, force: true })

  // La photo de profil vit HORS de dbDir (cf. profilePicturesDir ci-dessus,
  // c'est justement ce qui la rend lisible avant activation) — sans ce rm
  // dédié, elle resterait orpheline sur le disque après suppression du profil.
  if (record.picturePath && (await isWithinRoot(record.picturePath, profilePicturesDir()))) {
    await fs.rm(record.picturePath, { force: true })
  }
}
