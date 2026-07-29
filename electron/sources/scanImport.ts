import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { randomUUID } from 'node:crypto'
import { parseFile } from 'music-metadata'
import type Database from 'better-sqlite3-multiple-ciphers'
import { getDb } from '../db/connection'
import { getActiveProfile } from '../profiles/activeProfile'
import { getMusicRoot } from '../download/musicRoot'
import { sanitizeFilename } from '../../plugins/external/download/sanitize'
import { moveFile } from '../../plugins/external/download/atomicMove'
import { upsertArtist, upsertAlbum } from '../../plugins/external/import'
import { findDuplicates } from '../library/dedup'
import { logError } from '../lib/errorLog'
import { getSource, getSourceCredential, setLastScanAt, type SftpConfig } from './sourceStore'
import { listFolderAudioFiles } from './folderConnector'
import { withSftpSession, listSftpAudioFiles, downloadSftpFile, HostKeyMismatchError } from './sftpConnector'

export { HostKeyMismatchError }

export interface ScanProgress {
  processed: number
  total: number
  current: string
}

export interface ScanSummary {
  imported: number
  failed: number
  // Comptées après coup parmi les titres tout juste importés (cf. runScan) —
  // jamais bloquant, juste un signal pour aller vérifier l'onglet Doublons.
  likelyDuplicates: number
}

// %TEMP%, scopé par profil (même raisonnement que getStagingRoot() de
// download/downloadManager.ts, cf. son audit du 17/07/2026) : sur une session
// Windows partagée entre plusieurs profils, un Profil B ne doit jamais
// pouvoir parcourir %TEMP% pendant qu'un Profil A y a un fichier audio en
// transit. Nettoyé par le prochain scan de ce profil, jamais lu comme source
// de vérité.
function stagingDir(): string {
  return path.join(os.tmpdir(), 'despote-hifi-source-staging', getActiveProfile().id)
}

// Unifie les deux types de source (folder/sftp) derrière un seul chemin de
// traitement (processCandidate) : label sert à la fois d'identifiant affiché
// en progression et de repli de titre/extension si les tags sont illisibles.
interface Candidate {
  label: string
  readInto(localStagingPath: string): Promise<void>
}

async function resolveDestPath(db: Database.Database, dir: string, fileBase: string, ext: string): Promise<string> {
  // Suffixe " (2)", " (3)"... déterministe, jamais d'écrasement (§4 du doc)
  // — vérifié en DB (identité de nos propres pistes) ET sur le disque (un
  // fichier qui traînerait là sans être suivi en DB ne doit pas non plus
  // être écrasé). Traitement séquentiel (pas de workers concurrents pour ce
  // module, contrairement aux téléchargements) : pas besoin d'une réservation
  // en mémoire, chaque itération voit déjà le résultat de la précédente.
  for (let n = 1; ; n++) {
    const candidateBase = n === 1 ? fileBase : `${fileBase} (${n})`
    const candidate = path.join(dir, `${candidateBase}${ext}`)
    if (db.prepare('SELECT 1 FROM tracks WHERE file_path = ?').get(candidate)) continue
    const existsOnDisk = await fs.access(candidate).then(
      () => true,
      () => false,
    )
    if (existsOnDisk) continue
    return candidate
  }
}

// Un fichier déjà présent (même titre/artiste/durée qu'une piste existante)
// est importé quand même, jamais sauté silencieusement (test manuel #7 du
// doc) : la fusion reste une décision humaine, prise après coup dans l'onglet
// Doublons — cf. runScan/likelyDuplicates plus bas. Écart volontaire vs §2 du
// doc, qui décrivait un blocage "avant insertion" : le mécanisme de revue du
// module 01 est déjà un scan a posteriori de toute la bibliothèque (jamais
// une file persistée), donc un titre inséré normalement y est de toute façon
// détecté au prochain rendu de cet onglet — dupliquer cette détection ICI
// aurait été de la logique redondante pour un gain de comportement nul.
async function processCandidate(
  db: Database.Database,
  musicRoot: string,
  candidate: Candidate,
): Promise<{ ok: true; trackId: number } | { ok: false; error: string }> {
  await fs.mkdir(stagingDir(), { recursive: true })
  const stagingPath = path.join(stagingDir(), `${randomUUID()}${path.extname(candidate.label)}`)

  try {
    await candidate.readInto(stagingPath)

    // Tags illisibles/absents (fichier corrompu, format exotique) : import
    // quand même sous "Artiste inconnu"/"Album inconnu", jamais un crash ni
    // un skip silencieux (§4 du doc, "Tags pourris ou absents") — ces deux
    // libellés SONT le drapeau "à corriger", pas de colonne dédiée : déjà
    // visible tel quel dans la bibliothèque, même convention que
    // import.ts pour un artiste externe manquant.
    let title = path.basename(candidate.label, path.extname(candidate.label))
    let artist = 'Artiste inconnu'
    let album = 'Album inconnu'
    let duration: number | null = null
    let isrc: string | null = null
    try {
      const metadata = await parseFile(stagingPath, { skipCovers: true })
      title = metadata.common.title?.trim() || title
      artist = metadata.common.artist?.trim() || metadata.common.artists?.[0]?.trim() || artist
      album = metadata.common.album?.trim() || album
      duration = metadata.format.duration ? Math.round(metadata.format.duration) : null
      isrc = metadata.common.isrc?.[0] ?? null
    } catch {
      // Repli déjà en place ci-dessus.
    }

    const finalDir = path.join(musicRoot, sanitizeFilename(artist), sanitizeFilename(album))
    await fs.mkdir(finalDir, { recursive: true })
    const finalPath = await resolveDestPath(db, finalDir, sanitizeFilename(title), path.extname(stagingPath))

    await moveFile(stagingPath, finalPath)

    const artistId = upsertArtist(db, artist)
    const albumId = upsertAlbum(db, artistId, album)
    db.prepare(
      `INSERT INTO tracks (album_id, artist_id, title, duration_seconds, file_path, external_metadata_json)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(albumId, artistId, title, duration, finalPath, isrc ? JSON.stringify({ isrc }) : null)
    const trackId = (db.prepare('SELECT id FROM tracks WHERE file_path = ?').get(finalPath) as { id: number }).id

    return { ok: true, trackId }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logError('handled', new Error(`[sources:import] ${candidate.label} :: ${message}`))
    await fs.rm(stagingPath, { force: true })
    return { ok: false, error: message }
  }
}

// ponytail: traitement séquentiel (un candidat à la fois), pas de workers
// concurrents comme CONCURRENT_DOWNLOADS (downloadManager.ts) — plus simple
// (pas besoin d'une réservation de chemin en mémoire, cf. resolveDestPath) et
// suffisant pour un usage perso, mais lent sur un très gros volume (doc §4,
// "10 000 pistes"). Paralléliser si un import réel s'avère trop lent en
// pratique, pas par anticipation.
async function runScan(
  db: Database.Database,
  musicRoot: string,
  candidates: Candidate[],
  sourceId: number,
  onProgress: (p: ScanProgress) => void,
): Promise<ScanSummary> {
  let imported = 0
  let failed = 0
  const newIds = new Set<number>()

  for (let i = 0; i < candidates.length; i++) {
    onProgress({ processed: i, total: candidates.length, current: candidates[i].label })
    const result = await processCandidate(db, musicRoot, candidates[i])
    if (result.ok) {
      imported++
      newIds.add(result.trackId)
    } else {
      failed++
    }
  }
  onProgress({ processed: candidates.length, total: candidates.length, current: '' })

  setLastScanAt(sourceId)

  const likelyDuplicates = findDuplicates().filter(
    (p) => p.band === 'likely' && (newIds.has(p.a.id) || newIds.has(p.b.id)),
  ).length

  return { imported, failed, likelyDuplicates }
}

export async function scanSource(sourceId: number, onProgress: (p: ScanProgress) => void): Promise<ScanSummary> {
  const source = getSource(sourceId)
  if (!source) throw new Error('Source introuvable.')

  const db = getDb()
  const musicRoot = getMusicRoot()

  if (source.type === 'folder') {
    const files = await listFolderAudioFiles((source.config as { path: string }).path)
    const candidates: Candidate[] = files.map((f) => ({
      label: f.absolutePath,
      readInto: (staging) => fs.copyFile(f.absolutePath, staging),
    }))
    return runScan(db, musicRoot, candidates, sourceId, onProgress)
  }

  const config = source.config as SftpConfig
  const password = getSourceCredential(sourceId)
  if (!password) throw new Error('Identifiants SFTP introuvables au trousseau — recrée la source.')
  if (!source.hostKeyFingerprint) throw new Error("Empreinte de l'hôte non validée — recrée la source.")

  return withSftpSession(config, password, source.hostKeyFingerprint, async (client) => {
    const files = await listSftpAudioFiles(client, config.remotePath)
    const candidates: Candidate[] = files.map((f) => ({
      label: f.remotePath,
      readInto: (staging) => downloadSftpFile(client, f.remotePath, staging),
    }))
    return runScan(db, musicRoot, candidates, sourceId, onProgress)
  })
}
