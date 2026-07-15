import { getDb } from '../db/connection'

// Playlists créées localement dans l'app (spotify_id NULL) : même table que
// les playlists importées de Spotify (étape 3), pas de distinction de schéma
// nécessaire. Une playlist importée peut aussi être renommée/supprimée ici —
// si l'utilisateur relance un import ensuite, le nom Spotify écrasera un
// renommage local (comportement du upsert d'import, pas un bug : une
// playlist importée reste "gérée" par Spotify tant qu'on la réimporte).
export function createPlaylist(name: string): number {
  const trimmed = name.trim()
  if (!trimmed) throw new Error('Le nom de la playlist ne peut pas être vide.')

  const db = getDb()
  const result = db.prepare('INSERT INTO playlists (name) VALUES (?)').run(trimmed)
  return Number(result.lastInsertRowid)
}

export function renamePlaylist(playlistId: number, name: string): void {
  const trimmed = name.trim()
  if (!trimmed) throw new Error('Le nom de la playlist ne peut pas être vide.')

  getDb().prepare('UPDATE playlists SET name = ? WHERE id = ?').run(trimmed, playlistId)
}

export function deletePlaylist(playlistId: number): void {
  // playlist_tracks a ON DELETE CASCADE (schéma étape 1) : pas besoin de
  // supprimer les lignes de liaison à la main.
  getDb().prepare('DELETE FROM playlists WHERE id = ?').run(playlistId)
}

export function addTrackToPlaylist(playlistId: number, trackId: number): void {
  const db = getDb()
  const { maxPosition } = db
    .prepare('SELECT COALESCE(MAX(position), -1) AS maxPosition FROM playlist_tracks WHERE playlist_id = ?')
    .get(playlistId) as { maxPosition: number }

  db.prepare(
    `INSERT INTO playlist_tracks (playlist_id, track_id, position) VALUES (?, ?, ?)
     ON CONFLICT(playlist_id, track_id) DO NOTHING`,
  ).run(playlistId, trackId, maxPosition + 1)
}

export function removeTrackFromPlaylist(playlistId: number, trackId: number): void {
  getDb().prepare('DELETE FROM playlist_tracks WHERE playlist_id = ? AND track_id = ?').run(playlistId, trackId)
}
