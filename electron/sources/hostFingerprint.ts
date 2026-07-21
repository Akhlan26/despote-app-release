// Module PUR (zéro import) — même raisonnement que dedupEngine.ts/
// backupFormat.ts : la logique TOFU (§3 de 03_MODULE_SOURCES_LEGITIMES.md,
// point de vigilance n°1 du rituel des 5 failles) doit rester testable par
// `node` directement, sans traîner ssh2-sftp-client ni Electron.
export function verifyHostFingerprint(expected: string | null, actual: string): boolean {
  return expected === null || actual === expected
}
