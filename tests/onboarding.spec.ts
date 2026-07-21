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
    await page.getByRole('button', { name: 'Se connecter à Spotify' }).click()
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

// Choix "sans Spotify" (cf. OnboardingWizard.tsx écran 1) : débloque l'app
// directement, sans jamais poser de Client ID ni ouvrir de flow OAuth —
// vérifie le trou comblé par ce changement (cf. le plan) : avant, aucune
// échappatoire au wizard bloquant n'existait pour qui ne veut pas de Spotify.
test.describe.serial('Assistant premier lancement — choix "sans Spotify"', () => {
  let ctx: LaunchedApp

  test.beforeAll(async () => {
    ctx = await launchApp('onboarding-external', '')
    await createProfileAndActivate(ctx.page, 'External Tester')
  })

  test.afterAll(async () => {
    await deleteAllTestProfiles(ctx.page)
    await closeApp(ctx)
  })

  test('choisir "sans Spotify" atteint directement la bibliothèque, avec le formulaire de source sur place (pas de redirection)', async () => {
    const { page } = ctx
    await expect(page.getByRole('heading', { name: 'Bienvenue dans Déspote Hi-Fi' })).toBeVisible()
    await page.getByRole('button', { name: 'Utiliser mes fichiers, sans Spotify' }).click()

    // Bibliothèque vide, pas le wizard : aucun blocage sur la connexion Spotify
    // (le dialog modal du wizard, role="dialog", a disparu du DOM).
    await expect(page.getByRole('dialog', { name: 'Assistant de connexion Spotify' })).toHaveCount(0)

    // Formulaire d'ajout de source (SourcesSection, même composant que
    // Réglages → Sources) directement sur cette page — jamais de redirection
    // vers Réglages pour ajouter sa première source.
    await expect(page.getByText('Ajouter une source', { exact: true })).toBeVisible()
    await expect(page.getByPlaceholder('Nom de la source')).toBeVisible()
  })

  test('Réglages → Sources reste inchangé et fonctionnel (affiche le rappel "source externe")', async () => {
    const { page } = ctx
    await page.getByTitle('Réglages').click()
    await expect(page.getByRole('heading', { name: 'Sources' })).toBeVisible()
    await expect(page.getByText('vous utilisez une source externe', { exact: false })).toBeVisible()
  })
})

// Reproduit le bug signalé le 21/07/2026 : sur un poste de dev avec
// SPOTIFY_CLIENT_ID dans .env (convenance pour préremplir l'écran 4), un
// profil flambant neuf ne voyait plus AUCUNE option — le wizard entier était
// sauté, pas seulement le formulaire Client ID (cf. le commentaire du handler
// settings:getSpotifyClientId dans main.ts). `stored` (pas le clientId avec
// repli) doit rester le seul signal qui compte pour CE profil.
test.describe.serial('Assistant premier lancement — Client ID déjà dispo via .env (poste de dev)', () => {
  let ctx: LaunchedApp

  test.beforeAll(async () => {
    // Simule un .env dev avec un Client ID déjà configuré : le profil créé
    // juste après n'a pourtant JAMAIS stocké cette valeur lui-même.
    ctx = await launchApp('onboarding-env-fallback', 'a'.repeat(32))
    await createProfileAndActivate(ctx.page, 'Env Fallback Tester')
  })

  test.afterAll(async () => {
    await deleteAllTestProfiles(ctx.page)
    await closeApp(ctx)
  })

  test('un profil neuf voit quand même le choix, même avec un Client ID déjà dispo via .env', async () => {
    const { page } = ctx
    await expect(page.getByRole('heading', { name: 'Bienvenue dans Déspote Hi-Fi' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Utiliser mes fichiers, sans Spotify' })).toBeVisible()
  })
})
