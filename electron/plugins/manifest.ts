// Chargement et validation des manifestes de plugin.
// Un manifeste invalide (JSON malformé, champs obligatoires absents,
// coreVersionRange incompatible) est ignoré avec un message explicite au log —
// jamais un crash au démarrage de l'app (même philosophie que migrations.ts :
// une chose qui casse ne doit jamais empêcher tout le reste de fonctionner).

import type { PluginManifest, PluginCapabilities } from './types'

export class ManifestValidationError extends Error {
  constructor(
    public readonly pluginId: string,
    message: string,
    cause?: unknown,
  ) {
    super(`Manifeste du plugin "${pluginId}" invalide : ${message}`)
    this.name = 'ManifestValidationError'
    if (cause) (this as { cause?: unknown }).cause = cause
  }
}

const KNOWN_EXTENSIONS = new Set([
  'metadata-provider',
  'import-source',
  'audio-file-provider',
  'lyrics-source',
])

const ID_PATTERN = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/
const SEMVER_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[a-zA-Z0-9.]+)?(\+[a-zA-Z0-9.]+)?$/

// Validation d'un manifeste complet. Renvoie le manifeste typé, ou lève
// ManifestValidationError avec un message précis.
export function validateManifest(raw: unknown): PluginManifest {
  if (typeof raw !== 'object' || raw === null) {
    throw new ManifestValidationError('(inconnu)', "le manifeste n'est pas un objet JSON.")
  }

  const m = raw as Record<string, unknown>

  // id
  const id = m['id']
  if (typeof id !== 'string' || id.length === 0) {
    throw new ManifestValidationError('(inconnu)', 'champ "id" absent ou non-string.')
  }
  if (!ID_PATTERN.test(id)) {
    throw new ManifestValidationError(
      id,
      `"id" doit être en kebab-case (minuscules, tirets, chiffres). Reçu : "${id}".`,
    )
  }

  // version (semver du plugin)
  const version = m['version']
  if (typeof version !== 'string' || !SEMVER_PATTERN.test(version)) {
    throw new ManifestValidationError(id, 'champ "version" absent ou non semver valide.')
  }

  // coreVersionRange
  const coreVersionRange = m['coreVersionRange']
  if (typeof coreVersionRange !== 'string' || coreVersionRange.length === 0) {
    throw new ManifestValidationError(id, 'champ "coreVersionRange" absent ou vide.')
  }

  // capabilities
  const capabilities = validateCapabilities(id, m['capabilities'])

  // extensions
  const extensions = m['extensions']
  if (!Array.isArray(extensions)) {
    throw new ManifestValidationError(id, 'champ "extensions" absent ou non-array.')
  }
  for (let i = 0; i < extensions.length; i++) {
    const ext = extensions[i]
    if (typeof ext !== 'string') {
      throw new ManifestValidationError(id, `extensions[${i}] n'est pas un string.`)
    }
    if (!KNOWN_EXTENSIONS.has(ext)) {
      throw new ManifestValidationError(
        id,
        `extension "${ext}" inconnue. Extensions valides : ${[...KNOWN_EXTENSIONS].join(', ')}.`,
      )
    }
  }

  return { id, version, coreVersionRange, capabilities, extensions }
}

function validateCapabilities(pluginId: string, raw: unknown): PluginCapabilities {
  if (typeof raw !== 'object' || raw === null) {
    throw new ManifestValidationError(pluginId, 'champ "capabilities" absent ou non-objet.')
  }
  const c = raw as Record<string, unknown>

  const result: PluginCapabilities = { ipcChannels: [] }

  // network
  if (c['network'] !== undefined) {
    const net = c['network'] as Record<string, unknown>
    if (!Array.isArray(net['domains'])) {
      throw new ManifestValidationError(pluginId, 'capabilities.network.domains doit être un array.')
    }
    for (let i = 0; i < net['domains'].length; i++) {
      if (typeof net['domains'][i] !== 'string') {
        throw new ManifestValidationError(pluginId, `capabilities.network.domains[${i}] n'est pas un string.`)
      }
    }
    result.network = { domains: net['domains'] as string[] }
  }

  // filesystem
  if (c['filesystem'] !== undefined) {
    const fs = c['filesystem'] as Record<string, unknown>
    if (!Array.isArray(fs['paths'])) {
      throw new ManifestValidationError(pluginId, 'capabilities.filesystem.paths doit être un array.')
    }
    for (let i = 0; i < fs['paths'].length; i++) {
      if (typeof fs['paths'][i] !== 'string' || fs['paths'][i].includes('..')) {
        throw new ManifestValidationError(
          pluginId,
          `capabilities.filesystem.paths[${i}] invalide (string sans ".." attendu).`,
        )
      }
    }
    result.filesystem = { paths: fs['paths'] as string[] }
  }

  // database
  if (c['database'] !== undefined) {
    const db = c['database'] as Record<string, unknown>
    if (typeof db['tablePrefix'] !== 'string' || db['tablePrefix'].length === 0) {
      throw new ManifestValidationError(pluginId, 'capabilities.database.tablePrefix absent ou vide.')
    }
    const columns = db['columns']
    if (columns !== undefined) {
      if (typeof columns !== 'object' || columns === null) {
        throw new ManifestValidationError(pluginId, 'capabilities.database.columns doit être un objet.')
      }
      for (const [table, cols] of Object.entries(columns as Record<string, unknown>)) {
        if (!Array.isArray(cols)) {
          throw new ManifestValidationError(
            pluginId,
            `capabilities.database.columns["${table}"] n'est pas un array.`,
          )
        }
        for (let i = 0; i < cols.length; i++) {
          if (typeof cols[i] !== 'string') {
            throw new ManifestValidationError(
              pluginId,
              `capabilities.database.columns["${table}"][${i}] n'est pas un string.`,
            )
          }
        }
      }
    }
    result.database = {
      tablePrefix: db['tablePrefix'] as string,
      columns: (columns as Record<string, string[]>) ?? {},
    }
  }

  // processes
  if (c['processes'] !== undefined) {
    const proc = c['processes'] as Record<string, unknown>
    if (!Array.isArray(proc['allowed'])) {
      throw new ManifestValidationError(pluginId, 'capabilities.processes.allowed doit être un array.')
    }
    for (let i = 0; i < proc['allowed'].length; i++) {
      if (typeof proc['allowed'][i] !== 'string') {
        throw new ManifestValidationError(pluginId, `capabilities.processes.allowed[${i}] n'est pas un string.`)
      }
    }
    result.processes = { allowed: proc['allowed'] as string[] }
  }

  // ipcChannels
  if (!Array.isArray(c['ipcChannels'])) {
    throw new ManifestValidationError(pluginId, 'capabilities.ipcChannels doit être un array.')
  }
  for (let i = 0; i < c['ipcChannels'].length; i++) {
    if (typeof c['ipcChannels'][i] !== 'string') {
      throw new ManifestValidationError(pluginId, `capabilities.ipcChannels[${i}] n'est pas un string.`)
    }
  }
  result.ipcChannels = c['ipcChannels'] as string[]

  return result
}

// ═══════════ Semver minimal (pas de dépendance npm) ═══════════

interface SemVer {
  major: number
  minor: number
  patch: number
  prerelease: string | null
}

function parseSemVer(version: string): SemVer | null {
  const m = version.match(SEMVER_PATTERN)
  if (!m) return null
  return {
    major: parseInt(m[1], 10),
    minor: parseInt(m[2], 10),
    patch: parseInt(m[3], 10),
    prerelease: m[4] ? m[4].slice(1) : null,
  }
}

function compareSemVer(a: SemVer, b: SemVer): number {
  if (a.major !== b.major) return a.major - b.major
  if (a.minor !== b.minor) return a.minor - b.minor
  if (a.patch !== b.patch) return a.patch - b.patch
  // Prerelease < release
  if (a.prerelease === null && b.prerelease !== null) return 1
  if (a.prerelease !== null && b.prerelease === null) return -1
  return 0
}

// Vérifie si coreVersion satisfait la range déclarée dans le manifeste.
// Supporte les opérateurs >=, <, ^ (caret), ~ (tilde), et x (wildcard).
// Pour ^ et ~, on génère les bornes supérieure/inférieure selon les règles
// semver standard. La version du noyau est lue depuis package.json.
export function checkCoreVersion(coreVersion: string, range: string): boolean {
  const current = parseSemVer(coreVersion)
  if (!current) return false

  const trimmed = range.trim()

  // Plage explicite : ">=X.Y.Z <A.B.C"
  if (trimmed.includes('>=') && trimmed.includes('<')) {
    const parts = trimmed.split(/\s+/)
    let lowerBound: SemVer | null = null
    let upperBound: SemVer | null = null
    for (const part of parts) {
      if (part.startsWith('>=')) {
        lowerBound = parseSemVer(part.slice(2))
      } else if (part.startsWith('<')) {
        upperBound = parseSemVer(part.slice(1))
      }
    }
    if (!lowerBound || !upperBound) return false
    return compareSemVer(current, lowerBound) >= 0 && compareSemVer(current, upperBound) < 0
  }

  // Caret : ^X.Y.Z → >=X.Y.Z <(X+1).0.0 (sauf si X=0, alors <0.(Y+1).0)
  if (trimmed.startsWith('^')) {
    const base = parseSemVer(trimmed.slice(1))
    if (!base) return false
    const lower = { ...base, prerelease: null }
    let upper: SemVer
    if (base.major === 0) {
      if (base.minor === 0) {
        upper = { major: 0, minor: 0, patch: base.patch + 1, prerelease: null }
      } else {
        upper = { major: 0, minor: base.minor + 1, patch: 0, prerelease: null }
      }
    } else {
      upper = { major: base.major + 1, minor: 0, patch: 0, prerelease: null }
    }
    return compareSemVer(current, lower) >= 0 && compareSemVer(current, upper) < 0
  }

  // Tilde : ~X.Y.Z → >=X.Y.Z <X.(Y+1).0
  if (trimmed.startsWith('~')) {
    const base = parseSemVer(trimmed.slice(1))
    if (!base) return false
    const lower = { ...base, prerelease: null }
    const upper: SemVer = { major: base.major, minor: base.minor + 1, patch: 0, prerelease: null }
    return compareSemVer(current, lower) >= 0 && compareSemVer(current, upper) < 0
  }

  // >=X.Y.Z
  if (trimmed.startsWith('>=')) {
    const base = parseSemVer(trimmed.slice(2))
    if (!base) return false
    return compareSemVer(current, base) >= 0
  }

  // <X.Y.Z
  if (trimmed.startsWith('<')) {
    const base = parseSemVer(trimmed.slice(1))
    if (!base) return false
    return compareSemVer(current, base) < 0
  }

  // X.Y.x ou X.x ou simple X.Y.Z
  if (trimmed.endsWith('.x')) {
    const baseStr = trimmed.slice(0, -2)
    const base = parseSemVer(baseStr + '.0')
    if (!base) return false
    const upper: SemVer =
      trimmed.startsWith('0.') && !trimmed.startsWith('0.0.')
        ? { major: 0, minor: base.minor + 1, patch: 0, prerelease: null }
        : { major: base.major + (trimmed.startsWith('0.') ? 0 : 1), minor: 0, patch: 0, prerelease: null }
    return compareSemVer(current, base) >= 0 && compareSemVer(current, upper) < 0
  }

  // Égalité exacte
  const exact = parseSemVer(trimmed)
  if (!exact) return false
  return compareSemVer(current, exact) === 0
}
