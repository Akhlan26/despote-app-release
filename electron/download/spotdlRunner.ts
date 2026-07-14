import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'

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
// --lyrics essaie Genius puis Musixmatch (paroles à intégrer aux tags), puis
// une source synchronisée pour générer le .lrc (--generate-lrc).
// --headless : jamais de prompt interactif, on pilote ça depuis un process
// enfant sans TTY.
export async function runSpotdl(spotifyTrackUrl: string, stagingDir: string): Promise<SpotdlResult> {
  await fs.mkdir(stagingDir, { recursive: true })

  const args = [
    '-m', 'spotdl',
    'download', spotifyTrackUrl,
    '--output', path.join(stagingDir, `{title}.{output-ext}`),
    '--format', AUDIO_FORMAT,
    '--lyrics', 'genius', 'musixmatch', 'synced',
    '--generate-lrc',
    '--overwrite', 'skip',
    '--headless',
    '--log-level', 'ERROR',
  ]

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
