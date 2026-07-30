import { test, expect } from '@playwright/test'
import fs from 'node:fs'
import {
  launchApp,
  closeApp,
  createProfileAndActivate,
  deleteAllTestProfiles,
  skipOnboardingIfShown,
  type LaunchedApp,
} from './helpers'

// Tests manuels §5 de 01_MODULE_DEDOUBLONNAGE.md, automatisés via Playwright
// à la demande explicite de l'utilisateur (qui a accepté d'ajouter le canal
// IPC de seed __e2eSeedTrack/__e2eSeedPlaylist, gardé par
// DESPOTE_E2E_SEED=1 + !app.isPackaged côté main.ts — cf. son commentaire).
// Ne couvre PAS le test #4 (robustesse crash mi-transaction) : timer un
// crash précis pendant db.transaction() n'est pas fiable en Playwright ;
// ce point reste vérifié par lecture de code (mergeTracks est une seule
// transaction better-sqlite3, atomique par construction).
test.describe.serial('Module 01 — dédoublonnage (tests manuels §5)', () => {
  let ctx: LaunchedApp

  test.beforeAll(async () => {
    ctx = await launchApp('dedup', '', { DESPOTE_E2E_SEED: '1' })
    await createProfileAndActivate(ctx.page, 'QA Dedup Profile')
    await skipOnboardingIfShown(ctx.page)
  })

  test.afterAll(async () => {
    await deleteAllTestProfiles(ctx.page)
    await closeApp(ctx)
  })

  interface SeedResult {
    trackId: number
    filePath: string | null
  }

  // duration distincte par groupe de fixture (écart >> bucket de blocking 5s,
  // cf. dedupEngine.ts) : sans ça, toutes les paires de test partagent le même
  // bucket de durée et se fuzzy-matchent entre elles (vu en pratique : "Playlist
  // Fixture Song" appariée à tort avec "Dismiss Fixture Song", même bucket).
  async function seedTrack(
    title: string,
    artist: string,
    duration: number,
    opts: { externalId?: string; downloaded?: boolean; queuePending?: boolean } = {},
  ): Promise<SeedResult> {
    return ctx.page.evaluate(
      ({ title, artist, duration, opts }) =>
        (
          window.despote as unknown as {
            __e2eSeedTrack: (i: unknown) => Promise<{ trackId: number; filePath: string | null }>
          }
        ).__e2eSeedTrack({
          title,
          artist,
          duration,
          externalId: opts.externalId ?? null,
          downloaded: opts.downloaded ?? false,
          queuePending: opts.queuePending ?? false,
        }),
      { title, artist, duration, opts },
    )
  }

  async function seedPlaylist(name: string, trackIds: number[]): Promise<number> {
    return ctx.page.evaluate(
      ({ name, trackIds }) =>
        (
          window.despote as unknown as { __e2eSeedPlaylist: (n: string, ids: number[]) => Promise<number> }
        ).__e2eSeedPlaylist(name, trackIds),
      { name, trackIds },
    )
  }

  async function openDuplicates(): Promise<void> {
    const { page } = ctx
    await page.getByTitle('Réglages').click()
    await page.getByRole('button', { name: 'Gérer les doublons' }).click()
    await page.getByRole('heading', { name: 'Doublons' }).waitFor()
  }

  async function backToSettings(): Promise<void> {
    // .view-back (pas getByRole('button', { name: 'Réglages' })) : l'item de
    // sidebar porte aussi ce nom accessible (title="Réglages"), ambigu sinon.
    await ctx.page.locator('.view-back').click()
    await ctx.page.getByText('Connecté en tant que').waitFor()
  }

  test('Test 2 — un refus ne réapparaît pas après ré-analyse', async () => {
    const { page } = ctx
    await seedTrack('Dismiss Fixture Song', 'QA Dismiss Artist', 200)
    await seedTrack('Dismiss Fixture Song - Remastered', 'QA Dismiss Artist', 200)

    await openDuplicates()
    const row = page.locator('.dedup-row', { hasText: 'Dismiss Fixture Song' })
    await expect(row).toBeVisible()
    await row.getByRole('button', { name: /Ce n.est pas un doublon/ }).click()
    await expect(row).toHaveCount(0)

    await page.getByRole('button', { name: /Relancer l.analyse/ }).click()
    await expect(page.getByText('Analyse…')).toHaveCount(0)
    await expect(page.locator('.dedup-row', { hasText: 'Dismiss Fixture Song' })).toHaveCount(0)
  })

  test('Test 3 — fusionner une paire présente dans une playlist : une seule occurrence', async () => {
    const { page } = ctx
    const keep = await seedTrack('Playlist Fixture Song', 'QA Playlist Artist', 300)
    const drop = await seedTrack('Playlist Fixture Song - Remastered', 'QA Playlist Artist', 300)
    await seedPlaylist('E2E Playlist Fixture', [keep.trackId, drop.trackId])

    await openDuplicates()
    await page.getByLabel('Garder « Playlist Fixture Song » (double-clic)').dblclick()
    await expect(page.locator('.dedup-row', { hasText: 'Playlist Fixture Song' })).toHaveCount(0)

    await backToSettings()
    await page.getByTitle('Playlists').click()
    await page.locator('.playlist-card-main', { hasText: 'E2E Playlist Fixture' }).click()
    await expect(page.getByText('Playlist Fixture Song', { exact: true })).toHaveCount(1)
  })

  test('Test 5 — fusion avec corbeille : le fichier du titre non conservé disparaît de son dossier', async () => {
    const { page } = ctx
    const keep = await seedTrack('Trash Fixture Song', 'QA Trash Artist', 400, { downloaded: true })
    const drop = await seedTrack('Trash Fixture Song - Remastered', 'QA Trash Artist', 400, { downloaded: true })
    expect(keep.filePath && fs.existsSync(keep.filePath)).toBe(true)
    expect(drop.filePath && fs.existsSync(drop.filePath)).toBe(true)

    await openDuplicates()
    // fileAction par défaut = 'trash' (DuplicatesView.tsx), pas besoin de toggle.
    await page.getByLabel('Garder « Trash Fixture Song » (double-clic)').dblclick()
    await expect(page.locator('.dedup-row', { hasText: 'Trash Fixture Song' })).toHaveCount(0)

    // Le titre gardé et son fichier restent intacts...
    expect(fs.existsSync(keep.filePath!)).toBe(true)
    // ...celui du titre absorbé a été envoyé à la corbeille (shell.trashItem),
    // donc n'existe plus à son emplacement d'origine.
    expect(fs.existsSync(drop.filePath!)).toBe(false)
  })

  test('Test 8 — fusionner un doublon en file de téléchargement décrémente le compteur', async () => {
    const { page } = ctx
    await seedTrack('Queue Fixture Song', 'QA Queue Artist', 500, { downloaded: true })
    await seedTrack('Queue Fixture Song - Remastered', 'QA Queue Artist', 500, {
      externalId: `qa-queue-fixture-${Date.now()}`,
      queuePending: true,
    })

    // Valeur de référence lue via l'IPC directement, pas le texte affiché :
    // downloadStatus (App.tsx) n'est rafraîchi que sur des triggers précis
    // (mount, enqueue, merge...), jamais sur notre seed IPC de test — le
    // compteur affiché resterait donc figé sur sa valeur d'avant le seed.
    const before = (await page.evaluate(() => window.despote.downloadStatus())).pending

    await page.getByTitle('Réglages').click()
    await page.getByRole('button', { name: 'Gérer les doublons' }).click()
    await page.getByRole('heading', { name: 'Doublons' }).waitFor()
    await page.getByLabel('Garder « Queue Fixture Song » (double-clic)').dblclick()
    await expect(page.locator('.dedup-row', { hasText: 'Queue Fixture Song' })).toHaveCount(0)

    await backToSettings()
    await expect(page.locator('li', { hasText: 'En attente' })).toHaveText(`En attente : ${before - 1}`)
  })
})
