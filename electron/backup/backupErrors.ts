// Traduit les erreurs techniques de sauvegarde/restauration (erreurs fs,
// JSON corrompu, schéma trop récent...) en messages clairs, avec un code
// catégorisant la cause — même principe que plugins/<id>/download/downloadErrors.ts.
export type BackupErrorCode =
  | 'disk-full'
  | 'permission-denied'
  | 'corrupt-json'
  | 'schema-too-new'
  | 'needs-confirmation'
  | 'other'

export interface ClassifiedBackupError {
  code: BackupErrorCode
  message: string
}

const PATTERNS: [RegExp, BackupErrorCode, string][] = [
  [/enospc/i, 'disk-full', "Disque plein — impossible d'écrire la sauvegarde."],
  [/eacces|eperm/i, 'permission-denied', "Accès refusé à l'emplacement de sauvegarde — choisis un autre dossier."],
]

export function classifyBackupError(raw: string): ClassifiedBackupError {
  for (const [pattern, code, message] of PATTERNS) {
    if (pattern.test(raw)) return { code, message }
  }
  return { code: 'other', message: raw }
}

// Même discipline que DownloadFailureError : code/message dérivés UNE SEULE
// fois au point de levée, jamais re-devinés en aval depuis un message tronqué.
export class BackupFailureError extends Error {
  readonly code: BackupErrorCode
  readonly userMessage: string
  readonly technicalDetails: string

  constructor(code: BackupErrorCode, userMessage: string, technicalDetails: string = userMessage) {
    super(userMessage)
    this.name = 'BackupFailureError'
    this.code = code
    this.userMessage = userMessage
    this.technicalDetails = technicalDetails
  }

  // Pour les erreurs fs brutes (ENOSPC, EACCES...) attrapées dans un catch,
  // par opposition aux erreurs métier levées directement avec un code connu
  // (schema-too-new, needs-confirmation, corrupt-json).
  static fromRaw(raw: string): BackupFailureError {
    const { code, message } = classifyBackupError(raw)
    return new BackupFailureError(code, code === 'other' ? raw : message, raw)
  }
}
