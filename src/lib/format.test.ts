// Self-check — zéro framework, même modèle que electron/*.test.ts.
// Lance directement : `node src/lib/format.test.ts`.

import assert from 'node:assert/strict'
import { formatDuration, formatIpcError } from './format.ts'

assert.equal(formatDuration(null), '--:--')
assert.equal(formatDuration(NaN), '--:--')
assert.equal(formatDuration(65), '1:05')
assert.equal(formatDuration(5), '0:05')

// --- Cas réel constaté (library:reconcileLikedTracks, 25/07/2026) ---
assert.equal(
  formatIpcError(
    new Error(
      "Error invoking remote method 'library:reconcileLikedTracks': externeRateLimitedError: Limite de débit externe atteinte (réessaie dans 1097 min).",
    ),
  ),
  'Limite de débit externe atteinte (réessaie dans 1097 min).',
  "l'enveloppe IPC et le nom de classe disparaissent, le message utilisateur survit",
)

// --- Erreur IPC générique (Error, sans classe dédiée) ---
assert.equal(
  formatIpcError(new Error("Error invoking remote method 'library:importFromexterne': Error: Réseau indisponible.")),
  'Réseau indisponible.',
)

// --- Message déjà propre (pas passé par l'IPC, ou déjà nettoyé) : inchangé ---
assert.equal(formatIpcError(new Error('Code incorrect.')), 'Code incorrect.')

// --- Non-Error : converti en texte, jamais de crash ---
assert.equal(formatIpcError('chaîne brute'), 'chaîne brute')

console.log('format self-check: OK')
