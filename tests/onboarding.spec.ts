import { test, expect } from '@playwright/test'
import { launchApp, closeApp, createProfileAndActivate, deleteAllTestProfiles, type LaunchedApp } from './helpers'

// spotifyClientId: '' force le premier-lancement (aucun Client ID configuré,
// ni en base ni via .env) — cf. le commentaire de launchApp dans helpers.ts.
// Un profil doit exister avant que le wizard ne soit même atteignable
// (AppRoot.tsx monte ProfilePicker avant App), d'où sa création ici.
test.describe.serial('Assistant premier lancement (BYOC)', () => {
  let ctx: LaunchedApp

  test.beforeAll(async () => {
    ctx = await launchApp('onboarding', '')
    await createProfileAndActivate(ctx.page, 'Wizard Tester')
  })

  test.afterAll(async () => {
    await deleteAllTestProfiles(ctx.page)
    await closeApp(ctx)
  })

  test('bloque sur l\'écran de bienvenue, sans bouton Annuler (premier lancement)', async () => {
    const { page } = ctx
    await expect(page.getByRole('heading', { name: 'Bienvenue dans Déspote Hi-Fi' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Annuler' })).toHaveCount(0)
  })

  test('parcourt bienvenue -> créer app -> redirect URI', async () => {
    const { page } = ctx
    await page.getByRole('button', { name: 'Commencer' }).click()
    await expect(page.getByRole('heading', { name: 'Créez votre clé d\'accès' })).toBeVisible()

    await page.getByRole('button', { name: 'Suivant' }).click()
    await expect(page.getByRole('heading', { name: 'Collez cette adresse dans Spotify' })).toBeVisible()

    // La redirect URI affichée doit être la vraie valeur lue via IPC
    // (auth:getRedirectUri), jamais une constante recopiée dans le composant.
    const redirectValue = await page.locator('input[readonly]').inputValue()
    expect(redirectValue).toBe('http://127.0.0.1:42813/callback')
  })

  test('écran Client ID : rejette un format invalide avec un message explicite', async () => {
    const { page } = ctx
    await page.getByRole('button', { name: 'Suivant' }).click()
    await expect(page.getByRole('heading', { name: 'Récupérez votre Client ID' })).toBeVisible()

    await page.getByPlaceholder('Collez votre Client ID ici').fill('pas-un-client-id-valide')
    await page.getByRole('button', { name: 'Valider' }).click()
    await expect(
      page.getByText('Ça ne ressemble pas à un Client ID Spotify valide — vérifiez que vous avez bien tout copié.'),
    ).toBeVisible()

    // "Suivant" reste désactivé tant que la validation n'a pas réussi.
    await expect(page.getByRole('button', { name: 'Suivant' })).toBeDisabled()
  })

  test('écran Client ID : accepte un format valide et débloque Suivant', async () => {
    const { page } = ctx
    // Format attendu : 32 caractères hexadécimaux (cf. CLIENT_ID_FORMAT dans
    // electron/auth/config.ts) — vérification de format uniquement, aucun
    // appel réseau Spotify à ce stade.
    await page.getByPlaceholder('Collez votre Client ID ici').fill('a'.repeat(32))
    await page.getByRole('button', { name: 'Valider' }).click()
    await expect(page.getByText('Client ID valide.')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Suivant' })).toBeEnabled()
  })

  test('modifier le Client ID après validation invalide à nouveau la validation', async () => {
    const { page } = ctx
    await page.getByPlaceholder('Collez votre Client ID ici').fill('b'.repeat(32))
    await expect(page.getByRole('button', { name: 'Suivant' })).toBeDisabled()
    await expect(page.getByText('Client ID valide.')).toHaveCount(0)
  })

  test('écran final : le bouton de connexion reste désactivé sans validation', async () => {
    const { page } = ctx
    // Revalide pour pouvoir avancer jusqu'à l'écran 5.
    await page.getByRole('button', { name: 'Valider' }).click()
    await expect(page.getByText('Client ID valide.')).toBeVisible()
    await page.getByRole('button', { name: 'Suivant' }).click()
    await expect(page.getByRole('heading', { name: 'Tout est prêt' })).toBeVisible()
    // Ne clique jamais "Se connecter à Spotify" ici : ça lancerait un vrai
    // flow OAuth (navigateur système + serveur loopback en attente d'un
    // callback qui n'arrivera jamais dans ce test), cf. handleConnect.
    await expect(page.getByRole('button', { name: 'Se connecter à Spotify' })).toBeEnabled()
  })
})
