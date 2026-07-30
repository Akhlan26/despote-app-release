import type Database from 'better-sqlite3-multiple-ciphers'

export function upsertArtist(db: Database.Database, name: string): number {
  const existing = db.prepare('SELECT id FROM artists WHERE name = ?').get(name) as { id: number } | undefined
  if (existing) return existing.id
  return Number(db.prepare('INSERT INTO artists (name) VALUES (?)').run(name).lastInsertRowid)
}
