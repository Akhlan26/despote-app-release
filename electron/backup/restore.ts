import fs from 'node:fs/promises'
import { getDb } from '../db/connection'
import { logError } from '../lib/errorLog'
import { findDuplicates } from '../library/dedup'
import { getMusicRoot } from '../download/musicRoot'
import { BackupFailureError } from './backupErrors'
import {
  type BackupData,
  type MergeResult,
  isBackupData,
  applyRestore,
  applyMerge,
  isProfileEmpty,
} from './backupFormat'
import { LATEST_VERSION } from '../db/migrations'

export { isProfileEmpty }

export type RestoreMode = 'overwrite' | 'merge'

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
  return parsed as BackupData
}

export interface RestoreResult {
  success: boolean
  error?: string
  code?: string
  merge?: MergeResult & { duplicateCandidateCount: number }
}

// activeProfileName est fourni par l'appelant (main.ts, via getActiveProfile())
// plutôt que lu ici : uniquement pour composer un message d'avertissement si
// le backup vient d'un AUTRE profil que celui actuellement actif (finding #3
// du rituel des 5 failles — cf. Journal des écarts) ; ne bloque rien à lui
// seul, needs-confirmation protège déjà contre l'écrasement.
//
// mode null : premier appel, avant tout choix utilisateur. Sur un profil
// vierge, écraser ou fusionner ne change rien (rien à fusionner AVEC) —
// applyRestore direct, aucun choix à proposer. Sur un profil non vide,
// renvoie needs-confirmation ; le renderer présente alors le choix
// Fusionner/Remplacer/Annuler et rappelle avec le mode choisi.
export async function runRestore(
  filePath: string,
  mode: RestoreMode | null,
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

  const backupCoreVersion = data.core_schema_version ?? data.schema_version ?? 1
  if (backupCoreVersion > LATEST_VERSION) {
    return {
      success: false,
      code: 'schema-too-new',
      error: "Cette sauvegarde vient d'une version plus récente de Déspote Hi-Fi — mets l'app à jour avant de restaurer.",
    }
  }

  const db = getDb()
  const profileEmpty = isProfileEmpty(db)
  if (mode === null && !profileEmpty) {
    const mismatch = data.profile_name !== activeProfileName
    return {
      success: false,
      code: 'needs-confirmation',
      error: mismatch
        ? `Cette sauvegarde vient du profil « ${data.profile_name} » — le profil actif est « ${activeProfileName} ».`
        : 'Ta bibliothèque actuelle contient déjà des titres.',
    }
  }

  try {
    const musicRoot = getMusicRoot()
    if (mode === 'merge' && !profileEmpty) {
      const merged = applyMerge(db, data, musicRoot)
      const duplicateCandidateCount = findDuplicates().length
      return { success: true, merge: { ...merged, duplicateCandidateCount } }
    }
    applyRestore(db, data, musicRoot)
    return { success: true }
  } catch (err) {
    const failure = BackupFailureError.fromRaw(err instanceof Error ? err.message : String(err))
    logError('handled', failure)
    return { success: false, error: failure.userMessage, code: failure.code }
  }
}
