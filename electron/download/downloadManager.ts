import { app } from 'electron'
import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3-multiple-ciphers'
import { getDb } from '../db/connection'
import { runSpotdl, runSpotdlBatch, AUDIO_FORMAT, type SpotdlResult } from './spotdlRunner'
import { sanitizeFilename } from './sanitize'
import { moveFile } from './atomicMove'
import { SpotifyRateLimitedError } from '../spotify/api'
import { getActiveProfile, isSwitchingProfile } from '../profiles/activeProfile'
import { LEGACY_PROFILE_ID } from '../profiles/profileStore'
import { classifyDownloadError, dropLyricsNoise, DownloadFailureError } from './downloadErrors'
import { logError } from '../lib/errorLog'
import { redactHomeDir } from '../lib/redact'

// Exportée : réutilisée telle quelle par playlistDownload.ts, pour que le
// téléchargement de playlist ait la même résilience (retries) que la queue
// principale plutôt qu'une version au rabais.
//
// Pas de coupe-circuit sur les échecs consécutifs : un titre qui échoue
// (paroles en panne, vidéo source indisponible...) ne doit jamais empêcher le
// reste de la queue de continuer, même en rafale — l'utilisateur gère les
// échecs après coup via le panneau dédié (getFailedTracks/retryFailedTracks),
// pas en voyant tout le téléchargement s'arrêter au milieu.
export const MAX_ATTEMPTS = 3

// Plusieurs téléchargements à la fois : le temps par titre est dominé par de
// l'attente réseau (YouTube, paroles), pas du calcul — le paralléliser réduit
// le temps total sans rien changer à la sécurité (chaque titre a déjà son
// propre dossier de staging isolé, cf. spotdlRunner.ts). 3 à la fois est un
// compromis : assez pour accélérer nettement, pas assez pour se faire
// throttle/bannir par YouTube comme le ferait un scraping massif en parallèle.
//
// Réutilisée telle quelle par playlistDownload.ts (son propre pool de
// workers, un titre par worker via downloadTrackToLibrary) ET par
// QUEUE_BATCH_THREADS ci-dessous (nombre de threads internes à spotDL pour
// chaque LOT de la file principale) : dans les deux cas, c'est la même
// limite de concurrence réseau vis-à-vis de YouTube qu'on cherche à
// respecter, seul le mécanisme diffère (plusieurs process mono-titre vs un
// process multi-titres multi-thread).
export const CONCURRENT_DOWNLOADS = 3

// Nombre de titres regroupés dans un seul process spotDL pour la file
// d'attente PRINCIPALE (processQueue ci-dessous) — jamais utilisé par
// downloadTrackToLibrary (téléchargement d'un seul titre depuis le menu) ni
// par playlistDownload.ts (téléchargement d'une playlist entière), qui
// restent inchangés et continuent de lancer un process spotDL par titre.
// Voir le commentaire de runSpotdlBatch (spotdlRunner.ts) pour le
// raisonnement complet du gain (amortir le coût de démarrage du process
// packagé sur plusieurs titres). 4 est un compromis délibérément modeste :
// assez pour amortir significativement ce coût sur un gros import, assez
// petit pour que la file "en cours de lecture" (téléchargement prioritaire
// d'un titre qu'on s'apprête à écouter, cf. enqueueAndPrioritize) n'attende
// jamais plus que la fin d'un lot de 4 avant d'être servie — un lot plus
// gros accélérerait encore un peu plus les gros imports, mais au prix d'une
// attente plus longue pour ce cas précis.
export const QUEUE_BATCH_SIZE = 4

// Threads internes à spotDL pour paralléliser le téléchargement À L'INTÉRIEUR
// d'un même lot — calé sur CONCURRENT_DOWNLOADS (l'ancien nombre de process
// concurrents avant l'introduction du traitement par lot) pour garder
// exactement le même niveau de concurrence réseau vis-à-vis de YouTube que
// ce qui était déjà en place, plutôt que d'en changer à l'occasion de ce
// refactor.
export const QUEUE_BATCH_THREADS = CONCURRENT_DOWNLOADS

export interface DownloadProgress {
  trackId: number
  title: string
  artist: string
  status: 'downloading' | 'completed' | 'failed'
  error?: string
  remaining: number
}

export interface QueueSummary {
  pending: number
  failed: number
  totalTracks: number
  downloadedTracks: number
}

// Profil "legacy" (migré depuis une installation mono-profil, cf.
// profileStore.ts) : garde l'ancien chemin fixe, sans sous-dossier — bouger
// une bibliothèque déjà téléchargée (potentiellement des dizaines de Go)
// serait risqué (coupure en plein déplacement, chemin déjà ouvert dans
// l'Explorateur...) pour un gain nul. Les nouveaux profils obtiennent
// chacun leur propre sous-dossier, pour ne jamais mélanger leurs
// bibliothèques respectives sur le disque.
//
// Ce sous-dossier n'est jamais supprimé automatiquement, y compris quand le
// profil lui-même est supprimé (cf. profileStore.ts::deleteProfile) :
// supprimer des fichiers audio déjà téléchargés sans confirmation explicite
// et dédiée n'est jamais un comportement de cette app.
export function getMusicRoot(): string {
  const profile = getActiveProfile()
  if (profile.id === LEGACY_PROFILE_ID) {
    return path.join(app.getPath('music'), 'Despote Hi-Fi')
  }
  return path.join(app.getPath('music'), 'Despote Hi-Fi', `${sanitizeFilename(profile.name)}-${profile.id.slice(0, 6)}`)
}

// Scopé par profil (contrairement à avant l'audit du 17/07/2026, qui
// renvoyait un chemin fixe partagé par tous les profils) : sur une session
// Windows partagée entre plusieurs personnes — exactement le scénario du
// multi-profil, cf. CLAUDE.md — %TEMP% est commun à tout le compte Windows,
// pas à un profil de l'app. Sans ce scoping, le Profil B pouvait parcourir
// %TEMP%\despote-hifi-staging pendant un téléchargement du Profil A et y
// voir titre/artiste/ISRC en clair (le .spotdl) ainsi que l'audio partiel.
// Pas de cas particulier pour le profil legacy (contrairement à
// getMusicRoot()) : rien ici ne doit rester stable d'une session à l'autre,
// le staging est par nature éphémère (nettoyé à chaque démarrage par
// resetStaleDownloads), donc aucune compatibilité à préserver.
export function getStagingRoot(): string {
  return path.join(app.getPath('temp'), 'despote-hifi-staging', getActiveProfile().id)
}

// Un seul traitement de queue à la fois (protège contre un double-clic sur
// "Démarrer" qui lancerait deux boucles concurrentes sur la même base).
let isProcessing = false
let stopRequested = false

export function requestStop(): void {
  stopRequested = true
}

export function isDownloading(): boolean {
  return isProcessing
}

// À appeler lors d'un changement de profil (cf. profiles:switchProfile dans
// main.ts), UNIQUEMENT une fois isDownloading() redevenu false (la queue a
// vraiment fini de s'arrêter, pas juste "demandé" via requestStop) :
// stopRequested à true resterait sinon bloqué pour le profil suivant, qui ne
// pourrait plus jamais démarrer le moindre téléchargement. priorityTrackIds
// contient des ids Spotify qui n'ont aucun sens pour un autre profil (chaque
// profil a sa propre bibliothèque), à vider pareil.
export function resetQueueState(): void {
  stopRequested = false
  priorityTrackIds.clear()
}

// À appeler une fois au démarrage de l'app : toute ligne encore "downloading"
// vient d'un crash/coupure pendant un téléchargement précédent (test CLAUDE.md
// #7). On la remet en pending pour qu'elle soit retentée, et on nettoie le
// dossier de staging correspondant (fichier potentiellement à moitié écrit).
export async function resetStaleDownloads(): Promise<void> {
  const db = getDb()
  const stale = db
    .prepare("SELECT spotify_track_id FROM download_queue WHERE status = 'downloading'")
    .all() as { spotify_track_id: string }[]

  db.prepare("UPDATE download_queue SET status = 'pending' WHERE status = 'downloading'").run()

  for (const { spotify_track_id: spotifyId } of stale) {
    // .catch : un dossier verrouillé (antivirus/ffmpeg encore accroché,
    // cf. downloadTrackToLibrary plus bas pour le même risque documenté) ne
    // doit pas faire échouer resetStaleDownloads pour tous les autres titres
    // — la ligne SQL est déjà repassée à 'pending' juste au-dessus, un
    // dossier de staging orphelin non nettoyé ici sera simplement écrasé au
    // prochain essai de téléchargement de ce titre.
    await fs.rm(path.join(getStagingRoot(), spotifyId), { recursive: true, force: true }).catch(() => {})
  }

  // Dossiers de LOT orphelins (cf. downloadBatch plus bas) : un crash pendant
  // le traitement d'un lot de la file principale laisse son dossier de
  // staging partagé (batch-<uuid>, PAS un dossier par spotify_track_id)
  // derrière lui — jamais nettoyé par la boucle ci-dessus, qui ne connaît que
  // le staging par titre unique (runSpotdl). Cette fonction ne tourne qu'au
  // lancement de l'app (ou à l'activation d'un profil) : aucun lot ne peut
  // être authentiquement "en cours" à ce moment-là, donc tout dossier
  // batch-* trouvé ici est par définition orphelin d'un crash précédent.
  try {
    const entries = await fs.readdir(getStagingRoot())
    for (const entry of entries) {
      if (entry.startsWith('batch-')) {
        await fs.rm(path.join(getStagingRoot(), entry), { recursive: true, force: true })
      }
    }
  } catch {
    // Dossier de staging pas encore créé (tout premier lancement, ou aucun
    // téléchargement n'a jamais eu lieu pour ce profil) : rien à nettoyer.
  }
}

// Exclut les titres ignorés (ignored_downloads) : sans ça, ré-importer/sync
// la bibliothèque Spotify (qui ne touche jamais à cette table, cf. son
// commentaire dans migrations.ts) puis remettre en file les titres non
// téléchargés remettrait tout seul un titre qu'on vient d'ignorer.
export function enqueuePendingTracks(): number {
  const db = getDb()
  const result = db
    .prepare(
      `INSERT INTO download_queue (spotify_track_id)
       SELECT spotify_id FROM tracks
       WHERE file_path IS NULL AND spotify_id IS NOT NULL
         AND spotify_id NOT IN (SELECT spotify_id FROM ignored_downloads)
       ON CONFLICT(spotify_track_id) DO NOTHING`,
    )
    .run()
  return result.changes
}

// Priorité en mémoire (pas en base : purement une préférence d'ordre de
// traitement, pas un état à faire persister) pour les titres à venir dans le
// contexte de lecture actuel (étape 10 — "télécharger en fond ce qu'on
// s'apprête à écouter"). claimNextTrack() les sert avant le reste de la
// queue FIFO, sans jamais les faire sauter la file d'un autre worker
// (retirés du set dès qu'ils sont réclamés, cf. claimNextTrack).
const priorityTrackIds = new Set<string>()

export function getSpotifyIdsForTracks(trackIds: number[]): string[] {
  if (trackIds.length === 0) return []
  const db = getDb()
  const placeholders = trackIds.map(() => '?').join(',')
  const rows = db
    .prepare(`SELECT spotify_id AS spotifyId FROM tracks WHERE id IN (${placeholders}) AND spotify_id IS NOT NULL`)
    .all(...trackIds) as { spotifyId: string }[]
  return rows.map((r) => r.spotifyId)
}

// N'ajoute (et ne priorise) que les titres pas déjà téléchargés — inutile de
// prioriser un titre déjà présent en bibliothèque.
export function enqueueAndPrioritize(spotifyIds: string[]): number {
  if (spotifyIds.length === 0) return 0
  const db = getDb()
  const placeholders = spotifyIds.map(() => '?').join(',')
  const undownloaded = db
    .prepare(`SELECT spotify_id AS spotifyId FROM tracks WHERE spotify_id IN (${placeholders}) AND file_path IS NULL`)
    .all(...spotifyIds) as { spotifyId: string }[]

  const insert = db.prepare(
    'INSERT INTO download_queue (spotify_track_id) VALUES (?) ON CONFLICT(spotify_track_id) DO NOTHING',
  )
  for (const { spotifyId } of undownloaded) {
    insert.run(spotifyId)
    priorityTrackIds.add(spotifyId)
  }
  return undownloaded.length
}

// Remet à zéro les titres définitivement échoués : ils repartent pour
// MAX_ATTEMPTS tentatives fraîches (sans ça, un seul nouvel échec les
// renverrait direct en "failed" puisque `attempts` resterait à son maximum).
export function retryFailedTracks(): number {
  const db = getDb()
  const result = db
    .prepare("UPDATE download_queue SET status = 'pending', attempts = 0, last_error = NULL WHERE status = 'failed'")
    .run()
  return result.changes
}

export interface FailedTrackInfo {
  spotifyId: string
  title: string
  artist: string
  error: string
}

export function getFailedTracks(): FailedTrackInfo[] {
  const db = getDb()
  return db
    .prepare(
      `SELECT q.spotify_track_id AS spotifyId, t.title AS title, a.name AS artist, q.last_error AS error
       FROM download_queue q
       JOIN tracks t ON t.spotify_id = q.spotify_track_id
       JOIN artists a ON a.id = t.artist_id
       WHERE q.status = 'failed'
       ORDER BY q.id`,
    )
    .all() as FailedTrackInfo[]
}

// Retente UN SEUL titre en échec (bouton par ligne, panneau "Échecs") — même
// remise à zéro des tentatives que retryFailedTracks (action groupée), sans
// toucher au reste de la queue.
export function retryFailedTrack(spotifyId: string): void {
  const db = getDb()
  db.prepare(
    "UPDATE download_queue SET status = 'pending', attempts = 0, last_error = NULL WHERE spotify_track_id = ? AND status = 'failed'",
  ).run(spotifyId)
}

// Ignore définitivement un titre en échec : retiré de la queue tout de suite
// (disparaît du panneau) ET consigné dans ignored_downloads pour qu'un futur
// enqueuePendingTracks (y compris après un ré-import/sync Spotify) ne le
// remette jamais en attente tout seul. Transaction : les deux écritures
// doivent réussir ensemble, sinon un titre pourrait disparaître du panneau
// sans être réellement ignoré (ou l'inverse).
export function ignoreFailedTrack(spotifyId: string): void {
  const db = getDb()
  db.transaction(() => {
    db.prepare('INSERT INTO ignored_downloads (spotify_id) VALUES (?) ON CONFLICT(spotify_id) DO NOTHING').run(
      spotifyId,
    )
    db.prepare('DELETE FROM download_queue WHERE spotify_track_id = ?').run(spotifyId)
  })()
}

export function getQueueSummary(): QueueSummary {
  const db = getDb()
  const pending = (
    db.prepare("SELECT count(*) AS c FROM download_queue WHERE status IN ('pending', 'downloading')").get() as {
      c: number
    }
  ).c
  const failed = (
    db.prepare("SELECT count(*) AS c FROM download_queue WHERE status = 'failed'").get() as { c: number }
  ).c
  const totalTracks = (db.prepare('SELECT count(*) AS c FROM tracks').get() as { c: number }).c
  const downloadedTracks = (
    db.prepare('SELECT count(*) AS c FROM tracks WHERE file_path IS NOT NULL').get() as { c: number }
  ).c

  return { pending, failed, totalTracks, downloadedTracks }
}

export interface TrackToDownload {
  trackId: number
  spotifyId: string
  title: string
  artistName: string
  albumTitle: string | null
}

// Chemins audio finaux réservés dans CE process (workers concurrents de
// downloadPlaylist, cf. CONCURRENT_DOWNLOADS dans playlistDownload.ts) : deux
// titres avec des spotify_id différents peuvent produire exactement le même
// artiste + album + titre (reprise/remaster réimporté sous un nouvel id,
// single et compilation partageant les mêmes métadonnées...). file_path est
// UNIQUE en base (schema.ts) — sans ce garde-fou, le second titre finalisé en
// même temps que le premier écraserait D'ABORD silencieusement le fichier
// audio du premier (moveFile fait un fs.rename, qui remplace la destination
// sans avertissement), puis échouerait ENSUITE sur la contrainte UNIQUE en
// base, laissant le premier titre pointer vers un fichier qui contient
// désormais la mauvaise chanson. resolveFinalAudioPath (ci-dessous) vérifie
// donc AVANT tout déplacement — ce Set couvre la concurrence intra-process,
// la requête sur `tracks` couvre les titres déjà en bibliothèque depuis une
// session précédente — et ajoute un suffixe " (2)", " (3)"... si besoin.
const reservedAudioPaths = new Set<string>()

function resolveFinalAudioPath(
  db: Database.Database,
  trackId: number,
  finalDir: string,
  fileBase: string,
): string {
  for (let n = 1; ; n++) {
    const candidateBase = n === 1 ? fileBase : `${fileBase} (${n})`
    const candidate = path.join(finalDir, `${candidateBase}.${AUDIO_FORMAT}`)
    if (reservedAudioPaths.has(candidate)) continue
    const takenByAnotherTrack = db
      .prepare('SELECT 1 FROM tracks WHERE file_path = ? AND id != ?')
      .get(candidate, trackId)
    if (takenByAnotherTrack) continue
    reservedAudioPaths.add(candidate)
    return candidate
  }
}

// Déplace le résultat spotDL (audio + paroles éventuelles) vers Artiste/
// Album/Titre.mp3 et met à jour tracks.file_path/lyrics_path — extrait de
// downloadTrackToLibrary (ci-dessous) pour être réutilisé tel quel par
// downloadBatch (processQueue, plus bas) : le téléchargement lui-même diffère
// (runSpotdl pour un titre, runSpotdlBatch pour un lot), mais "que faire du
// résultat une fois qu'on l'a" est identique dans les deux cas. Pur
// déplacement de code, aucun changement de comportement pour
// downloadTrackToLibrary.
async function finalizeTrackFiles(track: TrackToDownload, spotdlResult: SpotdlResult): Promise<void> {
  const db = getDb()
  const { audioPath, lyricsPath } = spotdlResult

  const artistDir = sanitizeFilename(track.artistName)
  const albumDir = sanitizeFilename(track.albumTitle ?? 'Titres divers')
  const fileBase = sanitizeFilename(track.title)
  const finalDir = path.join(getMusicRoot(), artistDir, albumDir)
  await fs.mkdir(finalDir, { recursive: true })

  const finalAudioPath = resolveFinalAudioPath(db, track.trackId, finalDir, fileBase)
  try {
    await moveFile(audioPath, finalAudioPath)

    // Un échec du déplacement des paroles (verrou antivirus, EXDEV...) ne
    // doit jamais faire échouer tout le titre — l'audio est déjà en place à
    // ce stade. Même logique que le repli sans paroles de spotdlRunner.ts :
    // les paroles sont un bonus, jamais une condition de réussite.
    let finalLyricsPath: string | null = null
    if (lyricsPath) {
      // Même base que finalAudioPath (suffixe de désambiguïsation compris,
      // cf. resolveFinalAudioPath) pour que les deux fichiers restent
      // appariés — path.extname reste correct même si AUDIO_FORMAT change.
      const candidateLyricsPath =
        finalAudioPath.slice(0, -path.extname(finalAudioPath).length) + '.lrc'
      try {
        await moveFile(lyricsPath, candidateLyricsPath)
        finalLyricsPath = candidateLyricsPath
      } catch {
        finalLyricsPath = null
      }
    }

    db.prepare('UPDATE tracks SET file_path = ?, lyrics_path = ? WHERE id = ?').run(
      finalAudioPath,
      finalLyricsPath,
      track.trackId,
    )
  } finally {
    // Libère la réservation qu'il y ait eu succès (la ligne DB fait
    // désormais foi pour les prochains appels) ou échec (un retry doit
    // pouvoir retenter le même chemin plutôt que de s'incrémenter pour rien).
    reservedAudioPaths.delete(finalAudioPath)
  }
}

// Cœur du téléchargement D'UN SEUL TITRE, réutilisé par downloadSingleTrack
// (menu déroulant "Télécharger ce titre") et par le téléchargement de
// playlist (electron/download/playlistDownload.ts) : télécharge, place le
// fichier dans Artiste/Album/Titre.mp3, met à jour tracks.file_path/
// lyrics_path. Ne touche pas à download_queue — c'est aux appelants de gérer
// leur propre suivi (queue partagée ou liste de playlist). Signature et
// comportement INCHANGÉS par le passage au traitement par lot de la file
// principale (cf. downloadBatch plus bas, qui n'appelle jamais cette
// fonction) : ces deux flux continuent de lancer un process spotDL par titre.
export async function downloadTrackToLibrary(track: TrackToDownload): Promise<void> {
  const stagingDir = path.join(getStagingRoot(), track.spotifyId)

  try {
    const result = await runSpotdl(track.spotifyId, stagingDir)
    await finalizeTrackFiles(track, result)
  } finally {
    // Nettoyage du staging protégé : sur Windows, l'antivirus (ou un handle
    // ffmpeg pas encore relâché) peut tenir un verrou sur le .mp3 fraîchement
    // écrit et faire échouer ce rm avec EBUSY. À ce stade l'audio est DÉJÀ
    // déplacé en bibliothèque et la base à jour — laisser cette erreur remonter
    // ferait compter comme "échec" (attempt consommé) un titre pourtant
    // téléchargé avec succès, en plus de produire un rejet non géré dans le
    // main process. On avale donc l'erreur : au pire un dossier temporaire
    // orphelin reste, nettoyé au prochain resetStaleDownloads()/redémarrage.
    await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {})
  }
}

export interface SingleDownloadResult {
  success: boolean
  error?: string
}

// Téléchargement immédiat d'UN SEUL titre (menu déroulant TrackMenu,
// "Télécharger ce titre") — volontairement distinct de enqueueAndPrioritize
// (utilisée par le lookahead de lecture, étape 10) : celle-ci ne fait que
// prioriser un titre DANS la queue partagée (download_queue) puis relance
// processQueue() sur TOUTE la queue si elle n'était pas déjà en cours — donc
// si download_queue contenait encore des centaines de titres en attente (une
// playlist ou "Titres likés" téléchargée puis mise en pause), cliquer
// "Télécharger" sur un seul titre relançait tout ce backlog en parallèle. Ici
// on télécharge directement le titre visé via downloadTrackToLibrary, sans
// jamais toucher à isProcessing/processQueue/priorityTrackIds — ça peut
// tourner en parallèle d'un téléchargement de queue déjà en cours sans
// interférence (dossier de staging isolé par spotifyId, cf. downloadTrackToLibrary).
export async function downloadSingleTrack(
  trackId: number,
  onProgress: (progress: DownloadProgress) => void,
): Promise<SingleDownloadResult> {
  const db = getDb()
  const row = db
    .prepare(
      `SELECT t.id AS trackId, t.spotify_id AS spotifyId, t.title AS title,
              a.name AS artistName, al.title AS albumTitle
       FROM tracks t
       JOIN artists a ON a.id = t.artist_id
       LEFT JOIN albums al ON al.id = t.album_id
       WHERE t.id = ? AND t.file_path IS NULL`,
    )
    .get(trackId) as
    | { trackId: number; spotifyId: string | null; title: string; artistName: string; albumTitle: string | null }
    | undefined

  // Déjà téléchargé, ou titre sans correspondance Spotify (jamais le cas en
  // pratique après import, mais pas une erreur pour l'utilisateur) : rien à faire.
  if (!row || !row.spotifyId) return { success: true }

  // La queue partagée a déjà réclamé ce titre pile à cet instant (rare) :
  // éviter un second spotDL concurrent sur le même dossier de staging
  // (path.join(getStagingRoot(), spotifyId), commun aux deux chemins).
  const alreadyClaimed = db
    .prepare("SELECT 1 FROM download_queue WHERE spotify_track_id = ? AND status = 'downloading'")
    .get(row.spotifyId)
  if (alreadyClaimed) return { success: true }

  const track: TrackToDownload = {
    trackId: row.trackId,
    spotifyId: row.spotifyId,
    title: row.title,
    artistName: row.artistName,
    albumTitle: row.albumTitle,
  }

  onProgress({ trackId: track.trackId, title: track.title, artist: track.artistName, status: 'downloading', remaining: 0 })

  try {
    await downloadTrackToLibrary(track)
    // Retire une éventuelle entrée encore "pending" pour ce titre dans la
    // queue partagée : sans ça, un futur démarrage de la queue le
    // retélécharge inutilement alors qu'il est déjà en bibliothèque.
    db.prepare('DELETE FROM download_queue WHERE spotify_track_id = ?').run(row.spotifyId)
    onProgress({ trackId: track.trackId, title: track.title, artist: track.artistName, status: 'completed', remaining: 0 })
    return { success: true }
  } catch (err) {
    // DownloadFailureError (spotdlRunner) porte déjà code + message
    // utilisateur + détail technique — pas de re-classification depuis un
    // message potentiellement tronqué ; les autres erreurs gardent l'ancien
    // chemin (classification par pattern sur le message).
    const raw =
      err instanceof DownloadFailureError
        ? err.technicalDetails || err.userMessage
        : err instanceof Error
          ? err.message
          : String(err)
    const classified =
      err instanceof DownloadFailureError
        ? { code: err.code, message: err.userMessage }
        : classifyDownloadError(raw)
    logError('handled', new Error(`[download:${classified.code}] ${track.artistName} — ${track.title} :: ${raw}`))
    onProgress({
      trackId: track.trackId,
      title: track.title,
      artist: track.artistName,
      status: 'failed',
      error: classified.message,
      remaining: 0,
    })
    return { success: false, error: classified.message }
  }
}

interface QueuedTrack extends TrackToDownload {
  queueId: number
  attempts: number
}

// Lit ET marque "downloading" en deux appels synchrones consécutifs, sans
// `await` entre les deux : Node étant mono-thread, aucun autre worker ne peut
// s'intercaler entre la lecture et l'écriture, donc deux workers concurrents
// ne peuvent jamais réclamer la même ligne malgré l'absence de verrou explicite.
const QUEUED_TRACK_SELECT = `
  SELECT
    q.id AS queueId, q.attempts AS attempts,
    t.id AS trackId, t.spotify_id AS spotifyId, t.title AS title,
    a.name AS artistName, al.title AS albumTitle
  FROM download_queue q
  JOIN tracks t ON t.spotify_id = q.spotify_track_id
  JOIN artists a ON a.id = t.artist_id
  LEFT JOIN albums al ON al.id = t.album_id
  WHERE q.status = 'pending'
`

function claimNextTrack(db: Database.Database): QueuedTrack | undefined {
  let next: QueuedTrack | undefined

  if (priorityTrackIds.size > 0) {
    const ids = [...priorityTrackIds]
    const placeholders = ids.map(() => '?').join(',')
    next = db
      .prepare(`${QUEUED_TRACK_SELECT} AND q.spotify_track_id IN (${placeholders}) ORDER BY q.id LIMIT 1`)
      .get(...ids) as QueuedTrack | undefined
  }

  if (!next) {
    next = db.prepare(`${QUEUED_TRACK_SELECT} ORDER BY q.id LIMIT 1`).get() as QueuedTrack | undefined
  }

  if (next) {
    priorityTrackIds.delete(next.spotifyId)
    db.prepare("UPDATE download_queue SET status = 'downloading' WHERE id = ?").run(next.queueId)
  }

  return next
}

// Réclame jusqu'à batchSize titres d'un coup (priorité d'abord, puis FIFO,
// cf. claimNextTrack) pour processQueue ci-dessous — jamais utilisée par
// downloadSingleTrack ni playlistDownload.ts, qui réclament toujours un seul
// titre à la fois via claimNextTrack directement, inchangés.
function claimNextBatch(db: Database.Database, batchSize: number): QueuedTrack[] {
  const batch: QueuedTrack[] = []
  for (let i = 0; i < batchSize; i++) {
    const next = claimNextTrack(db)
    if (!next) break
    batch.push(next)
  }
  return batch
}

// 'error' : échec inattendu AVANT ou EN DEHORS du traitement d'un titre
// précis (bug, DB corrompue...). Sans ce cas, processQueue() rejetait sa
// promesse : comme startQueueProcessing()
// (main.ts) ne l'attrape jamais, ça produisait un rejet de promesse non géré
// dans le main process — aucun événement 'download:finished' n'était émis,
// donc rien ne s'affichait côté UI (ni erreur, ni "terminé") : le
// téléchargement semblait juste ne jamais démarrer.
export type StopReason = 'empty' | 'stopped' | 'rate-limited' | 'error'
export interface ProcessQueueResult {
  reason: StopReason
  retryAfterSeconds?: number
  message?: string
}

// Marque un titre du lot en échec pour CETTE tentative — même logique
// d'usure des tentatives (MAX_ATTEMPTS) que l'ancien traitement titre par
// titre : reste 'pending' (retenté au prochain passage) tant que le nombre
// d'essais n'est pas épuisé, bascule en 'failed' (panneau dédié côté UI)
// sinon.
function markBatchTrackFailed(
  db: Database.Database,
  track: QueuedTrack,
  rawMessage: string,
  onProgress: (progress: DownloadProgress) => void,
  remaining: number,
): void {
  const attempts = track.attempts + 1
  const status = attempts >= MAX_ATTEMPTS ? 'failed' : 'pending'
  const classified = classifyDownloadError(rawMessage)
  db.prepare('UPDATE download_queue SET status = ?, attempts = ?, last_error = ? WHERE id = ?').run(
    status,
    attempts,
    classified.message,
    track.queueId,
  )
  // Seulement à l'échec définitif (attempts épuisés) : sinon chaque tentative
  // retentée (status 'pending') spammerait le journal pour un titre qui finit
  // par réussir au essai suivant.
  if (status === 'failed') {
    logError('handled', new Error(`[download:${classified.code}] ${track.artistName} — ${track.title} :: ${rawMessage}`))
  }
  onProgress({
    trackId: track.trackId,
    title: track.title,
    artist: track.artistName,
    status: 'failed',
    error: classified.message,
    remaining,
  })
}

interface BatchOutcome {
  rateLimited?: SpotifyRateLimitedError
}

// Traite un lot déjà réclamé (claimNextBatch) : un seul process spotDL pour
// tout le lot (cf. runSpotdlBatch, spotdlRunner.ts) au lieu d'un process par
// titre — voir QUEUE_BATCH_SIZE ci-dessus pour le raisonnement complet du
// gain. Un SpotifyRateLimitedError (levée en construisant la liste des
// titres du lot, cf. fetchFullTrackCached dans spotdlRunner.ts, ou par
// runSpotdlBatch lui-même) n'est pas un échec du lot — systémique, donc tout
// le lot repart 'pending' sans consommer de tentative, même traitement que
// l'ancien code pour un titre unique. Un échec du process spotDL en lui-même
// (spawn, timeout...) touche tout le lot : chaque titre consomme une
// tentative, comme s'il avait individuellement échoué — jamais de rejet qui
// remonterait jusqu'à processQueue (cf. son commentaire sur le filet 'error').
async function downloadBatch(
  db: Database.Database,
  batch: QueuedTrack[],
  onProgress: (progress: DownloadProgress) => void,
): Promise<BatchOutcome> {
  const remainingBefore = (
    db.prepare("SELECT count(*) AS c FROM download_queue WHERE status IN ('pending', 'downloading')").get() as {
      c: number
    }
  ).c

  // spotDL ne rapporte pas de progression titre par titre À L'INTÉRIEUR d'un
  // même process (cf. runSpotdlBatch) : tout le lot passe "en cours" d'un
  // coup ici, puis "terminé"/"échoué" un par un une fois le lot fini plus
  // bas — contrepartie assumée du gain de vitesse (granularité de progression
  // par lot plutôt que par titre pendant le téléchargement lui-même).
  for (const track of batch) {
    onProgress({
      trackId: track.trackId,
      title: track.title,
      artist: track.artistName,
      status: 'downloading',
      remaining: remainingBefore,
    })
  }

  const stagingDir = path.join(getStagingRoot(), `batch-${randomUUID()}`)
  let results: Map<string, SpotdlResult>
  let batchStderr = ''
  try {
    ;({ results, stderr: batchStderr } = await runSpotdlBatch(
      batch.map((t) => t.spotifyId),
      stagingDir,
      QUEUE_BATCH_THREADS,
    ))
  } catch (err) {
    await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {})

    if (err instanceof SpotifyRateLimitedError) {
      const ids = batch.map((t) => t.queueId)
      db.prepare(
        `UPDATE download_queue SET status = 'pending' WHERE id IN (${ids.map(() => '?').join(',')})`,
      ).run(...ids)
      return { rateLimited: err }
    }

    const message = err instanceof Error ? err.message : String(err)
    let remaining = remainingBefore
    for (const track of batch) {
      remaining -= 1
      markBatchTrackFailed(db, track, message, onProgress, remaining)
    }
    return {}
  }

  let remaining = remainingBefore
  for (const track of batch) {
    remaining -= 1
    const result = results.get(track.spotifyId)

    if (!result) {
      // Bruit "paroles" écarté AVANT la troncature : sans ça, des timeouts
      // Megalobiz en fin de stderr remplissaient les 500 derniers caractères
      // et masquaient la vraie erreur audio (403 yt-dlp…) survenue plus haut —
      // classifyDownloadError (markBatchTrackFailed) classait alors le titre
      // sur la mauvaise cause.
      const detail = redactHomeDir(dropLyricsNoise(batchStderr).trim())
      const raw = detail
        ? `spotDL n'a produit aucun fichier audio pour ce titre. Détail du lot : ${detail.slice(-500)}`
        : "spotDL n'a produit aucun fichier audio pour ce titre."
      markBatchTrackFailed(db, track, raw, onProgress, remaining)
      continue
    }

    try {
      await finalizeTrackFiles(track, result)
      db.prepare('DELETE FROM download_queue WHERE id = ?').run(track.queueId)
      onProgress({
        trackId: track.trackId,
        title: track.title,
        artist: track.artistName,
        status: 'completed',
        remaining,
      })
    } catch (err) {
      markBatchTrackFailed(
        db,
        track,
        err instanceof Error ? err.message : String(err),
        onProgress,
        remaining,
      )
    }
  }

  // Nettoyage APRÈS avoir déplacé tous les fichiers du lot vers la
  // bibliothèque (finalizeTrackFiles ci-dessus) — même raisonnement que
  // downloadTrackToLibrary : avale l'erreur (verrou antivirus Windows...),
  // au pire un dossier orphelin nettoyé au prochain resetStaleDownloads().
  await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {})

  return {}
}

// Traite la file d'attente PAR LOTS de QUEUE_BATCH_SIZE (un seul process
// spotDL par lot, cf. downloadBatch) au lieu d'un pool de CONCURRENT_DOWNLOADS
// workers traitant chacun un titre à la fois — voir le commentaire de
// QUEUE_BATCH_SIZE pour le raisonnement complet. Lots traités SÉQUENTIELLEMENT
// (jamais deux lots en parallèle) : la concurrence réseau reste portée par
// QUEUE_BATCH_THREADS À L'INTÉRIEUR de chaque lot, pas par plusieurs lots
// simultanés — revenir à un total plus agressif que l'ancien
// CONCURRENT_DOWNLOADS n'est pas le but de ce changement (cf. le risque de
// throttling/bannissement déjà documenté).
export async function processQueue(
  onProgress: (progress: DownloadProgress) => void,
): Promise<ProcessQueueResult> {
  // isSwitchingProfile() : refuse de démarrer tant qu'un changement de profil
  // est en cours (cf. profiles:switchProfile dans main.ts) — trouvé lors de
  // l'audit du 17/07/2026 : sans ce garde-fou, ce démarrage réinitialise
  // stopRequested juste en dessous, ce qui pouvait annuler l'arrêt déjà
  // demandé par un switch en cours et risquer une écriture sur la connexion
  // DB en train de se fermer.
  if (isProcessing || isSwitchingProfile()) return { reason: 'stopped' }
  isProcessing = true
  stopRequested = false

  const db = getDb()
  let rateLimitedBy: SpotifyRateLimitedError | null = null

  // processQueue() ne doit JAMAIS rejeter sa promesse : c'est ce qui garantit
  // que 'download:finished' est toujours émis côté main.ts, donc que l'UI
  // affiche toujours quelque chose plutôt que de rester bloquée en silence
  // (cf. commentaire de StopReason 'error' ci-dessus). Un titre "normal" en
  // échec ne remonte jamais jusqu'ici (déjà géré dans downloadBatch) — ce
  // filet couvre une erreur vraiment inattendue (bug, DB corrompue...).
  try {
    for (;;) {
      if (stopRequested) break

      const batch = claimNextBatch(db, QUEUE_BATCH_SIZE)
      if (batch.length === 0) break

      const outcome = await downloadBatch(db, batch, onProgress)
      if (outcome.rateLimited) {
        rateLimitedBy = outcome.rateLimited
        break
      }
    }
  } catch (err) {
    return { reason: 'error', message: err instanceof Error ? err.message : String(err) }
  } finally {
    isProcessing = false
  }

  if (stopRequested) return { reason: 'stopped' }
  if (rateLimitedBy) return { reason: 'rate-limited', retryAfterSeconds: rateLimitedBy.retryAfterSeconds }
  return { reason: 'empty' }
}
