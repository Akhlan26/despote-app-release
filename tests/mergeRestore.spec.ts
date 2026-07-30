import { test, expect } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import {
  launchApp,
  closeApp,
  createProfileAndActivate,
  deleteAllTestProfiles,
  skipOnboardingIfShown,
  type LaunchedApp,
} from './helpers'

// Vérifie en conditions réelles (IPC + UI, pas seulement la logique SQL déjà
// couverte par electron/backup/backupFormat.test.ts) le nouveau mode Fusion
// de la restauration (06_MODULE_SAUVEGARDE.md, exclusion v1 levée à la
// demande explicite de l'utilisateur — cf. Journal des écarts).
//
// dialog.showOpenDialog est mocké via app.evaluate (main process) plutôt que
// piloté à l'écran : c'est une boîte de dialogue native Windows, hors de
// portée de l'arbre d'accessibilité que Playwright pilote (même contrainte
// que sources:chooseFolder, jamais testée à l'écran non plus dans ce repo).
test.describe.serial('Module 06 — restauration avec fusion (nouvelle fonctionnalité)', () => {
  let ctx: LaunchedApp

  test.beforeAll(async () => {
    ctx = await launchApp('merge-restore', '', { DESPOTE_E2E_SEED: '1' })
    await createProfileAndActivate(ctx.page, 'QA Merge Profile')
    await skipOnboardingIfShown(ctx.page)
  })

  test.afterAll(async () => {
    await deleteAllTestProfiles(ctx.page)
    await closeApp(ctx)
  })

  async function seedTrack(
    title: string,
    artist: string,
    duration: number,
    opts: { externalId?: string } = {},
  ): Promise<{ trackId: number; filePath: string | null }> {
    return ctx.page.evaluate(
      ({ title, artist, duration, opts }) =>
        (
          window.despote as unknown as {
            __e2eSeedTrack: (i: unknown) => Promise<{ trackId: number; filePath: string | null }>
          }
        ).__e2eSeedTrack({ title, artist, duration, externalId: opts.externalId ?? null }),
      { title, artist, duration, opts },
    )
  }

  async function mockOpenDialog(filePaths: string[]): Promise<void> {
    await ctx.app.evaluate(({ dialog }, paths) => {
      // @ts-expect-error mock volontaire, pas la signature réelle
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: paths })
    }, filePaths)
  }

  test('Fusionner : bibliothèque locale + backup modifié (simule un ami) → titre et playlist ajoutés, résumé affiché', async () => {
    const { page } = ctx

    // 1. Bibliothèque locale de départ : un titre avec spotify_id (servira à
    // prouver la non-collision avec le titre "ami" plus bas).
    await seedTrack('QA Local Track', 'QA Local Artist', 200, { externalId: 'qa_local_1' })

    // 2. Destination de backup isolée (PAS le vrai dossier Musique de la
    // machine) : sous-dossier du userDataDir temporaire du test, nettoyé avec
    // le reste par closeApp.
    const backupDir = path.join(ctx.userDataDir, 'qa-backups')
    fs.mkdirSync(backupDir, { recursive: true })
    // .settings-section a un bouton "Choisir un dossier" homonyme dans
    // SourcesSection.tsx (module 03, source dossier) — scoper à la section
    // "Sauvegarde" pour éviter la violation de mode strict de Playwright.
    const backupSection = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Sauvegarde' }) })

    await mockOpenDialog([backupDir])
    await page.getByTitle('Réglages').click()
    await backupSection.getByRole('button', { name: 'Choisir un dossier' }).click()
    await expect(backupSection.getByText(backupDir, { exact: false })).toBeVisible()

    // 3. Backup réel de la bibliothèque locale actuelle.
    await page.getByRole('button', { name: 'Sauvegarder maintenant' }).click()
    await expect(page.getByText(/Dernière sauvegarde ?:/)).toBeVisible()
    await expect(page.getByText(/échouée/)).toHaveCount(0)

    const backupFile = fs.readdirSync(backupDir).find((f) => f.endsWith('.json'))
    expect(backupFile, 'un fichier de sauvegarde doit avoir été créé dans le dossier choisi').toBeTruthy()
    const backupPath = path.join(backupDir, backupFile!)
    const backup = JSON.parse(fs.readFileSync(backupPath, 'utf-8'))

    // Garde-fou : le test le plus important du module, même en E2E.
    expect(JSON.stringify(backup)).not.toContain('refresh_token')

    // 4. Simule le backup d'un ami : même fichier, contenu différent ajouté
    // (id très éloignés des autoincrement réels pour ne jamais collisionner).
    backup.profile_name = 'Profil Ami QA'
    backup.artists.push({ id: 900001, name: 'QA Friend Artist' })
    backup.tracks.push({
      id: 900002,
      album_id: null,
      artist_id: 900001,
      title: 'QA Friend Track',
      duration_seconds: 210,
      file_path: null,
      lyrics_path: null,
      external_id: 'qa_friend_track_1',
      added_at: new Date().toISOString(),
      external_metadata_json: null,
    })
    backup.playlists.push({
      id: 900003,
      name: 'QA Friend Playlist',
      external_id: null,
      created_at: new Date().toISOString(),
      cover_path: null,
    })
    backup.playlist_tracks.push({ playlist_id: 900003, track_id: 900002, position: 0 })
    const friendBackupPath = path.join(backupDir, 'friend-backup.json')
    fs.writeFileSync(friendBackupPath, JSON.stringify(backup))

    // 5. Restaurer depuis ce fichier modifié : le profil actif n'est pas vide
    // (étape 1) → le choix Fusionner/Remplacer/Annuler doit apparaître.
    await mockOpenDialog([friendBackupPath])
    await page.getByRole('button', { name: 'Restaurer depuis un fichier' }).click()
    await page.getByRole('heading', { name: 'Restaurer une sauvegarde' }).waitFor()

    await page.getByRole('button', { name: 'Fusionner' }).click()
    await expect(page.getByText(/Fusion terminée/)).toBeVisible()
    await expect(
      page.getByText('Fusion terminée : 1 titre(s) ajouté(s), 1 déjà présent(s), 1 playlist(s) ajoutée(s).'),
    ).toBeVisible()

    // 6. La bibliothèque reflète bien la fusion, pas seulement le message.
    await page.getByTitle('Tous les titres').click()
    await expect(page.getByText('QA Local Track', { exact: true })).toBeVisible()
    await expect(page.getByText('QA Friend Track', { exact: true })).toBeVisible()

    await page.getByTitle('Playlists').click()
    await expect(page.locator('.playlist-card-main', { hasText: 'QA Friend Playlist' })).toBeVisible()
  })

  test('Annuler : ferme le choix sans rien modifier', async () => {
    const { page } = ctx

    const backupDir = path.join(ctx.userDataDir, 'qa-backups')
    const backupFile = fs.readdirSync(backupDir).find((f) => f.endsWith('.json') && f !== 'friend-backup.json')!
    const backupPath = path.join(backupDir, backupFile)

    const tracksBefore = await page.evaluate(() => window.despote.getTracks({ search: '', sortBy: 'title', sortDir: 'asc' }))

    await mockOpenDialog([backupPath])
    await page.getByTitle('Réglages').click()
    await page.getByRole('button', { name: 'Restaurer depuis un fichier' }).click()
    await page.getByRole('heading', { name: 'Restaurer une sauvegarde' }).waitFor()
    await page.getByRole('button', { name: 'Annuler' }).click()
    await expect(page.getByRole('heading', { name: 'Restaurer une sauvegarde' })).toHaveCount(0)

    const tracksAfter = await page.evaluate(() => window.despote.getTracks({ search: '', sortBy: 'title', sortDir: 'asc' }))
    expect(tracksAfter.length).toBe(tracksBefore.length)
  })
})
