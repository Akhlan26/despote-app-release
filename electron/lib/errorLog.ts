import fs from 'node:fs'
import path from 'node:path'
import { app } from 'electron'
import { redactHomeDir } from './redact'

// Écriture synchrone (node:fs, pas node:fs/promises) : ce module ne
// journalise que depuis uncaughtException/unhandledRejection (cf. main.ts),
// des points où le process peut être sur le point de sortir — une écriture
// async pourrait ne jamais aboutir si le process se termine juste après.
// Pas de dépendance externe (pas de Sentry) : un simple fichier local,
// lisible depuis Réglages → "Voir les logs d'erreurs".
const MAX_LOG_SIZE_BYTES = 5 * 1024 * 1024

export function getErrorLogPath(): string {
  return path.join(app.getPath('userData'), 'logs', 'error-log.json')
}

// fs.renameSync échoue sur Windows si la destination existe déjà
// (contrairement à POSIX, qui écrase silencieusement) : rm explicite d'abord
// pour qu'une deuxième rotation ne plante pas sur ce fichier .old déjà là.
function rotateIfNeeded(filePath: string): void {
  try {
    if (fs.statSync(filePath).size <= MAX_LOG_SIZE_BYTES) return
    const oldPath = path.join(path.dirname(filePath), 'error-log.old.json')
    fs.rmSync(oldPath, { force: true })
    fs.renameSync(filePath, oldPath)
  } catch {
    // Pas encore de fichier : rien à faire, appendFileSync le créera plus bas.
  }
}

export function logError(type: 'uncaughtException' | 'unhandledRejection' | 'handled', error: unknown): void {
  try {
    const filePath = getErrorLogPath()
    fs.mkdirSync(path.dirname(filePath), { recursive: true })
    rotateIfNeeded(filePath)

    // redactHomeDir : un stack Node contient systématiquement des chemins
    // absolus (C:\Users\<compte>\...) — ce fichier est lisible depuis
    // Réglages → "Voir les logs d'erreurs" et donc potentiellement partagé
    // (capture d'écran, support), cf. docs/TECH_DEBT.md §D.
    const entry = {
      timestamp: new Date().toISOString(),
      type,
      message: error instanceof Error ? redactHomeDir(error.message) : redactHomeDir(String(error)),
      stack: error instanceof Error && error.stack ? redactHomeDir(error.stack) : null,
    }
    fs.appendFileSync(filePath, JSON.stringify(entry) + '\n', 'utf-8')
  } catch {
    // Le logging ne doit jamais lui-même faire planter le process — au pire
    // cette entrée précise est perdue, console.error (déjà en place dans
    // main.ts) reste le filet minimal garanti.
  }
}
