import path from 'node:path'
import SftpClient from 'ssh2-sftp-client'
import type { SftpConfig } from './sourceStore'
import { AUDIO_EXTENSIONS } from './audioExtensions'
import { verifyHostFingerprint } from './hostFingerprint'

export { verifyHostFingerprint }

// TOFU épinglé (§3 du doc, point de vigilance n°1 du rituel des 5 failles) :
// ssh2-sftp-client accepte N'IMPORTE QUELLE clé d'hôte par défaut si on ne
// fournit pas hostVerifier — c'est ce défaut permissif qu'on neutralise ici,
// jamais de reconnexion silencieuse après un changement de clé.
export class HostKeyMismatchError extends Error {
  readonly fingerprint: string
  constructor(fingerprint: string) {
    super(
      "La clé du serveur a changé — soit tu as réinstallé ton NAS, soit quelqu'un se fait passer pour lui. Connexion refusée.",
    )
    this.name = 'HostKeyMismatchError'
    this.fingerprint = fingerprint
  }
}

export interface RemoteAudioFile {
  remotePath: string
  size: number
}

// expectedFingerprint === null : première connexion, accepte l'empreinte
// rencontrée (le TOFU proprement dit) et la retourne — c'est à l'appelant
// (IPC sources:testConnection) de l'afficher pour validation avant de la
// stocker via sourceStore.setHostKeyFingerprint. Ne stocke jamais rien ici.
async function connect(
  config: SftpConfig,
  password: string,
  expectedFingerprint: string | null,
): Promise<{ client: SftpClient; fingerprint: string }> {
  const client = new SftpClient()
  let capturedFingerprint = ''
  let mismatch = false

  try {
    await client.connect({
      host: config.host.trim().replace(/^[a-z]+:\/\//i, '').replace(/\/+$/, ''),
      port: config.port,
      username: config.username,
      password,
      readyTimeout: 15_000,
      // hostHash: 'sha256' → hostVerifier reçoit l'empreinte déjà sous forme
      // hexadécimale (SyncHostFingerprintVerifier), pas la clé brute — c'est
      // exactement le format stocké dans sources.host_key_fingerprint.
      hostHash: 'sha256',
      hostVerifier: (fingerprint: string) => {
        capturedFingerprint = fingerprint
        const ok = verifyHostFingerprint(expectedFingerprint, fingerprint)
        mismatch = !ok
        return ok
      },
    } as unknown as Parameters<SftpClient['connect']>[0])
  } catch (err) {
    // mismatch est déjà positionné (hostVerifier tourne pendant le handshake,
    // avant que connect() ne rejette) : on remplace l'erreur générique ssh2
    // par un type dédié, avec l'empreinte rencontrée pour le message UI.
    if (mismatch) throw new HostKeyMismatchError(capturedFingerprint)
    throw err
  }

  return { client, fingerprint: capturedFingerprint }
}

// Empreinte de première connexion, à faire valider par l'utilisateur avant
// tout stockage — n'ouvre la session que le temps de récupérer l'empreinte.
export async function testSftpConnection(config: SftpConfig, password: string): Promise<string> {
  const { client, fingerprint } = await connect(config, password, null)
  await client.end().catch(() => {})
  return fingerprint
}

// Une seule session pour tout le scan (liste + téléchargements) : reconnecter
// par fichier serait lent et inutilement bruyant pour le serveur sur un gros
// volume (§4 du doc, "gros volumes").
export async function withSftpSession<T>(
  config: SftpConfig,
  password: string,
  expectedFingerprint: string,
  fn: (client: SftpClient) => Promise<T>,
): Promise<T> {
  const { client } = await connect(config, password, expectedFingerprint)
  try {
    return await fn(client)
  } finally {
    await client.end().catch(() => {})
  }
}

// list() n'est pas récursif côté lib (une seule profondeur) — récursion
// manuelle, chemins POSIX (le serveur SFTP distant est presque toujours
// Unix/NAS, jamais un chemin Windows même si le client tourne ici sous
// Windows).
export async function listSftpAudioFiles(client: SftpClient, remotePath: string): Promise<RemoteAudioFile[]> {
  const entries = await client.list(remotePath)
  const files: RemoteAudioFile[] = []
  for (const entry of entries) {
    const full = `${remotePath.replace(/\/+$/, '')}/${entry.name}`
    if (entry.type === 'd') {
      files.push(...(await listSftpAudioFiles(client, full)))
    } else if (entry.type === '-' && AUDIO_EXTENSIONS.has(path.posix.extname(entry.name).toLowerCase())) {
      files.push({ remotePath: full, size: entry.size })
    }
  }
  return files
}

export async function downloadSftpFile(client: SftpClient, remotePath: string, localTempPath: string): Promise<void> {
  await client.fastGet(remotePath, localTempPath)
}
