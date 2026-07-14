import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fetchFullTrack } from '../spotify/api'

export const AUDIO_FORMAT = 'mp3'

export interface SpotdlResult {
  audioPath: string
  lyricsPath: string | null
}

// spotDL peut charger les métadonnées d'un titre depuis un fichier .spotdl
// (JSON) au lieu d'interroger l'API Spotify lui-même — vérifié dans son code
// source (spotdl/utils/search.py: `request.endswith(".spotdl")` ->
// `Song.from_dict(json.load(...))`, aucun appel réseau Spotify dans cette
// branche). On construit ce fichier nous-mêmes à partir d'un appel Spotify
// qu'on fait de notre côté (header Authorization, jamais argv).
//
// Comparé à passer notre token via `--auth-token` (option testée avant
// celle-ci) : même vitesse ou plus rapide (mesuré ~28s -> ~8-10s pour la
// métadonnée), et cette fois le token Spotify ne transite JAMAIS vers le
// process spotDL — donc aucune exposition via la ligne de commande, même
// théorique. Contrepartie assumée : on dépend du format JSON interne du
// fichier .spotdl (non documenté comme API publique stable, contrairement à
// --auth-token) — si spotDL change ce schéma dans une future version, le
// symptôme sera un échec explicite (TypeError propagée), pas un
// comportement silencieux dangereux.
interface SpotdlSongFile {
  name: string
  artists: string[]
  artist: string
  genres: string[]
  disc_number: number
  disc_count: number
  album_name: string
  album_artist: string
  duration: number
  year: number
  date: string
  track_number: number
  tracks_count: number
  song_id: string
  explicit: boolean
  publisher: string
  url: string
  isrc: string | null
  cover_url: string | null
  copyright_text: string | null
}

async function buildSongFile(spotifyId: string): Promise<SpotdlSongFile> {
  const t = await fetchFullTrack(spotifyId)

  return {
    name: t.name,
    artists: t.artists.map((a) => a.name),
    artist: t.artists[0].name,
    genres: [],
    disc_number: t.disc_number,
    disc_count: 1,
    album_name: t.album.name,
    album_artist: t.album.artists[0]?.name ?? t.artists[0].name,
    duration: Math.round(t.duration_ms / 1000),
    year: Number.parseInt(t.album.release_date.slice(0, 4), 10) || 0,
    date: t.album.release_date,
    track_number: t.track_number,
    tracks_count: t.album.total_tracks,
    song_id: t.id,
    explicit: t.explicit,
    publisher: '',
    url: t.external_urls.spotify,
    isrc: t.external_ids?.isrc ?? null,
    cover_url: t.album.images?.[0]?.url ?? null,
    copyright_text: null,
  }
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
export async function runSpotdl(spotifyId: string, stagingDir: string): Promise<SpotdlResult> {
  await fs.mkdir(stagingDir, { recursive: true })

  const song = await buildSongFile(spotifyId)
  const songFilePath = path.join(stagingDir, 'track.spotdl')
  await fs.writeFile(songFilePath, JSON.stringify([song]))

  const args = [
    '-m', 'spotdl',
    'download', songFilePath,
    '--output', path.join(stagingDir, `{title}.{output-ext}`),
    '--format', AUDIO_FORMAT,
    '--lyrics', 'musixmatch', 'genius', 'synced',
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
