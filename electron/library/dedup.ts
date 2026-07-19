import { getDb } from '../db/connection'
import { findDuplicateCandidates, type DedupBand, type DedupTrack } from './dedupEngine.ts'

// Un côté d'une paire candidate, tel qu'affiché dans la file de revue. Titre,
// artiste et album sont BRUTS (jamais les versions normalisées du moteur) :
// c'est justement ce que l'humain compare pour trancher un faux ami Live/
// Remaster que la normalisation a rendus identiques (doc §2/§4).
export interface DedupSide {
  id: number
  title: string
  artist: string
  album: string | null
  duration: number | null
  downloaded: boolean
  // Chemin du fichier audio, pour la pré-écoute 30 s via despote-media (doc §2).
  // Même exposition que LibraryTrack.filePath (getTracks) : ce n'est PAS un
  // chemin ACCEPTÉ du renderer (interdit par doc §3), c'est un chemin RENVOYÉ
  // pour lecture, re-validé isWithinRoot par le protocole à chaque requête.
  filePath: string | null
}

export interface DedupCandidate {
  a: DedupSide
  b: DedupSide
  score: number
  band: DedupBand
}

interface TrackRow {
  id: number
  title: string
  artist: string
  album: string | null
  duration: number | null
  filePath: string | null
}

// Détecte les paires candidates de toute la bibliothèque, refus déjà retirés.
// Lecture seule : ne modifie rien, ne fusionne rien (doc §1). La fusion et le
// refus sont des actions séparées, déclenchées explicitement depuis l'UI.
export function findDuplicates(): DedupCandidate[] {
  const db = getDb()
  const rows = db
    .prepare(
      `SELECT t.id AS id, t.title AS title, a.name AS artist, al.title AS album,
              t.duration_seconds AS duration, t.file_path AS filePath
       FROM tracks t
       JOIN artists a ON a.id = t.artist_id
       LEFT JOIN albums al ON al.id = t.album_id`,
    )
    .all() as TrackRow[]

  const engineInput: DedupTrack[] = rows.map((r) => ({
    id: r.id,
    title: r.title,
    artist: r.artist,
    duration: r.duration,
  }))

  // Refus mémorisés : clés "a:b" avec a<b, exactement l'ordre canonique que le
  // moteur produit — la comparaison est donc directe, sans re-tri.
  const dismissed = new Set(
    (db.prepare('SELECT track_a, track_b FROM dedup_dismissals').all() as { track_a: number; track_b: number }[]).map(
      (d) => `${d.track_a}:${d.track_b}`,
    ),
  )

  const byId = new Map(rows.map((r) => [r.id, r]))
  const side = (r: TrackRow): DedupSide => ({
    id: r.id,
    title: r.title,
    artist: r.artist,
    album: r.album,
    duration: r.duration,
    downloaded: r.filePath !== null,
    filePath: r.filePath,
  })

  return findDuplicateCandidates(engineInput)
    .filter((p) => !dismissed.has(`${p.a}:${p.b}`))
    .map((p) => ({ a: side(byId.get(p.a)!), b: side(byId.get(p.b)!), score: p.score, band: p.band }))
}

// "Pas un doublon" : mémorise le refus pour que la paire ne réapparaisse plus.
// Paire ordonnée (a<b) avant insertion, INSERT OR IGNORE pour rester idempotent
// si l'utilisateur reclique (ou si la même paire remonte des deux sens).
export function dismissPair(idA: number, idB: number): void {
  if (idA === idB) return
  const lo = Math.min(idA, idB)
  const hi = Math.max(idA, idB)
  getDb().prepare('INSERT OR IGNORE INTO dedup_dismissals (track_a, track_b) VALUES (?, ?)').run(lo, hi)
}
