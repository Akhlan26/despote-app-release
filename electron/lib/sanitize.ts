const WINDOWS_RESERVED_NAMES = new Set([
  'CON', 'PRN', 'AUX', 'NUL',
  'COM1', 'COM2', 'COM3', 'COM4', 'COM5', 'COM6', 'COM7', 'COM8', 'COM9',
  'LPT1', 'LPT2', 'LPT3', 'LPT4', 'LPT5', 'LPT6', 'LPT7', 'LPT8', 'LPT9',
])

// Nom de fichier/dossier sûr sous Windows : caractères interdits remplacés,
// espaces/points de fin retirés (Windows les ignore silencieusement sinon),
// noms réservés (CON, NUL...) préfixés pour éviter un chemin invalide.
export function sanitizeFilename(name: string): string {
  const cleaned = name
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .trim()
    .replace(/[.\s]+$/, '')

  const safe = cleaned.length > 0 ? cleaned : 'Sans titre'
  return WINDOWS_RESERVED_NAMES.has(safe.toUpperCase()) ? `_${safe}` : safe
}
