import { getDb } from '../../../electron/db/connection'

// Le refresh token est protégé par le chiffrement SQLCipher de tout le
// fichier .db (cf. étape 1) — jamais écrit ailleurs, jamais loggé.
export function saveRefreshToken(refreshToken: string): void {
  getDb()
    .prepare(
      `INSERT INTO plugin_spotify_oauth_tokens (provider, refresh_token, updated_at)
       VALUES ('spotify', ?, datetime('now'))
       ON CONFLICT(provider) DO UPDATE SET
         refresh_token = excluded.refresh_token,
         updated_at = excluded.updated_at`,
    )
    .run(refreshToken)
}

export function getRefreshToken(): string | null {
  const row = getDb()
    .prepare(`SELECT refresh_token FROM plugin_spotify_oauth_tokens WHERE provider = 'spotify'`)
    .get() as { refresh_token: string } | undefined
  return row?.refresh_token ?? null
}

export function clearRefreshToken(): void {
  getDb().prepare(`DELETE FROM plugin_spotify_oauth_tokens WHERE provider = 'spotify'`).run()
}
