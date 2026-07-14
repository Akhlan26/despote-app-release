import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { getValidAccessToken } from '../auth/spotifyAuth'

export const AUDIO_FORMAT = 'mp3'

export interface SpotdlResult {
  audioPath: string
  lyricsPath: string | null
}

// spotDL 4.5.0 (vérifié : `python -m spotdl --version`, `python -m spotdl
// download --help`, le 14/07/2026 — cf. CLAUDE.md hygiène des dépendances).
// --format mp3 plutôt que flac : la source audio (YouTube) est de toute façon
// avec pertes, un conteneur FLAC n'apporterait aucun gain réel de qualité
// pour un espace disque bien plus important — voir CLAUDE.md pour ce
// compromis explicite.
// --lyrics essaie Musixmatch en premier (base plus forte sur les paroles
// synchronisées/multilingues que Genius, qui est plus large mais orienté
// contenu anglophone annoté — pertinent vu la bibliothèque importée), puis
// Genius, puis une source synchronisée pour générer le .lrc (--generate-lrc).
// --headless : jamais de prompt interactif, on pilote ça depuis un process
// enfant sans TTY.
export async function runSpotdl(spotifyTrackUrl: string, stagingDir: string): Promise<SpotdlResult> {
  await fs.mkdir(stagingDir, { recursive: true })

  const args = [
    '-m', 'spotdl',
    'download', spotifyTrackUrl,
    '--output', path.join(stagingDir, `{title}.{output-ext}`),
    '--format', AUDIO_FORMAT,
    '--lyrics', 'musixmatch', 'genius', 'synced',
    '--generate-lrc',
    '--overwrite', 'skip',
    '--headless',
    '--log-level', 'ERROR',
  ]

  // Mesuré le 14/07/2026 : le client Spotify par défaut de spotDL (méthode
  // non-officielle "SpotipyFree", sans auth) met ~28s pour la métadonnée d'un
  // seul titre. Avec notre propre token OAuth (déjà obtenu à l'étape 2) via
  // --use-official-api, ce même appel tombe à ~8.7s — l'essentiel du temps
  // total par titre. Le token transite en argument de ligne de commande (donc
  // techniquement visible via un lister de process sur la même session
  // Windows) plutôt que via variable d'environnement, car spotDL ne
  // documente pas d'alternative ; risque jugé acceptable ici : c'est un token
  // d'accès (pas le refresh token), à durée de vie ~1h, sur une machine
  // personnelle mono-utilisateur — pas de gain réel pour un attaquant qui a
  // déjà un accès local à ce compte Windows.
  try {
    const accessToken = await getValidAccessToken()
    args.push('--use-official-api', '--auth-token', accessToken)
  } catch {
    // Pas connecté à Spotify (rare à ce stade, cf. étape 2) : on retombe sur
    // le client par défaut de spotDL, plus lent mais toujours fonctionnel.
  }

  const { stdout, stderr } = await new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn('python', args, { windowsHide: true })
    let stdout = ''
    let stderr = ''

    child.stdout.on('data', (chunk) => { stdout += chunk.toString() })
    child.stderr.on('data', (chunk) => { stderr += chunk.toString() })
    child.on('error', reject)
    child.on('close', () => resolve({ stdout, stderr }))
  })

  const files = await fs.readdir(stagingDir)
  const audioFile = files.find((f) => f.endsWith(`.${AUDIO_FORMAT}`))

  if (!audioFile) {
    const tail = (stderr || stdout).split('\n').filter(Boolean).slice(-5).join(' | ')
    throw new Error(`spotDL n'a produit aucun fichier audio : ${tail || 'raison inconnue'}`)
  }

  const lrcFile = files.find((f) => f.endsWith('.lrc'))

  return {
    audioPath: path.join(stagingDir, audioFile),
    lyricsPath: lrcFile ? path.join(stagingDir, lrcFile) : null,
  }
}
