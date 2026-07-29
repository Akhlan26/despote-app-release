import { app } from 'electron'
import path from 'node:path'
import { sanitizeFilename } from './sanitize'
import { getActiveProfile } from '../profiles/activeProfile'
import { LEGACY_PROFILE_ID } from '../profiles/profileStore'

export function getMusicRoot(): string {
  const profile = getActiveProfile()
  if (profile.id === LEGACY_PROFILE_ID) {
    return path.join(app.getPath('music'), 'Despote Hi-Fi')
  }
  return path.join(app.getPath('music'), 'Despote Hi-Fi', `${sanitizeFilename(profile.name)}-${profile.id.slice(0, 6)}`)
}

export function getStagingRoot(): string {
  return path.join(app.getPath('temp'), 'despote-hifi-staging', getActiveProfile().id)
}
