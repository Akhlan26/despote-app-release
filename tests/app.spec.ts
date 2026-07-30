import { test, expect } from '@playwright/test'
import {
  launchApp,
  closeApp,
  createProfileAndActivate,
  deleteAllTestProfiles,
  skipOnboardingIfShown,
  type LaunchedApp,
} from './helpers'

// Un seul lancement partagé pour tout le fichier (test.describe.serial) :
// la plupart de ces écrans dépendent d'un profil déjà actif, et le
// re-créer/l'activer à chaque test ajouterait plusieurs allers-retours par
// test pour un gain nul (l'app elle-même n'isole pas ces états par "test").
// spotifyClientId '' + skipOnboardingIfShown (choix "sans Spotify") : ce
// fichier teste l'app principale, pas l'onboarding (cf. onboarding.spec.ts),
// et ne doit pas dépendre du contenu de .env sur le poste qui exécute les
// tests, ni d'un vrai flow OAuth (impossible à automatiser ici). Un profil
// externe SANS le moindre titre affiche désormais le CTA "Ajouter une
// source" à la place de la table (cf. showGetStartedCta, App.tsx) — un seed
// (DESPOTE_E2E_SEED, même mécanisme que dedup.spec.ts) donne un titre neutre
// pour atteindre la vraie vue "Tous les titres" que ce fichier teste.
test.describe.serial('Déspote Hi-Fi — app principale', () => {
  let ctx: LaunchedApp

  test.beforeAll(async () => {
    ctx = await launchApp('app', '', { DESPOTE_E2E_SEED: '1' })
    await createProfileAndActivate(ctx.page, 'QA Profile')
    await skipOnboardingIfShown(ctx.page)
    await ctx.page.evaluate(() =>
      (
        window.despote as unknown as {
          __e2eSeedTrack: (i: unknown) => Promise<{ trackId: number; filePath: string | null }>
        }
      ).__e2eSeedTrack({ title: 'QA Seed Track', artist: 'QA Seed Artist', duration: 200, externalId: null, downloaded: false, queuePending: false }),
    )
    // __e2eSeedTrack écrit directement en base (electron/testSeed.ts) sans
    // notifier le renderer : libraryTracks (App.tsx) reste sur son fetch de
    // montage (vide, avant le seed) tant que rien ne le redemande. Un reload
    // + réactivation du profil (pas encore de code à ce stade du fichier)
    // refait ce fetch en voyant cette fois le titre fraîchement seedé.
    await ctx.page.reload()
    await ctx.page.getByRole('button', { name: 'QA Profile' }).click()
    await ctx.page.getByRole('heading', { name: 'Tous les titres' }).waitFor()
  })

  test.afterAll(async () => {
    // Pin de secours '1234' : le test de gestion de profil en ajoute un au
    // profil en cours de route (cf. plus bas) — deleteProfile n'est pas
    // soumis au verrou anti brute-force (seuls activate/unlock le sont, cf.
    // main.ts), donc ce nettoyage réussit même juste après le test de
    // verrouillage par code erroné.
    await deleteAllTestProfiles(ctx.page, {}, '1234')
    await closeApp(ctx)
  })

  test('la bibliothèque se charge après activation du profil', async () => {
    const { page } = ctx
    await expect(page.getByRole('heading', { name: 'Tous les titres' })).toBeVisible()
    await expect(page.getByTitle('Tous les titres')).toHaveClass(/active/)
  })

  test.describe('Recherche et tri', () => {
    test('la recherche accepte une saisie sans erreur', async () => {
      const { page } = ctx
      const search = page.getByPlaceholder('Rechercher un titre, artiste ou album...')
      await search.fill('titre introuvable xyz')
      await expect(page.getByText('0 résultat', { exact: true })).toBeVisible()
      await search.fill('')
    })

    test('le tri (colonne + direction) se met à jour', async () => {
      const { page } = ctx
      const sortDirBtn = page.getByRole('button', { name: '↓ Décroissant' })
      await expect(sortDirBtn).toBeVisible()

      await page.locator('select').first().selectOption('title')
      await expect(page.locator('select').first()).toHaveValue('title')

      await sortDirBtn.click()
      await expect(page.getByRole('button', { name: '↑ Croissant' })).toBeVisible()
    })
  })

  test.describe('Lecteur (aucun titre chargé)', () => {
    test('affiche l\'état vide et désactive lecture/suivant/précédent', async () => {
      const { page } = ctx
      await expect(page.getByText('Aucun titre — clique lire dans la bibliothèque')).toBeVisible()
      await expect(page.getByTitle('Lecture/Pause')).toBeDisabled()
      await expect(page.getByTitle('Suivant')).toBeDisabled()
      await expect(page.getByTitle('Précédent')).toBeDisabled()
    })

    test('lecture aléatoire reste activable même sans titre', async () => {
      const { page } = ctx
      const shuffleBtn = page.getByTitle('Lecture aléatoire')
      await expect(shuffleBtn).toHaveAttribute('aria-pressed', 'false')
      await shuffleBtn.click()
      await expect(shuffleBtn).toHaveAttribute('aria-pressed', 'true')
      await shuffleBtn.click()
      await expect(shuffleBtn).toHaveAttribute('aria-pressed', 'false')
    })

    test('le volume reste réglable sans titre chargé', async () => {
      const { page } = ctx
      const volumeSlider = page.locator('input[type="range"]').nth(1)
      await expect(volumeSlider).toBeEnabled()
      const before = await volumeSlider.inputValue()
      await volumeSlider.focus()
      await page.keyboard.press('ArrowLeft')
      await expect(volumeSlider).not.toHaveValue(before)
    })
  })

  test.describe('Playlists (CRUD)', () => {
    test.beforeAll(async () => {
      await ctx.page.getByTitle('Playlists').click()
    })

    test('état vide affiché tant qu\'aucune playlist n\'existe', async () => {
      const { page } = ctx
      await expect(page.getByText('Aucune playlist — importe depuis une source externe ou crée-en une ci-dessus.')).toBeVisible()
    })

    test('erreur : le bouton de création reste désactivé sans nom', async () => {
      const { page } = ctx
      await expect(page.getByRole('button', { name: 'Créer une playlist' })).toBeDisabled()
    })

    test('créer une playlist', async () => {
      const { page } = ctx
      await page.getByPlaceholder('Nom de la nouvelle playlist').fill('QA Playlist')
      await page.getByRole('button', { name: 'Créer une playlist' }).click()
      await expect(page.getByText('QA Playlist', { exact: true })).toBeVisible()
      await expect(page.getByPlaceholder('Nom de la nouvelle playlist')).toHaveValue('')
    })

    test('renommer la playlist', async () => {
      const { page } = ctx
      await page.getByTitle('Plus d\'options').click()
      await page.getByRole('menuitem', { name: 'Renommer' }).click()
      const renameInput = page.locator('.playlist-card input[type="text"]')
      await renameInput.fill('QA Playlist Renamed')
      await page.getByRole('button', { name: 'OK' }).click()
      await expect(page.getByText('QA Playlist Renamed', { exact: true })).toBeVisible()
    })

    test('supprimer la playlist', async () => {
      const { page } = ctx
      await page.getByTitle('Plus d\'options').click()
      await page.getByRole('menuitem', { name: 'Supprimer' }).click()
      await expect(page.getByText('Aucune playlist — importe depuis une source externe ou crée-en une ci-dessus.')).toBeVisible()
      await expect(page.getByText('QA Playlist Renamed')).toHaveCount(0)
    })
  })

  test.describe('Gestion de profil', () => {
    test('Réglages affiche le profil actif et permet le retour au sélecteur', async () => {
      const { page } = ctx
      await page.getByTitle('Réglages').click()
      await expect(page.getByText('Connecté en tant que')).toBeVisible()
      await expect(page.getByText('QA Profile', { exact: true })).toBeVisible()

      await page.getByRole('button', { name: 'Changer de profil' }).click()
      await expect(page.getByRole('heading', { name: 'Qui utilise Déspote Hi-Fi ?' })).toBeVisible()
    })

    test('erreur : renommer un profil avec un nom vide', async () => {
      const { page } = ctx
      await page.locator('.profile-tile-menu-btn').first().click()
      const nameInput = page.locator('input[type="text"]').first()
      await nameInput.fill('   ')
      await expect(page.getByRole('button', { name: 'Enregistrer', exact: true })).toBeDisabled()
    })

    test('renommer le profil', async () => {
      const { page } = ctx
      const nameInput = page.locator('input[type="text"]').first()
      await nameInput.fill('QA Profile 2')
      await page.getByRole('button', { name: 'Enregistrer', exact: true }).click()
      await expect(page.getByRole('heading', { name: 'QA Profile 2' })).toBeVisible()
    })

    test('ajouter un code au profil', async () => {
      const { page } = ctx
      const [pinInput, pinConfirmInput] = await page.locator('input[type="password"]').all()
      await pinInput.fill('1234')
      await pinConfirmInput.fill('1234')
      await page.getByRole('button', { name: 'Enregistrer le code' }).click()
      await expect(page.getByText('Le code doit faire')).toHaveCount(0)

      await page.getByRole('button', { name: 'Retour' }).click()
      await expect(page.getByText('Verrouillé')).toBeVisible()
    })

    test('erreur : mauvais code refuse l\'activation', async () => {
      const { page } = ctx
      await page.getByRole('button', { name: 'QA Profile 2' }).click()
      await page.locator('input[type="password"]').fill('0000')
      await page.getByRole('button', { name: 'Déverrouiller' }).click()
      await expect(page.getByText('Code incorrect.')).toBeVisible()
    })

    test('bon code active le profil', async () => {
      const { page } = ctx
      await page.locator('input[type="password"]').fill('1234')
      await page.getByRole('button', { name: 'Déverrouiller' }).click()
      await expect(page.getByRole('heading', { name: 'Tous les titres' })).toBeVisible()
    })

    test('erreur : verrouillage après 5 codes erronés consécutifs', async () => {
      const { page } = ctx
      await page.getByTitle('Réglages').click()
      await page.getByRole('button', { name: 'Changer de profil' }).click()
      await page.getByRole('button', { name: 'QA Profile 2' }).click()

      for (let i = 0; i < 5; i++) {
        await page.locator('input[type="password"]').fill('0000')
        await page.getByRole('button', { name: 'Déverrouiller' }).click()
      }

      await expect(page.getByText(/Trop d'essais/)).toBeVisible()
      await expect(page.getByRole('button', { name: 'Déverrouiller' })).toBeDisabled()
    })
  })
})
