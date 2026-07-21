import fs from 'node:fs/promises'
import { getDb } from '../db/connection'
import { logError } from '../lib/errorLog'
import { BackupFailureError } from './backupErrors'
import { SCHEMA_VERSION, type BackupData, isBackupData, applyRestore, isProfileEmpty } from './backupFormat'

export { isProfileEmpty }

// Parse ET valide la forme AVANT de toucher la moindre table : un JSON
// tronqué/corrompu doit échouer ici, pas au milieu d'une transaction de
// restauration (cf. test manuel #5 du module — DB existante intacte).
async function parseBackupFile(filePath: string): Promise<BackupData> {
  let raw: string
  try {
    raw = await fs.readFile(filePath, 'utf-8')
  } catch (err) {
    throw new BackupFailureError(
      'other',
      'Impossible de lire le fichier de sauvegarde.',
      err instanceof Error ? err.message : String(err),
    )
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (err) {
    throw new BackupFailureError(
      'corrupt-json',
      'Le fichier de sauvegarde est corrompu ou incomplet.',
      err instanceof Error ? err.message : String(err),
    )
  }

  if (!isBackupData(parsed)) {
    throw new BackupFailureError('corrupt-json', "Ce fichier ne correspond pas au format d'une sauvegarde Déspote Hi-Fi.")
  }
  return parsed
}

export interface RestoreResult {
  success: boolean
  error?: string
  code?: string
}

// activeProfileName est fourni par l'appelant (main.ts, via getActiveProfile())
// plutôt que lu ici : uniquement pour composer un message d'avertissement si
// le backup vient d'un AUTRE profil que celui actuellement actif (finding #3
// du rituel des 5 failles — cf. Journal des écarts) ; ne bloque rien à lui
// seul, needs-confirmation protège déjà contre l'écrasement.
export async function runRestore(
  filePath: string,
  confirmOverwrite: boolean,
  activeProfileName: string,
): Promise<RestoreResult> {
  let data: BackupData
  try {
    data = await parseBackupFile(filePath)
  } catch (err) {
    const failure =
      err instanceof BackupFailureError ? err : BackupFailureError.fromRaw(err instanceof Error ? err.message : String(err))
    logError('handled', failure)
    return { success: false, error: failure.userMessage, code: failure.code }
  }

  if (data.schema_version > SCHEMA_VERSION) {
    return {
      success: false,
      code: 'schema-too-new',
      error: "Cette sauvegarde vient d'une version plus récente de Déspote Hi-Fi — mets l'app à jour avant de restaurer.",
    }
  }

  const db = getDb()
  if (!confirmOverwrite && !isProfileEmpty(db)) {
    const mismatch = data.profile_name !== activeProfileName
    return {
      success: false,
      code: 'needs-confirmation',
      error: mismatch
        ? `Cette sauvegarde vient du profil « ${data.profile_name} » — le profil actif est « ${activeProfileName} ». Elle sera remplacée, pas fusionnée.`
        : 'Ta bibliothèque actuelle sera remplacée, pas fusionnée.',
    }
  }

  try {
    applyRestore(db, data)
    return { success: true }
  } catch (err) {
    const failure = BackupFailureError.fromRaw(err instanceof Error ? err.message : String(err))
    logError('handled', failure)
    return { success: false, error: failure.userMessage, code: failure.code }
  }
}
