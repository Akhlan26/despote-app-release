import { test, expect } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { launchApp, closeApp, createProfileAndActivate, deleteAllTestProfiles, skipOnboardingIfShown, type LaunchedApp } from './helpers'

// Automatise ce qui peut l'être parmi les tests manuels différés de
// 06_MODULE_SAUVEGARDE.md §6 (#1, #4, #7) et du rituel des 5 failles de la
// fusion (25/07/2026) — tout ce qui ne dépend PAS d'un vrai compte Spotify ni
// d'un Alt+F4 minuté (ceux-là restent manuels, cf. CLAUDE.md).
test.describe.serial('Module 06 — tests manuels automatisables', () => {
  let ctx: LaunchedApp
  let backupDir: string

  test.beforeAll(async () => {
    ctx = await launchApp('backup-manual', '', { DESPOTE_E2E_SEED: '1' })
    await createProfileAndActivate(ctx.page, 'QA Backup Profile')
    await skipOnboardingIfShown(ctx.page)
    backupDir = path.join(ctx.userDataDir, 'qa-backups')
    fs.mkdirSync(backupDir, { recursive: true })
    await ctx.app.evaluate(({ dialog }, dir) => {
      // @ts-expect-error mock volontaire pour rediriger la destination de backup
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] })
    }, backupDir)
    await ctx.page.getByTitle('Réglages').click()
    await ctx.page.locator('section').filter({ has: ctx.page.getByRole('heading', { name: 'Sauvegarde' }) }).getByRole('button', { name: 'Choisir un dossier' }).click()
  })

  test.afterAll(async () => {
    await deleteAllTestProfiles(ctx.page)
    await closeApp(ctx)
  })

  function latestBackupFile(): string {
    // Préfixe réel des vrais backups (cf. export.ts::FILE_PREFIX) : exclut les
    // fichiers trafiqués que ces tests écrivent eux-mêmes dans le même dossier
    // (schema-too-new.json, outside-path.json...), qui pourraient sinon
    // trier après un vrai backup selon l'ordre alphabétique.
    const files = fs
      .readdirSync(backupDir)
      .filter((f) => f.startsWith('despote-backup-v') && f.endsWith('.json'))
      .sort()
    return path.join(backupDir, files[files.length - 1])
  }

  test('06#1 — zéro refresh_token dans un export réel', async () => {
    const { page } = ctx
    // oauth_tokens vide en test (pas de vrai compte Spotify, OAuth
    // indisponible ici) : sans seed, "zéro refresh_token dans le backup"
    // serait vrai parce qu'il n'y a rien à fuiter, pas parce que le code
    // l'exclut vraiment. On seed une fausse valeur bien identifiable pour
    // prouver que buildBackupData() (export.ts) l'exclut activement.
    const fakeToken = 'QA_FAKE_REFRESH_TOKEN_should_never_leak_38f2a9'
    await page.evaluate(
      (t) => (window.despote as unknown as { __e2eSeedExternalToken: (t: string) => Promise<void> }).__e2eSeedExternalToken(t),
      fakeToken,
    )

    const result = await page.evaluate(() => window.despote.createBackup())
    expect(result.success).toBe(true)

    const content = fs.readFileSync(latestBackupFile(), 'utf-8')
    expect(content).not.toContain(fakeToken)
    expect(content).not.toContain('refresh_token')
  })

  test('06#4 — schema_version supérieur → refus propre, DB intacte', async () => {
    const { page } = ctx
    const before = latestBackupFile()
    const data = JSON.parse(fs.readFileSync(before, 'utf-8'))
    data.core_schema_version = 999
    const tamperedPath = path.join(backupDir, 'schema-too-new.json')
    fs.writeFileSync(tamperedPath, JSON.stringify(data))

    const tracksBefore = await page.evaluate(() => window.despote.getTracks({ search: '', sortBy: 'title', sortDir: 'asc' }))

    // Appel IPC direct (filePath fourni) plutôt que le bouton + sélecteur
    // natif mocké : ce test vise le refus schema-too-new lui-même, déjà
    // prouvé câblé à l'écran par mergeRestore.spec.ts — pas la peine de
    // repasser par l'UI ici.
    const result = await page.evaluate((p) => window.despote.restoreBackup(null, p), tamperedPath)
    expect(result.code).toBe('schema-too-new')
    expect(result.success).toBe(false)
    await expect(page.getByRole('heading', { name: 'Restaurer une sauvegarde' })).toHaveCount(0)

    const tracksAfter = await page.evaluate(() => window.despote.getTracks({ search: '', sortBy: 'title', sortDir: 'asc' }))
    expect(tracksAfter.length).toBe(tracksBefore.length)
  })

  test('Rituel 06 — schema_version supérieur refusé aussi en mode fusion explicite', async () => {
    const { page } = ctx
    const tamperedPath = path.join(backupDir, 'schema-too-new.json') // réutilise le fichier du test précédent
    const result = await page.evaluate((p) => window.despote.restoreBackup('merge', p), tamperedPath)
    expect(result.code).toBe('schema-too-new')
    expect(result.success).toBe(false)
  })

  test('Rituel 06 — un file_path arbitraire fusionné depuis un backup tiers n\'est jamais touché à la suppression', async () => {
    const { page } = ctx
    // applyMerge n'est appelée QUE si le profil actif n'est pas vide (sinon
    // runRestore retombe sur applyRestore, rien à fusionner AVEC) — ce profil
    // de test n'a encore rien reçu jusqu'ici, donc rien à fusionner sans ce
    // seed.
    await page.evaluate(() =>
      (
        window.despote as unknown as {
          __e2eSeedTrack: (i: unknown) => Promise<{ trackId: number; filePath: string | null }>
        }
      ).__e2eSeedTrack({ title: 'QA Local Anchor Track', artist: 'QA Local Anchor Artist', duration: 150, externalId: null }),
    )

    // Fichier réel HORS du dossier Musique de l'app — simule un chemin
    // pointant vers autre chose que de la musique (ex. un document), venu
    // d'un backup tiers malveillant ou juste incohérent.
    const outsideFile = path.join(ctx.userDataDir, 'not-music.txt')
    fs.writeFileSync(outsideFile, 'ce fichier ne doit jamais être touché par despote hi-fi')

    const before = latestBackupFile()
    const data = JSON.parse(fs.readFileSync(before, 'utf-8'))
    const fakeArtistId = 800001
    data.artists.push({ id: fakeArtistId, name: 'QA Outside Path Artist' })
    data.tracks.push({
      id: 800002,
      album_id: null,
      artist_id: fakeArtistId,
      title: 'QA Outside Path Track',
      duration_seconds: 100,
      file_path: outsideFile,
      lyrics_path: null,
      external_id: 'qa_outside_path_track',
      added_at: new Date().toISOString(),
      external_metadata_json: null,
    })
    const mergePath = path.join(backupDir, 'outside-path.json')
    fs.writeFileSync(mergePath, JSON.stringify(data))

    const result = await page.evaluate((p) => window.despote.restoreBackup('merge', p), mergePath)
    expect(result.success).toBe(true)
    expect(result.merge?.tracksAdded).toBeGreaterThan(0)

    // Le titre fusionné existe, mais son file_path doit avoir été nullé —
    // isWithinRoot le rejette (existsSync seul, dans applyMerge, ne suffit
    // pas à l'accepter tel quel).
    const tracks = await page.evaluate(() => window.despote.getTracks({ search: 'QA Outside Path Track', sortBy: 'title', sortDir: 'asc' }))
    const merged = tracks.find((t) => t.title === 'QA Outside Path Track')
    expect(merged).toBeTruthy()

    if (merged) {
      await page.evaluate((id) => window.despote.deleteTrack(id), merged.id)
    }
    // Le fichier hors dossier Musique doit survivre, quoi qu'il arrive.
    expect(fs.existsSync(outsideFile)).toBe(true)
  })

  test('06#7 — rotation à 8 fichiers', async () => {
    const { page } = ctx
    for (let i = 0; i < 10; i++) {
      const result = await page.evaluate(() => window.despote.createBackup())
      expect(result.success).toBe(true)
    }
    const backupFiles = fs.readdirSync(backupDir).filter((f) => f.startsWith('despote-backup-v') && f.endsWith('.json'))
    expect(backupFiles.length).toBe(8)
  })
})
