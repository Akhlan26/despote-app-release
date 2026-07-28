import { test, expect } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { launchApp, closeApp, createProfileAndActivate, deleteAllTestProfiles, skipOnboardingIfShown, type LaunchedApp } from './helpers'

// Automatise les tests manuels différés de 03_MODULE_SOURCES_LEGITIMES.md qui
// ne dépendent PAS d'un vrai serveur SFTP (#3, #4) ni d'un vrai NAS (#5, #7) —
// sources:create ne teste jamais la connectivité lui-même (le TOFU §3 du doc
// est une convention côté renderer, cf. sources:testSftp séparé), donc une
// source SFTP "fictive" (hôte injoignable) suffit pour #3/#4. #1/#2/#6
// restent hors de portée (vrai serveur requis), cf. tableau donné à l'utilisateur.
test.describe.serial('Module 03 — tests manuels automatisables', () => {
  let ctx: LaunchedApp

  test.beforeAll(async () => {
    ctx = await launchApp('sources-manual', '', { DESPOTE_E2E_SEED: '1' })
    await createProfileAndActivate(ctx.page, 'QA Sources Profile')
    await skipOnboardingIfShown(ctx.page)
  })

  test.afterAll(async () => {
    await deleteAllTestProfiles(ctx.page)
    await closeApp(ctx)
  })

  test('03#3/#4 — mot de passe SFTP jamais en DB, présent uniquement au Credential Manager Windows', async () => {
    const { page } = ctx
    const fakePassword = 'QA_SuperSecretPassword_shouldNeverLeak_9f3a'
    const created = await page.evaluate(
      (pwd) =>
        window.despote.createSource(
          'sftp',
          'QA Fake SFTP Source',
          { host: 'qa.invalid.example', port: 22, username: 'qauser', remotePath: '/music' },
          pwd,
          'aa:bb:cc:dd:ee:ff:00:11:22:33:44:55:66:77:88:99',
        ),
      fakePassword,
    )
    expect(created.ok).toBe(true)
    const sourceId = created.id!

    try {
      // 03#3 : DB Browser inspecterait sources.config_json à l'œil — ici on
      // lit directement via l'IPC déjà exposé (listSources), même donnée.
      const sources = await page.evaluate(() => window.despote.listSources())
      const row = sources.find((s) => s.id === sourceId)
      expect(row).toBeTruthy()
      expect(JSON.stringify(row!.config)).not.toContain(fakePassword)
      expect(JSON.stringify(row!.config)).not.toContain('password')

      // 03#4 : cmdkey /list — vraie commande Windows, pas une simulation.
      const cmdkeyOutput = execFileSync('cmdkey', ['/list'], { encoding: 'utf-8' })
      expect(cmdkeyOutput).toContain(`despote-source-${sourceId}`)
    } finally {
      // Nettoyage réel : Credential Manager n'est PAS scopé au profil de test
      // (contrairement à la DB SQLite, il est global à la session Windows) —
      // sans ce delete, l'entrée survivrait à la suppression du profil de test.
      await page.evaluate((id) => window.despote.deleteSource(id), sourceId)
    }

    const cmdkeyAfterDelete = execFileSync('cmdkey', ['/list'], { encoding: 'utf-8' })
    expect(cmdkeyAfterDelete).not.toContain(`despote-source-${sourceId}`)
  })

  test('03#5 — 50 fichiers dont 10 sans tags lisibles : tous rangés, zéro crash', async () => {
    const { page } = ctx
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'despote-qa-folder-source-'))
    const TAGGED_COUNT = 40
    const UNTAGGED_COUNT = 10

    for (let i = 0; i < TAGGED_COUNT; i++) {
      fs.writeFileSync(path.join(dir, `tagged-${i}.wav`), buildTaggedWav(`QA Tagged Title ${i}`, `QA Tagged Artist ${i}`))
    }
    for (let i = 0; i < UNTAGGED_COUNT; i++) {
      // Octets aléatoires, aucun en-tête WAV valide : parseFile() doit échouer
      // proprement (attrapé par processCandidate), pas planter le scan entier.
      fs.writeFileSync(path.join(dir, `untagged-${i}.wav`), Buffer.from([0x00, 0x01, 0x02, 0x03, 0x04, 0x05]))
    }

    const created = await page.evaluate((p) => window.despote.createSource('folder', 'QA Folder Source', { path: p }, null, null), dir)
    expect(created.ok).toBe(true)
    const sourceId = created.id!

    const result = await page.evaluate((id) => window.despote.scanSource(id), sourceId)
    expect(result.ok).toBe(true)
    expect(result.summary?.failed).toBe(0) // jamais un crash/skip par fichier, même sans tags
    expect(result.summary?.imported).toBe(TAGGED_COUNT + UNTAGGED_COUNT)

    const unknownArtistTracks = await page.evaluate(() =>
      window.despote.getTracks({ search: 'untagged-', sortBy: 'title', sortDir: 'asc' }),
    )
    // Repli attendu : titre = nom de fichier (sans extension), pas de crash.
    expect(unknownArtistTracks.length).toBe(UNTAGGED_COUNT)

    const taggedTracks = await page.evaluate(() =>
      window.despote.getTracks({ search: 'QA Tagged Title', sortBy: 'title', sortDir: 'asc' }),
    )
    expect(taggedTracks.length).toBe(TAGGED_COUNT)

    await page.evaluate((id) => window.despote.deleteSource(id), sourceId)
    fs.rmSync(dir, { recursive: true, force: true })
  })

  test('03#7 — réimporter un fichier déjà présent (même titre/artiste/durée) : importé quand même, pas sauté', async () => {
    const { page } = ctx
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'despote-qa-dup-source-'))
    const wav = buildTaggedWav('QA Dup Title', 'QA Dup Artist')
    fs.writeFileSync(path.join(dir, 'original.wav'), wav)

    const created = await page.evaluate((p) => window.despote.createSource('folder', 'QA Dup Source', { path: p }, null, null), dir)
    const sourceId = created.id!

    const first = await page.evaluate((id) => window.despote.scanSource(id), sourceId)
    expect(first.ok).toBe(true)
    expect(first.summary?.imported).toBe(1)

    const beforeCount = (await page.evaluate(() => window.despote.getTracks({ search: 'QA Dup Title', sortBy: 'title', sortDir: 'asc' }))).length
    expect(beforeCount).toBe(1)

    // Même fichier, même contenu/tags — réimporté depuis la même source (le
    // fichier original reste sur place, jamais déplacé hors du dossier source
    // par le premier scan).
    const second = await page.evaluate((id) => window.despote.scanSource(id), sourceId)
    expect(second.ok).toBe(true)
    expect(second.summary?.imported).toBe(1) // importé quand même, pas sauté silencieusement
    expect(second.summary?.likelyDuplicates).toBeGreaterThan(0)

    const afterCount = (await page.evaluate(() => window.despote.getTracks({ search: 'QA Dup Title', sortBy: 'title', sortDir: 'asc' }))).length
    expect(afterCount).toBe(2) // deux lignes distinctes, fusion = décision humaine dans Doublons

    await page.evaluate((id) => window.despote.deleteSource(id), sourceId)
    fs.rmSync(dir, { recursive: true, force: true })
  })
})

function chunk(id: string, content: Buffer): Buffer {
  const size = Buffer.alloc(4)
  size.writeUInt32LE(content.length, 0)
  const padded = content.length % 2 === 1 ? Buffer.concat([content, Buffer.from([0])]) : content
  return Buffer.concat([Buffer.from(id, 'ascii'), size, padded])
}

// WAV minimal + chunk LIST/INFO (INAM=titre, IART=artiste) — music-metadata
// lit ce format nativement, plus simple à construire à la main qu'un ID3v2
// sur un vrai MP3 tout en exerçant le même chemin de code (parseFile réussit
// vraiment, contrairement à un fichier illisible).
function buildTaggedWav(title: string, artist: string): Buffer {
  const sampleRate = 8000
  const dataBytes = Buffer.alloc(800)
  const inam = chunk('INAM', Buffer.from(title, 'ascii'))
  const iart = chunk('IART', Buffer.from(artist, 'ascii'))
  const infoContent = Buffer.concat([Buffer.from('INFO', 'ascii'), inam, iart])
  const listChunk = chunk('LIST', infoContent)
  const fmtContent = Buffer.alloc(16)
  fmtContent.writeUInt16LE(1, 0)
  fmtContent.writeUInt16LE(1, 2)
  fmtContent.writeUInt32LE(sampleRate, 4)
  fmtContent.writeUInt32LE(sampleRate, 8)
  fmtContent.writeUInt16LE(1, 12)
  fmtContent.writeUInt16LE(8, 14)
  const fmtChunk = chunk('fmt ', fmtContent)
  const dataChunk = chunk('data', dataBytes)
  const riffContent = Buffer.concat([Buffer.from('WAVE', 'ascii'), fmtChunk, listChunk, dataChunk])
  const riffSize = Buffer.alloc(4)
  riffSize.writeUInt32LE(riffContent.length, 0)
  return Buffer.concat([Buffer.from('RIFF', 'ascii'), riffSize, riffContent])
}
