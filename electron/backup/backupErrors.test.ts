// Self-check de la classification d'erreurs sauvegarde/restauration — zéro
// framework, même modèle que downloadErrors.test.ts / dedupEngine.test.ts.
// Lance directement : `node electron/backup/backupErrors.test.ts` (Node ≥ 23
// strippe les types TS nativement). Pour la validation de forme et la
// transaction de restauration elle-même, voir backupFormat.test.ts.

import assert from 'node:assert/strict'
import { classifyBackupError, BackupFailureError } from './backupErrors.ts'

// --- Classification des erreurs fs brutes ---
assert.equal(classifyBackupError('ENOSPC: no space left on device, write').code, 'disk-full')
assert.equal(classifyBackupError('EACCES: permission denied').code, 'permission-denied')
assert.equal(classifyBackupError('EPERM: operation not permitted').code, 'permission-denied')
assert.equal(classifyBackupError('quelque chose de jamais vu').code, 'other')

// --- BackupFailureError.fromRaw : code + message dérivés une seule fois ---
const diskFull = BackupFailureError.fromRaw('ENOSPC: no space left on device')
assert.equal(diskFull.code, 'disk-full')
assert.ok(diskFull.userMessage.includes('Disque plein'))
assert.equal(diskFull.technicalDetails, 'ENOSPC: no space left on device', 'détail technique brut conservé pour les journaux')

const unknownRaw = BackupFailureError.fromRaw('SqliteError: bizarre')
assert.equal(unknownRaw.code, 'other')
assert.equal(unknownRaw.userMessage, 'SqliteError: bizarre', "'other' rend le texte intact, pas de message inventé")

// --- Constructeur direct (erreurs métier à code connu) ---
const needsConfirm = new BackupFailureError('needs-confirmation', 'Ta bibliothèque actuelle sera remplacée, pas fusionnée.')
assert.equal(needsConfirm.code, 'needs-confirmation')
assert.equal(needsConfirm.technicalDetails, needsConfirm.userMessage, 'détail technique = message par défaut si non fourni')

console.log('backupErrors self-check: OK')
