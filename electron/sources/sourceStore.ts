import { Entry } from '@napi-rs/keyring'
import type Database from 'better-sqlite3-multiple-ciphers'
import { getDb } from '../db/connection'

export type SourceType = 'folder' | 'sftp'

interface FolderConfig {
  path: string
}

export interface SftpConfig {
  host: string
  port: number
  username: string
  remotePath: string
}

export type SourceConfig = FolderConfig | SftpConfig

interface SourceRow {
  id: number
  type: SourceType
  label: string
  config_json: string
  host_key_fingerprint: string | null
  last_scan_at: string | null
}

// Jamais de mot de passe/clé dans cet objet ni dans sources.config_json (cf.
// 03_MODULE_SOURCES_LEGITIMES.md §3) — c'est tout l'intérêt de le séparer du
// credential, qui vit exclusivement au trousseau (cf. keyringEntryFor
// ci-dessous).
export interface SourceSummary {
  id: number
  type: SourceType
  label: string
  config: SourceConfig
  hostKeyFingerprint: string | null
  lastScanAt: string | null
}

function toSummary(row: SourceRow): SourceSummary {
  return {
    id: row.id,
    type: row.type,
    label: row.label,
    config: JSON.parse(row.config_json) as SourceConfig,
    hostKeyFingerprint: row.host_key_fingerprint,
    lastScanAt: row.last_scan_at,
  }
}

// Une entrée Credential Manager PAR SOURCE (despote-source-{id}), même
// principe que getProfileKeyringEntry (profiles/profileStore.ts) : illisible
// hors de cette machine/session Windows, jamais en DB ni en log. Le service
// 'DespoteHiFi' est partagé avec les autres entrées de l'app — c'est le
// compte (2e argument) qui distingue chaque source.
function keyringEntryFor(sourceId: number): Entry {
  return new Entry('DespoteHiFi', `despote-source-${sourceId}`)
}

export function listSources(): SourceSummary[] {
  const db = getDb()
  return (db.prepare('SELECT * FROM sources ORDER BY id').all() as SourceRow[]).map(toSummary)
}

export function getSource(id: number): SourceSummary | null {
  const row = getDb().prepare('SELECT * FROM sources WHERE id = ?').get(id) as SourceRow | undefined
  return row ? toSummary(row) : null
}

// password : uniquement pour 'sftp' (mot de passe ou passphrase de clé
// privée). La ligne DB est insérée D'ABORD (id auto-incrémenté requis par
// keyringEntryFor(id)), le trousseau ensuite — pour ne jamais laisser une
// source 'sftp' sans credential retrouvable, la ligne est supprimée si
// entry.setPassword() échoue.
export function createSource(
  db: Database.Database,
  type: SourceType,
  label: string,
  config: SourceConfig,
  password: string | null,
): number {
  const info = db
    .prepare('INSERT INTO sources (type, label, config_json) VALUES (?, ?, ?)')
    .run(type, label, JSON.stringify(config))
  const id = Number(info.lastInsertRowid)

  if (type === 'sftp' && password) {
    try {
      keyringEntryFor(id).setPassword(password)
    } catch (err) {
      db.prepare('DELETE FROM sources WHERE id = ?').run(id)
      throw err
    }
  }

  return id
}

export function getSourceCredential(sourceId: number): string | null {
  try {
    return keyringEntryFor(sourceId).getPassword()
  } catch {
    return null
  }
}

export function setHostKeyFingerprint(sourceId: number, fingerprint: string): void {
  getDb().prepare('UPDATE sources SET host_key_fingerprint = ? WHERE id = ?').run(fingerprint, sourceId)
}

export function setLastScanAt(sourceId: number): void {
  getDb().prepare('UPDATE sources SET last_scan_at = ? WHERE id = ?').run(new Date().toISOString(), sourceId)
}

export function deleteSource(id: number): void {
  getDb().prepare('DELETE FROM sources WHERE id = ?').run(id)
  try {
    keyringEntryFor(id).deletePassword()
  } catch {
    // Pas de credential à supprimer (source 'folder', ou 'sftp' jamais
    // vraiment initialisée) : rien à faire.
  }
}
