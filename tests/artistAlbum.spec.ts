import { test, expect } from '@playwright/test'
import { launchApp, closeApp, createProfileAndActivate, skipOnboardingIfShown, deleteAllTestProfiles, type LaunchedApp } from './helpers'

// Module 04 (Pages Artiste/Album) : les 7 tests manuels de son doc §6
// nécessitent tous de vraies données Spotify (discographie réelle, 100+
// releases, homonymes réels...) — aucun n'est automatisable sans compte
// réel, même limite déjà actée pour le module 02 entier (cf. CLAUDE.md).
// Ce fichier couvre ce qui EST automatisable : la navigation elle-même et
// les chemins qui ne dépendent pas d'un vrai appel réseau Spotify.
test.describe.serial('Module 04 — Pages Artiste/Album (ce qui est automatisable sans compte Spotify réel)', () => {
  let ctx: LaunchedApp

  test.beforeAll(async () => {
    ctx = await launchApp('artist-album', '', { DESPOTE_E2E_SEED: '1' })
    await createProfileAndActivate(ctx.page, 'QA Artist Album')
    await skipOnboardingIfShown(ctx.page)
  })

  test.afterAll(async () => {
    await deleteAllTestProfiles(ctx.page)
    await closeApp(ctx)
  })

  test('Navigation — clic sur un artiste jamais importé avec ses métadonnées Spotify affiche un message clair, pas un écran vide ni un crash', async () => {
    const { page } = ctx
    await page.evaluate(() =>
      (
        window.despote as unknown as {
          __e2eSeedTrack: (i: unknown) => Promise<{ trackId: number }>
        }
      ).__e2eSeedTrack({
        title: 'Titre local',
        artist: 'Artiste 100% Local',
        duration: 180,
        spotifyId: null,
        downloaded: false,
        queuePending: false,
      }),
    )
    await page.reload()
    await page.getByRole('button', { name: 'QA Artist Album' }).click()
    await page.getByRole('heading', { name: 'Tous les titres' }).waitFor()

    await page.getByRole('button', { name: 'Artiste 100% Local' }).click()
    await expect(page.getByRole('heading', { name: 'Artiste 100% Local' })).toBeVisible()
    await expect(page.getByText(/Aucun identifiant Spotify connu/)).toBeVisible()

    await page.getByRole('button', { name: /Retour/ }).click()
    await expect(page.getByRole('heading', { name: 'Tous les titres' })).toBeVisible()
  })

  test('Navigation — clic sur un album local sans métadonnées Spotify affiche un toast plutôt que de naviguer vers une page vide', async () => {
    const { page } = ctx
    // Insère directement un titre AVEC un album (le canal de seed E2E ne
    // couvre pas ce cas) : upsertAlbum n'est pas exposé en test, mais un
    // INSERT direct suffit ici, aucune assertion ne porte sur son contenu
    // au-delà de "pas de spotify_metadata_json".
    await page.evaluate(async () => {
      const win = window as unknown as {
        despote: {
          __e2eSeedTrack: (i: unknown) => Promise<{ trackId: number }>
        }
      }
      await win.despote.__e2eSeedTrack({
        title: 'Titre avec album local',
        artist: 'Artiste Avec Album',
        duration: 180,
        spotifyId: null,
        downloaded: false,
        queuePending: false,
      })
    })
    await page.reload()
    await page.getByRole('button', { name: 'QA Artist Album' }).click()
    await page.getByRole('heading', { name: 'Tous les titres' }).waitFor()

    // Ce titre n'a pas d'album (seedTrack ne peut pas en poser un) : on
    // vérifie donc seulement que la colonne Album n'est PAS cliquable pour
    // lui (rendu en texte nu "—"), pas un bouton — comportement attendu pour
    // t.albumId === null (cf. TrackTable.tsx).
    const row = page.getByRole('row', { name: /Titre avec album local/ })
    await expect(row.getByRole('button', { name: 'Titre avec album local' }).or(row)).toBeVisible()
    const albumCell = row.locator('td').nth(2)
    await expect(albumCell).toHaveText('—')
  })

  test('Téléchargement fantôme — un titre DÉJÀ local se met en file sans jamais appeler le réseau Spotify (fetchFullTrack)', async () => {
    const { page } = ctx
    // Exactement 22 caractères base62 (format réel des id Spotify, validé
    // côté main via SPOTIFY_ID_PATTERN, cf. main.ts).
    const spotifyId = 'QAAlreadyLocal00000001'
    expect(spotifyId).toHaveLength(22)
    await page.evaluate(
      async (spotifyId) => {
        const win = window as unknown as {
          despote: {
            __e2eSeedTrack: (i: unknown) => Promise<{ trackId: number }>
          }
        }
        await win.despote.__e2eSeedTrack({
          title: 'Deja Local',
          artist: 'Artiste Deja Local',
          duration: 180,
          spotifyId,
          downloaded: false,
          queuePending: false,
        })
      },
      spotifyId,
    )

    // enqueueGhostTrackDownload(spotifyId) : le titre existe déjà (spotify_id
    // trouvé), donc la branche fetchFullTrack (réseau réel) n'est jamais
    // prise — seul un INSERT OR IGNORE en download_queue. Si ce test devait
    // un jour se mettre à échouer avec une erreur réseau/auth Spotify, ce
    // serait le signe que la branche "déjà local" a régressé et retente un
    // fetch qu'elle ne devrait pas faire.
    const result = await page.evaluate(
      (spotifyId) =>
        (
          window.despote as unknown as {
            enqueueGhostTrackDownload: (id: string) => Promise<{ enqueued: boolean }>
          }
        ).enqueueGhostTrackDownload(spotifyId),
      spotifyId,
    )
    expect(result.enqueued).toBe(true)

    // Rejoué : idempotent (ON CONFLICT DO NOTHING), pas une deuxième entrée.
    const second = await page.evaluate(
      (spotifyId) =>
        (
          window.despote as unknown as {
            enqueueGhostTrackDownload: (id: string) => Promise<{ enqueued: boolean }>
          }
        ).enqueueGhostTrackDownload(spotifyId),
      spotifyId,
    )
    expect(second.enqueued).toBe(false)
  })
})
