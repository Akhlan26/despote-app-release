// Self-check test manuel #8 du module (03_MODULE_SOURCES_LEGITIMES.md §5) :
// un titre/artiste/album malveillant venant des tags d'un fichier importé
// (ou du nom distant SFTP) ne doit jamais permettre d'écrire hors de
// getMusicRoot(). scanImport.ts sanitize chaque segment (artiste/album/
// titre) séparément avec sanitizeFilename AVANT path.join — c'est cette
// construction qu'on vérifie ici, sans reproduire sanitizeFilename lui-même
// (déjà réutilisé tel quel, pas réécrit). Zéro framework, même modèle que
// backupErrors.test.ts. Lance directement :
// `node electron/sources/pathSafety.test.ts`

import assert from 'node:assert/strict'
import path from 'node:path'
import { sanitizeFilename } from '../download/sanitize.ts'

const musicRoot = 'C:\\Music\\Despote Hi-Fi'

function buildTrackPath(artist: string, album: string, title: string, ext: string): string {
  const finalDir = path.join(musicRoot, sanitizeFilename(artist), sanitizeFilename(album))
  return path.join(finalDir, `${sanitizeFilename(title)}${ext}`)
}

const maliciousInputs = ['..\\..\\evil', '../../evil', '..', '../..', String.raw`C:\Windows\System32\evil`]

for (const evil of maliciousInputs) {
  for (const [artist, album, title] of [
    [evil, 'Album', 'Titre'],
    ['Artiste', evil, 'Titre'],
    ['Artiste', 'Album', evil],
  ] as const) {
    const result = buildTrackPath(artist, album, title, '.mp3')
    assert.ok(
      result.startsWith(musicRoot + path.sep),
      `Chemin échappé de musicRoot pour (${artist}, ${album}, ${title}) → ${result}`,
    )
  }
}

console.log('pathSafety self-check: OK')
