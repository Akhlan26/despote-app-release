import type Database from 'better-sqlite3-multiple-ciphers'

export function upsertArtist(db: Database.Database, name: string, spotifyArtistId: string | null = null): number {
  if (spotifyArtistId) {
    const byId = db.prepare('SELECT id FROM artists WHERE spotify_artist_id = ?').get(spotifyArtistId) as
      | { id: number }
      | undefined
    if (byId) return byId.id

    const byName = db.prepare('SELECT id FROM artists WHERE name = ? AND spotify_artist_id IS NULL').get(name) as
      | { id: number }
      | undefined
    if (byName) {
      db.prepare('UPDATE artists SET spotify_artist_id = ? WHERE id = ?').run(spotifyArtistId, byName.id)
      return byName.id
    }

    return Number(
      db.prepare('INSERT INTO artists (name, spotify_artist_id) VALUES (?, ?)').run(name, spotifyArtistId)
        .lastInsertRowid,
    )
  }

  const existing = db.prepare('SELECT id FROM artists WHERE name = ?').get(name) as { id: number } | undefined
  if (existing) return existing.id
  return Number(db.prepare('INSERT INTO artists (name) VALUES (?)').run(name).lastInsertRowid)
}
