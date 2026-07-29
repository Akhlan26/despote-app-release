import type Database from 'better-sqlite3-multiple-ciphers'

export function upsertAlbum(db: Database.Database, artistId: number, title: string): number {
  db.prepare(
    'INSERT INTO albums (artist_id, title) VALUES (?, ?) ON CONFLICT(artist_id, title) DO NOTHING',
  ).run(artistId, title)
  return (
    db.prepare('SELECT id FROM albums WHERE artist_id = ? AND title = ?').get(artistId, title) as {
      id: number
    }
  ).id
}
