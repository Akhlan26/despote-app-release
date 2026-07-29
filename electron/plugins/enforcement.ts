// Enforcement des capabilities À L'USAGE — pas seulement à la lecture du
// manifeste (10_ARCHITECTURE_PLUGINS.md §4 et §8).
//
// ⚠️ MODÈLE DE MENACE (question ouverte 4 non tranchée — construit pour le
// scénario "auteur seul" comme décrit dans 10_ARCHITECTURE_PLUGINS.md §7) :
// ces vérifications servent l'AUDITABILITÉ et la SÉPARATION DES RESPONSABILITÉS,
// pas la défense contre un acteur malveillant. Un plugin chargé dans le main
// process a le même accès que n'importe quel autre code du main process — il
// peut require('node:fs') directement et ignorer son propre manifeste. Rien ne
// l'en empêche techniquement. Le manifeste et ces fonctions d'enforcement
// permettent à un futur audit.ps1 de vérifier qu'un plugin n'excède pas ce
// qu'il a déclaré, mais ne constituent PAS une barrière de sécurité réelle
// contre du code hostile. Si la question ouverte 4 bascule un jour vers
// "plugins tiers autorisés", CE FICHIER DOIT ÊTRE REPRIS : le seul mécanisme
// qu'Electron offre pour une vraie isolation est utilityProcess (process
// séparé avec interface de messages étroite), pas une vérification dans le
// même espace d'adressage.

import type { PluginCapabilities } from './types'
import { normalize, relative, sep } from 'node:path'

export class CapabilityViolationError extends Error {
  constructor(
    public readonly pluginId: string,
    public readonly capability: string,
    message: string,
  ) {
    super(`[${pluginId}] Violation de capability ${capability} : ${message}`)
    this.name = 'CapabilityViolationError'
  }
}

function domainHost(value: string): string {
  if (value.startsWith('*.')) return value.slice(2)
  return value
}

function hostMatchesDomain(host: string, domain: string): boolean {
  if (domain.startsWith('*.')) {
    const suffix = domain.slice(1)
    return host.endsWith(suffix) || host === domain.slice(2)
  }
  return host === domain
}

export function checkNetworkAccess(
  pluginId: string,
  capabilities: PluginCapabilities,
  url: string,
): void {
  const domains = capabilities.network?.domains ?? []
  if (domains.length === 0) {
    throw new CapabilityViolationError(
      pluginId,
      'network.domains',
      `accès réseau interdit (aucun domaine déclaré). URL : ${url}`,
    )
  }
  const resolvedHost = domainHost(url)
  const allowed = domains.some((d) => hostMatchesDomain(resolvedHost, domainHost(d)))
  if (!allowed) {
    throw new CapabilityViolationError(
      pluginId,
      'network.domains',
      `le domaine "${url}" n'est pas dans la liste déclarée [${domains.join(', ')}].`,
    )
  }
}

export function checkFileAccess(
  pluginId: string,
  capabilities: PluginCapabilities,
  requestedPath: string,
  musicRoot: string,
): void {
  const declaredPaths = capabilities.filesystem?.paths ?? []
  if (declaredPaths.length === 0) {
    throw new CapabilityViolationError(
      pluginId,
      'filesystem.paths',
      `accès au système de fichiers interdit (aucun chemin déclaré). Chemin demandé : ${requestedPath}`,
    )
  }
  // Normalise le chemin demandé pour comparaison
  const normalized = normalize(requestedPath)
  const rel = relative(normalize(musicRoot), normalized)
  if (rel.startsWith('..') || rel === '') {
    throw new CapabilityViolationError(
      pluginId,
      'filesystem.paths',
      `le chemin "${requestedPath}" n'est pas dans la racine musique "${musicRoot}".`,
    )
  }
  const requestSegments = rel.split(sep)
  const allowed = declaredPaths.some((declared) => {
    const declSegments = declared.split('/')
    if (declSegments.length > requestSegments.length) return false
    for (let i = 0; i < declSegments.length; i++) {
      if (declSegments[i] !== requestSegments[i]) return false
    }
    return true
  })
  if (!allowed) {
    throw new CapabilityViolationError(
      pluginId,
      'filesystem.paths',
      `le chemin "${rel}" n'est pas dans les préfixes déclarés [${declaredPaths.join(', ')}].`,
    )
  }
}

export function checkIpcAccess(
  pluginId: string,
  capabilities: PluginCapabilities,
  channel: string,
): void {
  const declared = capabilities.ipcChannels
  if (declared.length === 0) {
    throw new CapabilityViolationError(
      pluginId,
      'ipcChannels',
      `aucun canal IPC déclaré. Canal tenté : "${channel}".`,
    )
  }
  const allowed = declared.some((d) => {
    if (d.endsWith('*')) return channel.startsWith(d.slice(0, -1))
    return channel === d
  })
  if (!allowed) {
    throw new CapabilityViolationError(
      pluginId,
      'ipcChannels',
      `le canal "${channel}" n'est pas dans la liste déclarée [${declared.join(', ')}].`,
    )
  }
}

export function checkProcessAccess(
  pluginId: string,
  capabilities: PluginCapabilities,
  binaryName: string,
): void {
  const allowed = capabilities.processes?.allowed ?? []
  if (allowed.length === 0) {
    throw new CapabilityViolationError(
      pluginId,
      'processes.allowed',
      `lancement de processus interdit (aucun binaire déclaré). Binaire : "${binaryName}".`,
    )
  }
  const match = allowed.some((a) => binaryName === a || binaryName.endsWith(sep + a))
  if (!match) {
    throw new CapabilityViolationError(
      pluginId,
      'processes.allowed',
      `le binaire "${binaryName}" n'est pas dans la liste déclarée [${allowed.join(', ')}].`,
    )
  }
}

// Crée un ensemble de fonctions d'enforcement pré-liées au plugin — c'est
// cette factory qui est passée au PluginContext et que le plugin appelle
// avant chaque opération sensible (fetch réseau, écriture disque, spawn,
// enregistrement IPC).
export function createEnforcement(
  pluginId: string,
  capabilities: PluginCapabilities,
  musicRoot: string,
) {
  return {
    checkNetworkAccess: (domain: string) => checkNetworkAccess(pluginId, capabilities, domain),
    checkFileAccess: (requestedPath: string) => checkFileAccess(pluginId, capabilities, requestedPath, musicRoot),
    checkIpcAccess: (channel: string) => checkIpcAccess(pluginId, capabilities, channel),
    checkProcessAccess: (binaryName: string) => checkProcessAccess(pluginId, capabilities, binaryName),
  }
}
