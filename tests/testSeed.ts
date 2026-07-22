import fs from 'node:fs/promises'
import path from 'node:path'
import { getDb } from '../electron/db/connection'
import { getMusicRoot } from '../electron/download/downloadManager'
import { sanitizeFilename } from '../electron/download/sanitize'

// Seeding de bibliothèque pour les tests E2E (Playwright, tests/dedup.spec.ts) :
// il n'existe aucun autre moyen de faire apparaître des titres en base sans un
// vrai import Spotify (OAuth indisponible en test). Ce fichier n'est câblé sur
// aucun canal IPC ici — c'est main.ts qui décide de l'exposer, derrière la
// double garde (!app.isPackaged && DESPOTE_E2E_SEED=1) documentée là-bas.
// Toute entrée venant du renderer/IPC est validée ici (jamais de SQL libre).

export interface SeedTrackInput {
  title: string
  artist: string
  duration: number | null
  spotifyId?: string | null
  downloaded?: boolean
  queuePending?: boolean
}

function assertSeedTrackInput(v: unknown): SeedTrackInput {
  if (typeof v !== 'object' || v === null) throw new Error('SeedTrackInput invalide.')
  const o = v as Record<string, unknown>
  if (typeof o.title !== 'string' || !o.title.trim()) throw new Error('title invalide.')
  if (typeof o.artist !== 'string' || !o.artist.trim()) throw new Error('artist invalide.')
  if (o.duration !== null && typeof o.duration !== 'number') throw new Error('duration invalide.')
  if (o.spotifyId !== undefined && o.spotifyId !== null && typeof o.spotifyId !== 'string') {
    throw new Error('spotifyId invalide.')
  }
  if (o.queuePending && !o.spotifyId) throw new Error('queuePending nécessite spotifyId.')
  return {
    title: o.title,
    artist: o.artist,
    duration: (o.duration as number | null) ?? null,
    spotifyId: (o.spotifyId as string | null | undefined) ?? null,
    downloaded: Boolean(o.downloaded),
    queuePending: Boolean(o.queuePending),
  }
}

function getOrCreateArtist(artistName: string): number {
  const db = getDb()
  const existing = db.prepare('SELECT id FROM artists WHERE name = ?').get(artistName) as { id: number } | undefined
  if (existing) return existing.id
  return Number(db.prepare('INSERT INTO artists (name) VALUES (?)').run(artistName).lastInsertRowid)
}

export interface SeedTrackResult {
  trackId: number
  filePath: string | null
}

// Crée un titre synthétique (+ fichier bidon sous un dossier dédié si
// `downloaded`, pour que le test de corbeille ait un vrai fichier à envoyer
// à shell.trashItem) et, si demandé, une entrée download_queue pending.
// Renvoie filePath (pas seulement l'id) pour que le test puisse vérifier
// avec fs.existsSync que le fichier a bien disparu de cet emplacement après
// une fusion "corbeille" — l'API publique (DespoteAPI) n'expose jamais de
// chemin de fichier arbitraire, seulement ce canal de test le fait.
export async function seedTrack(raw: unknown): Promise<SeedTrackResult> {
  const input = assertSeedTrackInput(raw)
  const db = getDb()
  const artistId = getOrCreateArtist(input.artist)

  let filePath: string | null = null
  if (input.downloaded) {
    const dir = path.join(getMusicRoot(), 'E2E Fixtures')
    await fs.mkdir(dir, { recursive: true })
    filePath = path.join(dir, `${sanitizeFilename(input.title)}-${Date.now()}-${Math.random().toString(36).slice(2)}.mp3`)
    await fs.writeFile(filePath, 'fixture audio (test E2E, contenu sans importance)')
  }

  const trackId = Number(
    db
      .prepare(
        `INSERT INTO tracks (artist_id, title, duration_seconds, spotify_id, file_path)
         VALUES (@artistId, @title, @duration, @spotifyId, @filePath)`,
      )
      .run({
        artistId,
        title: input.title,
        duration: input.duration,
        spotifyId: input.spotifyId,
        filePath,
      }).lastInsertRowid,
  )

  if (input.queuePending) {
    db.prepare("INSERT INTO download_queue (spotify_track_id, status) VALUES (?, 'pending')").run(input.spotifyId)
  }

  return { trackId, filePath }
}

function assertIdArray(v: unknown): number[] {
  if (!Array.isArray(v) || !v.every((x) => typeof x === 'number' && Number.isInteger(x) && x >= 0)) {
    throw new Error('Liste de track ids invalide.')
  }
  return v
}

function assertNonEmptyString(v: unknown, label: string): string {
  if (typeof v !== 'string' || !v.trim()) throw new Error(`${label} invalide.`)
  return v
}

// Crée une playlist synthétique contenant les titres donnés, dans l'ordre
// (position croissante) — pour le test §5 #3 (fusion d'un doublon présent
// dans une playlist).
export function seedPlaylistWithTracks(rawName: unknown, rawTrackIds: unknown): number {
  const name = assertNonEmptyString(rawName, 'name')
  const trackIds = assertIdArray(rawTrackIds)
  const db = getDb()
  const playlistId = Number(db.prepare('INSERT INTO playlists (name) VALUES (?)').run(name).lastInsertRowid)
  trackIds.forEach((trackId, position) => {
    db.prepare('INSERT INTO playlist_tracks (playlist_id, track_id, position) VALUES (?, ?, ?)').run(
      playlistId,
      trackId,
      position,
    )
  })
  return playlistId
}
