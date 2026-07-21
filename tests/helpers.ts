import { _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
import { execFileSync } from 'node:child_process'

const electronPath = require('electron') as unknown as string
const MAIN_PATH = path.join(__dirname, '..', 'dist-electron', 'main.js')

// Chaque test lance l'app avec son propre dossier userData (temp, jamais
// %APPDATA%/despote-hifi) : sans ça, les tests écriraient dans les vrais
// profils/despote.db de l'utilisateur. Electron respecte --user-data-dir
// nativement, avant même 'ready' (cf. main.ts).
export function makeUserDataDir(name: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `despote-test-${name}-`))
}

export interface LaunchedApp {
  app: ElectronApplication
  page: Page
  userDataDir: string
}

// Le wizard BYOC (cf. CLAUDE.md) se déclenche sur `app_state.spotify_client_id`
// vide en base ET absent de .env — settings:getSpotifyClientId (main.ts)
// retombe désormais sur le fallback .env (comportement du poste de dev, pas
// garanti identique ailleurs) : un profil neuf peut donc soit voir le
// wizard, soit le sauter, selon ce que .env contient localement. spotifyClientId
// force ce comportement de façon déterministe plutôt que de dépendre de
// l'état du poste : '' garantit le wizard (onboarding.spec.ts), une valeur
// non vide le saute (app.spec.ts). Omis, hérite tel quel de l'environnement
// ambiant + .env.
export async function launchApp(
  dirName: string,
  spotifyClientId?: string,
  extraEnv?: Record<string, string>,
): Promise<LaunchedApp> {
  const userDataDir = makeUserDataDir(dirName)
  const env: Record<string, string> = { ...(process.env as Record<string, string>) }
  delete env.VITE_DEV_SERVER_URL
  // Hérité du shell de l'agent sandbox (jamais voulu pour une vraie fenêtre
  // Electron) : combiné aux --inspect=0/--remote-debugging-port=0 que
  // Playwright injecte toujours devant nos propres args (electron.js de
  // playwright-core, non configurable), ça fait échouer electron.launch()
  // avec "bad option: --remote-debugging-port=0" — confondu pendant des mois
  // avec une incompatibilité Electron 30+/Playwright (cf. microsoft/playwright
  // #39008, #39922 : même symptôme, cause réelle = cette variable qui traîne
  // dans l'environnement de lancement, pas une régression Electron/Chromium).
  delete env.ELECTRON_RUN_AS_NODE
  if (spotifyClientId !== undefined) env.SPOTIFY_CLIENT_ID = spotifyClientId
  Object.assign(env, extraEnv)

  const app = await electron.launch({
    executablePath: electronPath,
    args: [MAIN_PATH, `--user-data-dir=${userDataDir}`],
    env,
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  return { app, page, userDataDir }
}

export async function closeApp({ app, userDataDir }: LaunchedApp): Promise<void> {
  // app.close() attend une fermeture "propre" : mainWindow.on('close') dans
  // main.ts demande au renderer de sauvegarder son état (savePlaybackState)
  // avant de confirmer la fermeture (cf. readyToClose). Si le test venait de
  // supprimer le profil actif sous les pieds du renderer encore monté
  // (deleteAllTestProfiles), ce round-trip peut ne jamais revenir — tuer le
  // process directement après un court délai de grâce plutôt que de laisser
  // le hook de nettoyage pendre jusqu'au timeout Playwright.
  const closedGracefully = await Promise.race([
    app.close().then(() => true),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 5000)),
  ])
  if (!closedGracefully) {
    const proc = app.process()
    // proc.kill() ne tue QUE le process electron.exe de tête — Electron en
    // lance plusieurs autres (GPU, utility, renderer, tous nommés
    // electron.exe sur Windows) qui ne sont pas réellement des enfants
    // attachés au sens où kill() les atteindrait, et survivent orphelins,
    // gardant des handles ouverts sur userDataDir (EPERM/"resource busy" au
    // nettoyage, vérifié en pratique — cf. aussi les process orphelins
    // trouvés lors du développement de ce fichier). taskkill /T tue l'arbre
    // entier en un coup.
    if (process.platform === 'win32' && proc.pid) {
      try {
        execFileSync('taskkill', ['/pid', String(proc.pid), '/T', '/F'])
      } catch {
        // Déjà sorti entre-temps : rien à faire.
      }
    } else {
      proc.kill()
    }
    if (proc.exitCode === null) await new Promise<void>((resolve) => proc.once('exit', () => resolve()))
  }
  // Retry : sur Windows, un handle (fichier ouvert par le process qui vient
  // de sortir, ou antivirus scannant le dossier temp) peut rester tenu
  // quelques dizaines de ms après l'événement 'exit' lui-même — vérifié en
  // pratique (EPERM immédiat après 'exit'). ponytail: boucle de retry fixe,
  // pas de watcher de fichier — suffisant pour un nettoyage de test.
  for (let attempt = 0; ; attempt++) {
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true })
      return
    } catch (err) {
      if (attempt >= 10) throw err
      await new Promise((resolve) => setTimeout(resolve, 300))
    }
  }
}

// Crée un profil depuis l'écran "Qui utilise Déspote Hi-Fi ?" (sans code).
// Attend soit le wizard BYOC, soit l'app principale — lequel des deux
// s'affiche dépend du spotifyClientId passé à launchApp (cf. son
// commentaire) — comme preuve que profiles:activate a bien terminé côté
// main process. Sans cette attente, un appel IPC lancé juste après peut
// arriver avant que le profil actif ne soit posé (setActiveProfile), et
// échoue avec "Aucun profil actif".
export async function createProfileAndActivate(page: Page, name: string): Promise<void> {
  await page.getByRole('button', { name: 'Nouveau profil' }).click()
  await page.getByRole('heading', { name: 'Nouveau profil' }).waitFor()
  await page.locator('.profile-picker-card input[type="text"]').fill(name)
  await page.getByRole('button', { name: 'Créer et continuer' }).click()
  await page
    .getByRole('heading', { name: 'Bienvenue dans Déspote Hi-Fi' })
    .or(page.getByRole('heading', { name: 'Tous les titres' }))
    .waitFor()
}

// Pour les specs qui ne testent PAS l'onboarding (app.spec.ts, dedup.spec.ts) :
// un profil neuf voit toujours l'écran de choix Spotify/externe (cf. le fix du
// 21/07/2026 — le gating dans App.tsx se fie à `stored`, jamais à un Client ID
// disponible seulement via env/`.env`, sans quoi un profil de test ne voyait
// plus AUCUNE option). "Utiliser mes fichiers, sans Spotify" atteint l'app
// instantanément, sans jamais dépendre d'un vrai flow OAuth (impossible à
// automatiser ici, cf. le commentaire équivalent dans onboarding.spec.ts). No-op
// si le wizard ne s'affiche pas (ex. profil déjà onboardé par un test précédent).
export async function skipOnboardingIfShown(page: Page): Promise<void> {
  const externalButton = page.getByRole('button', { name: 'Utiliser mes fichiers, sans Spotify' })
  if (await externalButton.isVisible().catch(() => false)) {
    await externalButton.click()
    // Pas "Tous les titres" (App.tsx) : ce titre ne s'affiche PAS pour un
    // profil externe/non connecté avec une bibliothèque vide (le CTA "Ajouter
    // une source" prend sa place, cf. showGetStartedCta) — attendre un
    // élément du shell de l'app présent quel que soit l'état de la
    // bibliothèque, comme le fait déjà dedup.spec.ts.
    await page.getByTitle('Réglages').waitFor()
  }
}

// Nettoyage de sécurité en fin de spec, appelé directement via l'IPC exposé
// (window.despote), sans passer par l'UI : ça marche même quand le wizard
// BYOC bloque tout l'écran (onboarding.spec.ts) et supprime, entre autres,
// l'entrée Windows Credential Manager créée par getOrCreateEncryptionKey
// (cf. electron/db/encryptionKey.ts) — sans ça, chaque run de test
// laisserait une clé SQLCipher orpheline dans le vrai Credential Manager.
// `pins` associe un id de profil à son code, pour les profils protégés.
export async function deleteAllTestProfiles(
  page: Page,
  pins: Record<string, string> = {},
  fallbackPin: string | null = null,
): Promise<void> {
  await page.evaluate(
    async ({ pins, fallbackPin }) => {
      // Ferme la connexion SQLite du profil actif (WAL : fichiers -shm/-wal
      // mappés tant qu'elle reste ouverte) — sans ça, supprimer le dossier du
      // profil actif échoue avec EBUSY sur Windows. C'est exactement ce que
      // fait "Changer de profil" dans l'UI réelle avant de revenir au picker,
      // cf. profiles:switchProfile dans main.ts.
      await window.despote.switchProfile()
      const profiles = await window.despote.listProfiles()
      for (const p of profiles) {
        if (p.isLegacy) continue
        await window.despote.deleteProfile(p.id, pins[p.id] ?? fallbackPin)
      }
    },
    { pins, fallbackPin },
  )
}
