import { test, expect } from '@playwright/test'
import { launchApp, closeApp, createProfileAndActivate, deleteAllTestProfiles, skipOnboardingIfShown, type LaunchedApp } from './helpers'

// Test manuel #6 de 01_MODULE_DEDOUBLONNAGE.md : bibliothèque 5000+ pistes,
// analyse de doublons < 2 s, UI reste fluide pendant.
test.describe.serial('Module 01 — test manuel #6 (bibliothèque volumineuse)', () => {
  // 5000 titres à seeder/nettoyer dépasse le budget par défaut (30 s) rien
  // que pour la mécanique du test — sans rapport avec le seuil de 2 s mesuré
  // plus bas, qui reste la vraie assertion de perf.
  test.describe.configure({ timeout: 120_000 })
  let ctx: LaunchedApp

  test.beforeAll(async () => {
    ctx = await launchApp('dedup-perf', '', { DESPOTE_E2E_SEED: '1' })
    await createProfileAndActivate(ctx.page, 'QA Perf Profile')
    await skipOnboardingIfShown(ctx.page)
  })

  test.afterAll(async () => {
    await deleteAllTestProfiles(ctx.page)
    await closeApp(ctx)
  })

  test('5000 pistes : analyse de doublons < 2 s, écran Doublons reste réactif', async () => {
    const { page } = ctx
    const seedStart = Date.now()
    const seedResult = await page.evaluate(
      (n) => (window.despote as unknown as { __e2eSeedManyTracks: (n: number) => Promise<{ seeded: number }> }).__e2eSeedManyTracks(n),
      5000,
    )
    console.log(`seed: ${Date.now() - seedStart}ms`)
    expect(seedResult.seeded).toBe(5000)

    const elapsedMs = await page.evaluate(async () => {
      const start = performance.now()
      await window.despote.findDuplicates()
      return performance.now() - start
    })
    console.log(`findDuplicates: ${elapsedMs}ms`)
    expect(elapsedMs).toBeLessThan(2000)

    // "UI reste fluide" : l'écran Doublons doit s'ouvrir et se rendre sans
    // timeout Playwright (5 s par défaut), pas seulement l'appel IPC brut.
    await page.getByTitle('Réglages').click()
    await page.getByRole('button', { name: 'Gérer les doublons' }).click()
    await expect(page.getByRole('heading', { name: 'Doublons' })).toBeVisible()
  })
})
