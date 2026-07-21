import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { app } from 'electron'
import { fetchFullTrack, type FullSpotifyTrack } from '../spotify/api'
import { getDb } from '../db/connection'
import {
  classifyDownloadError,
  dropLyricsNoise,
  DownloadFailureError,
  nextRetryPass,
  COOKIES_DB_BROKEN_RE,
  type SpotdlRetryPass,
} from './downloadErrors'
import { logError } from '../lib/errorLog'

// En dev, on continue d'utiliser le `python -m spotdl` du système (inchangé,
// c'est ce que le développeur configure lui-même). Dans un export packagé, ça
// obligerait un ami non technique à installer Python + spotDL à la main avant
// de pouvoir télécharger le moindre titre — exactement ce que le wizard BYOC
// (Spotify) évite déjà pour le Client ID. À la place, on bundle l'exécutable
// autonome officiel de spotDL (PyInstaller, aucun Python requis — cf.
// scripts/fetch-spotdl.mjs et `extraResources` dans package.json) : le
// process spawné est directement le binaire, sans "python -m" devant.
function getSpotdlCommand(): { command: string; baseArgs: string[] } {
  if (app.isPackaged) {
    return { command: path.join(process.resourcesPath, 'spotdl', 'spotdl.exe'), baseArgs: [] }
  }
  return { command: 'python', baseArgs: ['-m', 'spotdl'] }
}

// Message générique de node (ex. "spawn python ENOENT") jamais montré tel
// quel à l'utilisateur : sans traduction, "no error message" était
// littéralement vrai pour quelqu'un qui ne lit pas l'anglais technique — cf.
// la demande explicite de donner de vraies informations à l'utilisateur.
function translateSpawnError(err: NodeJS.ErrnoException, command: string): Error {
  if (err.code === 'ENOENT') {
    if (command === 'python') {
      return new Error(
        "Python introuvable sur cet ordinateur. Installez Python depuis python.org (cochez « Add python.exe to PATH » pendant l'installation), puis relancez Déspote Hi-Fi.",
      )
    }
    return new Error(
      "spotDL introuvable dans l'installation de l'app — celle-ci semble incomplète ou corrompue. Réinstallez Déspote Hi-Fi.",
    )
  }
  return err
}

// Sans timeout, un spotDL/yt-dlp/ffmpeg qui se bloque (stall réseau côté
// YouTube, deadlock) gèle silencieusement un worker de téléchargement pour
// toujours : la Promise ne se résout ni ne rejette jamais, isDownloading()
// reste vrai indéfiniment, et rien ne le signale à l'utilisateur. 10 minutes
// est largement au-dessus d'un téléchargement normal (quelques dizaines de
// secondes) mais court-circuite un vrai blocage plutôt que d'attendre pour
// toujours.
const SPOTDL_TIMEOUT_MS = 10 * 60 * 1000

// Suivi des process actifs pour pouvoir les tuer explicitement à la
// fermeture de l'app (electron/main.ts, app.on('before-quit')) : sur
// Windows, un enfant non détaché n'est pas garanti d'être terminé
// automatiquement quand le process parent quitte, ce qui laisserait un
// python.exe/ffmpeg.exe zombie tourner après la fermeture de l'app.
const activeChildren = new Set<ChildProcess>()

export function killActiveSpotdlProcesses(): void {
  for (const child of activeChildren) {
    child.kill()
  }
}

// Les dernières lignes brutes de stderr de spotDL (affichées telles quelles
// dans le panneau d'échecs de l'UI) peuvent contenir un chemin absolu du
// dossier de staging (%TEMP%\...), qui inclut le nom d'utilisateur Windows.
// Remplacé par "~" avant d'atteindre le renderer — usage strictement
// personnel donc gravité faible, mais pas de raison de laisser fuiter un nom
// d'utilisateur dans un message d'erreur affiché à l'écran.
function redactHomeDir(text: string): string {
  const home = os.homedir()
  const variants = [home, home.replace(/\\/g, '/')]
  let result = text
  for (const variant of variants) {
    result = result.split(variant).join('~')
  }
  return result
}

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
  // Vérifié le 17/07/2026 en inspectant spotdl/utils/search.py::reinit_song
  // (installation locale, spotDL 4.5.0) : Song.__dataclass_fields__ inclut
  // album_id, et downloader.py déclenche un "reinit" (recréation du Song
  // depuis SES PROPRES appels réseau à l'API Spotify, via un client "libre"
  // non authentifié — spotdl/utils/spotify.py, SpotipyFree — dès que CE
  // champ (ou genres/disc_count/tracks_count/track_number/album_artist) est
  // absent. Sans lui, spotDL contournait donc silencieusement tout le
  // mécanisme du fichier .spotdl (pensé pour ÉVITER que spotDL n'appelle
  // Spotify lui-même, cf. le commentaire plus haut) et retapait l'API à
  // CHAQUE titre — la source probable des blocages déjà rencontrés. Confirmé
  // en pratique (test local) : ce même appel plante purement et simplement
  // sur spotDL 4.5.0 (KeyError 'uri'), donc ce champ manquant faisait aussi
  // échouer des téléchargements, pas seulement gaspiller un appel réseau.
  album_id: string
  duration: number
  year: number
  date: string
  track_number: number
  tracks_count: number
  song_id: string
  explicit: boolean
  publisher: string
  url: string
  // Chaîne vide plutôt que null quand Spotify ne fournit pas d'ISRC pour ce
  // titre (arrive réellement, cf. FullSpotifyTrack.external_ids.isrc
  // optionnel) : vérifié en pratique que spotDL 4.5.0 plante avec
  // "MetadataError: Failed to embed metadata to the song" en assignant un
  // tag ID3 depuis une valeur Python None sur un fichier mp3 (mutagen
  // n'accepte pas None ici, contrairement à une chaîne vide) — testé avec
  // succès dans les deux cas (présent et absent) avant ce changement.
  isrc: string
  cover_url: string | null
  copyright_text: string | null
}

// Le détail complet d'un titre (disc_number, ISRC, pochette...) ne change
// jamais une fois publié sur Spotify — on ne le récupère donc qu'une seule
// fois par titre, jamais à chaque tentative de téléchargement (cf. le
// commentaire de la colonne dans db/schema.ts). C'est ce cache qui évite de
// retaper l'API Spotify pour toute la bibliothèque à chaque relance de la
// queue, et donc l'essentiel du risque de rate-limit rencontré en pratique.
async function fetchFullTrackCached(spotifyId: string): Promise<FullSpotifyTrack> {
  const db = getDb()
  const row = db
    .prepare('SELECT spotify_metadata_json AS json FROM tracks WHERE spotify_id = ?')
    .get(spotifyId) as { json: string | null } | undefined

  if (row?.json) {
    return JSON.parse(row.json) as FullSpotifyTrack
  }

  const track = await fetchFullTrack(spotifyId)
  db.prepare('UPDATE tracks SET spotify_metadata_json = ? WHERE spotify_id = ?').run(
    JSON.stringify(track),
    spotifyId,
  )
  return track
}

async function buildSongFile(spotifyId: string): Promise<SpotdlSongFile> {
  const t = await fetchFullTrackCached(spotifyId)

  return {
    name: t.name,
    artists: t.artists.map((a) => a.name),
    artist: t.artists[0].name,
    genres: [],
    disc_number: t.disc_number,
    disc_count: 1,
    album_name: t.album.name,
    album_artist: t.album.artists[0]?.name ?? t.artists[0].name,
    album_id: t.album.id,
    duration: Math.round(t.duration_ms / 1000),
    year: Number.parseInt(t.album.release_date.slice(0, 4), 10) || 0,
    date: t.album.release_date,
    track_number: t.track_number,
    tracks_count: t.album.total_tracks,
    song_id: t.id,
    explicit: t.explicit,
    publisher: '',
    url: t.external_urls.spotify,
    isrc: t.external_ids?.isrc ?? '',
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
// outputTemplate est un CHEMIN COMPLET (déjà joint à son dossier de staging
// par l'appelant), pas juste un nom de fichier — runSpotdl (un seul titre)
// et runSpotdlBatch (plusieurs titres en un process, cf. plus bas) n'ont pas
// le même besoin : le premier nomme par {title} (lisible, un seul fichier
// possible dans son dossier dédié), le second par {track-id} (pour retrouver
// quel fichier appartient à quel titre demandé quand plusieurs partagent le
// même dossier de staging). threads : uniquement passé par runSpotdlBatch —
// omis ici (undefined) pour runSpotdl, qui garde exactement la ligne de
// commande d'avant ce changement (aucun --threads explicite, comportement
// par défaut de spotDL, un seul titre de toute façon).
async function spawnSpotdl(
  songFilePath: string,
  outputTemplate: string,
  withLyrics: boolean,
  threads?: number,
  opts: { dontFilter?: boolean; youtubeOnly?: boolean; noCookies?: boolean } = {},
): Promise<{ stdout: string; stderr: string }> {
  const { command, baseArgs } = getSpotdlCommand()
  // noCookies : le réglage navigateur peut lui-même CASSER tous les
  // téléchargements (incident du 19/07/2026, cf. le commentaire de
  // getYoutubeCookiesBrowser) — les passes de rattrapage le retirent au lieu
  // de faire aveuglément confiance au réglage stocké.
  const cookiesBrowser = opts.noCookies ? null : getYoutubeCookiesBrowser()
  const args = [
    ...baseArgs,
    'download', songFilePath,
    '--output', outputTemplate,
    '--format', AUDIO_FORMAT,
    ...(withLyrics ? ['--lyrics', 'musixmatch', 'genius', 'synced', '--generate-lrc'] : []),
    '--overwrite', 'skip',
    // youtube-music d'abord (meilleure qualité de match : vrais artistes/
    // albums indexés), youtube en repli — sans ce second provider, un titre
    // absent du catalogue YouTube Music (fréquent pour les artistes peu
    // connus) remonte "introuvable" alors qu'une vidéo existe bien sur
    // YouTube classique (repéré via error-log.json : "The Noface" trouvable
    // à la main sur YouTube, LookupError côté spotDL faute de ce fallback).
    // youtubeOnly : retry ciblé quand yt-dlp s'est vu REFUSER le
    // téléchargement du résultat YouTube Music pourtant bien matché (HTTP 403
    // constaté sur "Slipknot - Duality", 61mWefnWQOLf90gepjOCb3) — youtube
    // seul force un autre choix de vidéo que l'URL music.youtube.com bloquée.
    '--audio', ...(opts.youtubeOnly ? ['youtube'] : ['youtube-music', 'youtube']),
    '--headless',
    '--log-level', 'ERROR',
    ...(threads ? ['--threads', String(threads)] : []),
    // Dernier recours (cf. runSpotdl/runSpotdlBatch) : le filtre interne de
    // spotDL (filter_results, comparaison stricte titre/durée/artiste) rejette
    // parfois un résultat pourtant correct — ex. "The Algorithm - dynamic
    // recompilation" (5imIIivQiyz0LzysOwOU2O) : 60 résultats trouvés, 0 après
    // filtrage, alors que --dont-filter-results donne un score parfait
    // (100.0). N'est jamais le premier essai (moins précis en général), donc
    // conditionné par ce paramètre plutôt qu'activé par défaut.
    ...(opts.dontFilter ? ['--dont-filter-results'] : []),
    // --yt-dlp-args transmet une chaîne d'arguments bruts à yt-dlp (spotDL la
    // découpe lui-même via shlex, cf. providers/audio/base.py de sa source) —
    // c'est la seule façon d'atteindre --cookies-from-browser, spotDL
    // n'exposant que --cookie-file (un fichier) en natif. Réduit les
    // blocages anti-scraping YouTube (429/vérification anti-bot) en faisant
    // passer les requêtes pour celles d'une session connectée plutôt qu'un
    // script anonyme — cf. le commentaire de getYoutubeCookiesBrowser
    // ci-dessus pour ce que ça implique.
    ...(cookiesBrowser ? ['--yt-dlp-args', `--cookies-from-browser ${cookiesBrowser}`] : []),
  ]

  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true })
    activeChildren.add(child)
    let stdout = ''
    let stderr = ''
    let timedOut = false

    const timeout = setTimeout(() => {
      timedOut = true
      child.kill()
    }, SPOTDL_TIMEOUT_MS)

    child.stdout.on('data', (chunk) => { stdout += chunk.toString() })
    child.stderr.on('data', (chunk) => { stderr += chunk.toString() })
    child.on('error', (err) => {
      clearTimeout(timeout)
      activeChildren.delete(child)
      reject(translateSpawnError(err, command))
    })
    child.on('close', () => {
      clearTimeout(timeout)
      activeChildren.delete(child)
      if (timedOut) {
        reject(new Error(`spotDL n'a pas répondu dans le délai imparti (${SPOTDL_TIMEOUT_MS / 60000} min).`))
        return
      }
      resolve({ stdout, stderr })
    })
  })
}

// L'exécutable autonome bundlé ne contient PAS ffmpeg (spotDL ne le
// redistribue pas — cf. sa doc d'installation) : sans lui, chaque conversion
// audio échouerait. `--download-ffmpeg` le récupère dans le dossier de
// config propre à spotDL (géré par spotDL lui-même, jamais un chemin qu'on
// construit ici) — fait UNE SEULE fois, avant le tout premier téléchargement,
// entièrement automatique : l'utilisateur n'a rien à faire ni à savoir. En
// dev, on ne touche pas à l'installation ffmpeg du développeur (déjà gérée
// manuellement, cf. CLAUDE.md).
const FFMPEG_READY_STATE_KEY = 'spotdl_ffmpeg_ready'

function isFfmpegReady(): boolean {
  const row = getDb().prepare('SELECT value FROM app_state WHERE key = ?').get(FFMPEG_READY_STATE_KEY) as
    | { value: string }
    | undefined
  return row?.value === '1'
}

function markFfmpegReady(): void {
  getDb()
    .prepare(
      `INSERT INTO app_state (key, value) VALUES (?, '1')
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    )
    .run(FFMPEG_READY_STATE_KEY)
}

// Liste fixe (pas de texte libre) : le nom choisi finit dans les arguments
// d'un process spawné (cf. spawnSpotdl ci-dessous) — même si aucun shell
// n'interprète ces arguments (spawn() reçoit un tableau, pas une chaîne),
// revalider CÔTÉ MAIN PROCESS contre une liste connue plutôt que de faire
// confiance à la valeur stockée en base est une défense en profondeur peu
// coûteuse (même raisonnement que la validation du format de clé de
// chiffrement dans db/connection.ts). Reflète les navigateurs supportés par
// l'option --cookies-from-browser de yt-dlp (vérifié le 17/07/2026).
const SUPPORTED_COOKIE_BROWSERS = [
  'brave',
  'chrome',
  'chromium',
  'edge',
  'firefox',
  'opera',
  'vivaldi',
  'whale',
] as const

const YOUTUBE_COOKIES_BROWSER_STATE_KEY = 'youtubeCookiesBrowser'

// Lit le navigateur choisi dans Réglages (cf. son commentaire dans
// library/appState.ts) pour réduire les blocages anti-scraping YouTube (429
// / "Sign in to confirm you're not a bot", rencontré en pratique le
// 17/07/2026) : yt-dlp lit alors les cookies d'une session YouTube réelle
// depuis ce navigateur, ce qui fait ressembler les requêtes à celles d'un
// utilisateur connecté plutôt qu'un script anonyme. `null` par défaut (le
// réglage n'est jamais activé automatiquement) : lier les téléchargements à
// un vrai compte Google/YouTube est un changement de posture assez
// significatif pour rester un choix explicite de l'utilisateur, jamais un
// défaut imposé. Aucune donnée de cookie ne transite par cette fonction ni
// par l'app en général — seul le NOM du navigateur est lu ici ; les cookies
// eux-mêmes sont lus directement par le process spotDL/yt-dlp depuis le
// magasin chiffré du navigateur, au moment du téléchargement.
//
// ATTENTION (incident du 19/07/2026) : ce réglage peut produire L'INVERSE de
// son intention — avec "opera" (Opera GX installé), --cookies-from-browser
// faisait échouer CHAQUE téléchargement yt-dlp (AudioProviderError sur toutes
// les URLs), reproduit en CLI avec l'exe bundlé et disparu sans le flag. Les
// passes de rattrapage retirent donc les cookies dès qu'un échec provider
// survient (opts.noCookies, cf. runSpotdl/runSpotdlBatch) plutôt que de faire
// confiance aveuglément à la valeur stockée.
//
// Kill-switch de session : dès que yt-dlp signale une base de cookies
// introuvable (COOKIES_DB_BROKEN_RE — un réglage qui ne PEUT PAS marcher,
// pas un blocage passager), plus aucune passe de la session n'utilise les
// cookies. Sans ça, chaque lot repayerait une première passe condamnée
// d'avance. Journalisé une seule fois ; un redémarrage de l'app redonne sa
// chance au réglage (si l'utilisateur l'a corrigé entre-temps).
let cookiesBrokenThisSession = false

function markCookiesBrokenSession(): void {
  if (cookiesBrokenThisSession) return
  cookiesBrokenThisSession = true
  logError(
    'handled',
    new Error(
      "[download:cookies] Le navigateur choisi dans Réglages ne peut pas fournir ses cookies YouTube (base introuvable — Opera GX n'est pas supporté par l'option « opera »). Cookies désactivés pour cette session, téléchargements retentés sans. Corrige ou désactive le réglage navigateur dans Réglages.",
    ),
  )
}

function getYoutubeCookiesBrowser(): string | null {
  if (cookiesBrokenThisSession) return null
  const row = getDb().prepare('SELECT value FROM app_state WHERE key = ?').get(YOUTUBE_COOKIES_BROWSER_STATE_KEY) as
    | { value: string }
    | undefined
  const value = row?.value
  if (!value) return null
  return (SUPPORTED_COOKIE_BROWSERS as readonly string[]).includes(value) ? value : null
}

// Dédoublonné via une promesse partagée (même raisonnement que
// refreshInFlight dans spotifyAuth.ts) : CONCURRENT_DOWNLOADS=3 workers
// peuvent tous atteindre ce point en même temps au tout premier lancement,
// sans ça on lancerait 3 téléchargements de ffmpeg en parallèle pour rien.
let ffmpegReadyPromise: Promise<void> | null = null

async function ensureFfmpegReady(): Promise<void> {
  if (!app.isPackaged) return
  if (isFfmpegReady()) return

  if (!ffmpegReadyPromise) {
    ffmpegReadyPromise = (async () => {
      const { command } = getSpotdlCommand()
      await new Promise<void>((resolve, reject) => {
        const child = spawn(command, ['--download-ffmpeg'], { windowsHide: true })
        activeChildren.add(child)
        let stderr = ''
        const timeout = setTimeout(() => {
          child.kill()
          reject(new Error("Téléchargement de ffmpeg trop long — vérifiez votre connexion et relancez l'app."))
        }, SPOTDL_TIMEOUT_MS)

        // spotDL demande une confirmation interactive ("Do you want to
        // overwrite it? (y/N)") si ffmpeg est déjà présent — jamais le cas au
        // tout premier lancement, mais arrive si ffmpeg était déjà installé
        // par ailleurs sur la machine, ou après un run précédent. Sans
        // réponse sur stdin, ce process (sans TTY) reçoit un EOF immédiat et
        // PLANTE (traceback Python) plutôt que d'attendre — vérifié en
        // pratique. "n" (ne pas écraser) traite un ffmpeg déjà là comme un
        // succès, ce qui est exactement le comportement voulu ; si aucun
        // prompt n'apparaît (premier téléchargement, rien à écraser), cette
        // réponse reste simplement non lue, sans effet.
        child.stdin.write('n\n')
        child.stdin.end()

        child.stderr.on('data', (chunk) => { stderr += chunk.toString() })
        child.on('error', (err) => {
          clearTimeout(timeout)
          activeChildren.delete(child)
          reject(translateSpawnError(err, command))
        })
        child.on('close', (code) => {
          clearTimeout(timeout)
          activeChildren.delete(child)
          if (code !== 0) {
            reject(new Error(`Échec du téléchargement de ffmpeg : ${redactHomeDir(stderr.trim()) || 'raison inconnue'}`))
            return
          }
          resolve()
        })
      })
      markFfmpegReady()
    })().finally(() => {
      ffmpegReadyPromise = null
    })
  }

  return ffmpegReadyPromise
}

export async function runSpotdl(spotifyId: string, stagingDir: string): Promise<SpotdlResult> {
  await ensureFfmpegReady()
  await fs.mkdir(stagingDir, { recursive: true })

  const song = await buildSongFile(spotifyId)
  const songFilePath = path.join(stagingDir, 'track.spotdl')
  await fs.writeFile(songFilePath, JSON.stringify([song]))

  const outputTemplate = path.join(stagingDir, `{title}.{output-ext}`)

  // Retries pilotés par la CAUSE de l'échec précédent (classifyDownloadError —
  // la même classification qui produit les messages utilisateur, une seule
  // source de vérité) au lieu de l'ancienne échelle fixe qui traitait "aucun
  // fichier audio produit" comme une panne unique :
  // - introuvable (LookupError) → --dont-filter-results : le filtre interne de
  //   spotDL rejette parfois un résultat pourtant correct (cf. spawnSpotdl) ;
  //   retenter sans paroles n'y changerait rien ;
  // - téléchargement refusé (403 yt-dlp APRÈS un matching réussi) → youtube
  //   seul, pour forcer un autre choix de vidéo que le résultat YouTube Music
  //   bloqué (cf. spawnSpotdl) ;
  // - tout le reste (fournisseur de paroles en panne qui fait planter spotDL
  //   avant même l'écriture de l'audio, cause inconnue) → sans paroles, comme
  //   avant : les paroles sont un bonus, jamais une condition pour la musique.
  // Pas de retry "cookies" dédié : le navigateur choisi dans Réglages est déjà
  // appliqué à CHAQUE passe par spawnSpotdl quand l'utilisateur l'a activé.
  // Le Set écarte une configuration déjà tentée (ex. toujours introuvable même
  // sans filtre → inutile d'insister) : 3 passes maximum, comme avant.
  const passTails: string[] = []
  const tried = new Set<string>()
  // Cookies évalués UNE fois par titre : la table de décision (nextRetryPass,
  // vérifiée par downloadErrors.test.ts) rend leur retrait « collant » via le
  // champ noCookies des passes — cf. l'incident du 19/07/2026 documenté sur
  // getYoutubeCookiesBrowser. Snapshot avant la boucle : si le kill-switch se
  // déclenche pendant ce titre, les clés de dédoublonnage des passes restent
  // cohérentes.
  const cookiesConfigured = getYoutubeCookiesBrowser() !== null
  let pass: SpotdlRetryPass = { withLyrics: true }
  let files: string[] = []
  let audioFile: string | undefined

  for (;;) {
    tried.add(JSON.stringify(pass))
    const { stdout, stderr } = await spawnSpotdl(songFilePath, outputTemplate, pass.withLyrics, undefined, pass)
    files = await fs.readdir(stagingDir)
    audioFile = files.find((f) => f.endsWith(`.${AUDIO_FORMAT}`))
    if (audioFile) break

    const output = stderr || stdout
    // Base de cookies navigateur introuvable (Opera GX…) : kill-switch de
    // session, et le résumé de CETTE passe est écarté — ses erreurs ne
    // racontent que le réglage cassé (déjà journalisé une fois), pas le
    // titre ; les passes suivantes, propres, donneront la vraie cause.
    const cookiesPoisoned = COOKIES_DB_BROKEN_RE.test(output)
    if (cookiesPoisoned) markCookiesBrokenSession()

    // Résumé par passe (étiqueté) plutôt que le stderr de la seule dernière
    // passe : la cause la plus parlante (ex. le 403 de la 1re passe) survit
    // dans le message final même si la dernière passe échoue autrement, et
    // classifyDownloadError côté appelant la retrouve par priorité. Bruit
    // paroles écarté du résumé (dropLyricsNoise) — jamais la cause principale.
    if (!cookiesPoisoned) {
      const label = [
        pass.dontFilter ? 'sans filtre' : pass.youtubeOnly ? 'youtube seul' : pass.withLyrics ? 'essai normal' : 'sans paroles',
        pass.noCookies ? 'sans cookies' : '',
      ].filter(Boolean).join(', ')
      const tail = dropLyricsNoise(output).split('\n').filter(Boolean).slice(-3).join(' | ')
      if (tail) passTails.push(`[${label}] ${tail}`)
    }

    if (tried.size >= 4) break
    const next = nextRetryPass(classifyDownloadError(output).code, pass, cookiesConfigured)
    if (tried.has(JSON.stringify(next))) break
    pass = next
  }

  if (!audioFile) {
    // Classifie le résumé de TOUTES les passes, pas la seule dernière : le 403
    // de la 1re passe prime (par priorité de pattern) sur le LookupError d'une
    // passe de retry ultérieure — c'est la vraie cause pour l'utilisateur.
    throw new DownloadFailureError(redactHomeDir(passTails.join(' || ')))
  }

  const lrcFile = files.find((f) => f.endsWith('.lrc'))

  return {
    audioPath: path.join(stagingDir, audioFile),
    lyricsPath: lrcFile ? path.join(stagingDir, lrcFile) : null,
  }
}

// Télécharge PLUSIEURS titres en UN SEUL process spotDL, au lieu d'un process
// par titre — utilisée uniquement par la file d'attente principale
// (downloadManager.ts::processQueue), jamais par downloadTrackToLibrary (un
// seul titre à la fois, menu déroulant "Télécharger ce titre") ni par le
// téléchargement de playlist (playlistDownload.ts), qui continuent d'utiliser
// runSpotdl ci-dessus tel quel — ces deux flux restent inchangés.
//
// Gain : l'exécutable spotDL packagé (PyInstaller onefile) coûte plusieurs
// secondes de démarrage (auto-extraction + boot Python) À CHAQUE lancement,
// entièrement indépendant du temps de téléchargement réel. Sur une
// bibliothèque de centaines de titres, ce coût payé une fois PAR TITRE
// dominait le temps total. Un seul process pour tout un lot l'amortit sur
// `spotifyIds.length` titres au lieu d'un seul.
//
// Nommage par {track-id} (song_id, vérifié valide via `spotdl download
// --help` le 17/07/2026 — cf. CLAUDE.md hygiène des dépendances) plutôt que
// {title} : plusieurs titres du même lot partagent le même dossier de
// staging, il faut donc pouvoir retrouver quel fichier appartient à quel
// titre demandé sans dépendre d'un titre affiché (qui peut être ambigu ou
// dupliqué entre deux titres du lot).
//
// Résilience vérifiée en pratique (test local, 17/07/2026) : un titre en
// échec total dans un lot (contenu introuvable...) ne fait PAS échouer les
// autres titres du même lot ni le process dans son ensemble (code de sortie
// 0 malgré l'échec partiel) — chaque titre manquant après coup est traité
// comme un échec individuel par l'appelant, exactement comme aujourd'hui
// pour un titre téléchargé seul.
export interface SpotdlBatchResult {
  results: Map<string, SpotdlResult>
  // stderr concaténé de toutes les passes, brut (non attribué à une piste
  // précise — spotDL traite tout le lot dans un seul process, ses logs de
  // plusieurs titres s'entremêlent). Sert à classifier "pourquoi" pour les
  // titres manquants (cf. classifyDownloadError, downloadManager.ts) : mieux
  // qu'aucun contexte, mais approximatif sur un lot où plusieurs titres
  // manquants auraient des causes différentes (QUEUE_BATCH_SIZE=4, rare).
  stderr: string
}

export async function runSpotdlBatch(
  spotifyIds: string[],
  stagingDir: string,
  threads: number,
): Promise<SpotdlBatchResult> {
  await ensureFfmpegReady()
  await fs.mkdir(stagingDir, { recursive: true })

  // Snapshot AVANT la 1re passe : si le kill-switch cookies se déclenche
  // pendant ce lot, il faut quand même savoir que la 1re passe les a utilisés
  // (condition du rattrapage sans cookies ci-dessous).
  const cookiesUsedFirstPass = getYoutubeCookiesBrowser() !== null

  async function collectResults(ids: string[]): Promise<Map<string, SpotdlResult>> {
    const files = await fs.readdir(stagingDir)
    const results = new Map<string, SpotdlResult>()
    for (const spotifyId of ids) {
      const audioName = `${spotifyId}.${AUDIO_FORMAT}`
      if (!files.includes(audioName)) continue
      const lrcName = `${spotifyId}.lrc`
      results.set(spotifyId, {
        audioPath: path.join(stagingDir, audioName),
        lyricsPath: files.includes(lrcName) ? path.join(stagingDir, lrcName) : null,
      })
    }
    return results
  }

  async function runPass(
    ids: string[],
    withLyrics: boolean,
    opts?: { dontFilter?: boolean; youtubeOnly?: boolean; noCookies?: boolean },
  ): Promise<string> {
    const songs = await Promise.all(ids.map((id) => buildSongFile(id)))
    const songFilePath = path.join(stagingDir, `batch-${withLyrics ? 'lyrics' : 'no-lyrics'}.spotdl`)
    await fs.writeFile(songFilePath, JSON.stringify(songs))
    const { stdout, stderr } = await spawnSpotdl(
      songFilePath,
      path.join(stagingDir, '{track-id}.{output-ext}'),
      withLyrics,
      threads,
      opts,
    )
    return stderr || stdout
  }

  let stderr = await runPass(spotifyIds, true)
  const results = await collectResults(spotifyIds)

  const missingIds = spotifyIds.filter((id) => !results.has(id))
  if (missingIds.length > 0) {
    const providerFailure = () => {
      const { code } = classifyDownloadError(stderr)
      return code === 'youtube-blocked' || code === 'youtube-download-failed'
    }

    // Rattrapage PRIORITAIRE — incident du 19/07/2026 : navigateur activé
    // dans Réglages → l'option --cookies-from-browser faisait échouer CHAQUE
    // téléchargement yt-dlp du lot (base de cookies Opera GX introuvable,
    // reproduit à l'identique en CLI avec cookies, disparaît sans). Échec
    // provider + cookies utilisés → même passe SANS cookies, et toutes les
    // passes de rattrapage suivantes s'en passent aussi. Sans ce filet, un
    // réglage censé aider tuait la queue entière.
    let noCookies: true | undefined
    if (cookiesUsedFirstPass && (COOKIES_DB_BROKEN_RE.test(stderr) || providerFailure())) {
      noCookies = true
      if (COOKIES_DB_BROKEN_RE.test(stderr)) {
        markCookiesBrokenSession()
        // Repart d'un stderr vide : les erreurs de la passe empoisonnée ne
        // racontent que le réglage cassé (déjà journalisé une fois par le
        // kill-switch) — les garder ferait classer chaque titre encore
        // manquant sur cette pollution plutôt que sur sa vraie cause vue
        // dans les passes propres.
        stderr = ''
      }
      stderr += await runPass(missingIds, true, { noCookies })
      const noCookiesResults = await collectResults(missingIds)
      for (const [id, result] of noCookiesResults) results.set(id, result)
    }

    // Même filet que runSpotdl (titre unique) ci-dessus : un fournisseur de
    // paroles en panne fait planter la commande pour CE titre avant même que
    // l'audio soit écrit — on ne retente sans paroles que les titres du lot
    // encore manquants (la plupart a déjà réussi), jamais tout le lot.
    const lyricsCrashIds = missingIds.filter((id) => !results.has(id))
    if (lyricsCrashIds.length > 0) {
      stderr += await runPass(lyricsCrashIds, false, { noCookies })
      const retryResults = await collectResults(lyricsCrashIds)
      for (const [id, result] of retryResults) results.set(id, result)
    }

    // Même filet que runSpotdl (titre unique) : certains IDs restent absents
    // non pas faute de résultat YouTube, mais parce que le filtre interne de
    // spotDL les rejette à tort — dernier essai sans filtre, paroles
    // restaurées (le filtrage est indépendant des paroles).
    const stillMissingIds = lyricsCrashIds.filter((id) => !results.has(id))
    if (stillMissingIds.length > 0) {
      stderr += await runPass(stillMissingIds, true, { dontFilter: true, noCookies })
      const secondRetryResults = await collectResults(stillMissingIds)
      for (const [id, result] of secondRetryResults) results.set(id, result)
    }

    // Même retry ciblé que runSpotdl : si le stderr accumulé du lot montre un
    // REFUS de téléchargement yt-dlp (403, "YT-DLP download error"… — le titre
    // était matché, c'est la vidéo YouTube Music choisie qui est bloquée), une
    // dernière passe en youtube seul force un autre choix de vidéo. Conditionné
    // à cette classification pour ne pas payer une passe de plus quand les IDs
    // manquants sont simplement introuvables.
    const blockedIds = stillMissingIds.filter((id) => !results.has(id))
    if (blockedIds.length > 0 && providerFailure()) {
      stderr += await runPass(blockedIds, true, { youtubeOnly: true, noCookies })
      const thirdRetryResults = await collectResults(blockedIds)
      for (const [id, result] of thirdRetryResults) results.set(id, result)
    }
  }

  return { results, stderr }
}
