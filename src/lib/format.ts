export function formatDuration(seconds: number | null): string {
  if (seconds === null || Number.isNaN(seconds)) return '--:--'
  const total = Math.floor(seconds)
  const m = Math.floor(total / 60)
  const s = total % 60
  return `${m}:${String(s).padStart(2, '0')}`
}

// Une erreur levée dans le main process traverse l'IPC enveloppée par
// Electron ("Error invoking remote method '<canal>': <NomClasse>: <message>"),
// même quand le message d'origine (ex. SpotifyRateLimitedError) est déjà
// clair et traduit — sans ce nettoyage, l'utilisateur voit l'enveloppe
// technique complète au lieu du message pensé pour lui. Les deux préfixes
// sont retirés indépendamment (silencieux si absents) : sûr à appeler sur
// n'importe quelle erreur, pas seulement celles qui traversent l'IPC.
export function formatIpcError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err)
  return raw
    .replace(/^Error invoking remote method '[^']*':\s*/, '')
    .replace(/^(?:[A-Za-z][A-Za-z0-9]*)?Error:\s*/, '')
}
