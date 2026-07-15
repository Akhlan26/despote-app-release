export function formatDuration(seconds: number | null): string {
  if (seconds === null || Number.isNaN(seconds)) return '--:--'
  const total = Math.floor(seconds)
  const m = Math.floor(total / 60)
  const s = total % 60
  return `${m}:${String(s).padStart(2, '0')}`
}
