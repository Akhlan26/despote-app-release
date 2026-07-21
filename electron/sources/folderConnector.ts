import fs from 'node:fs/promises'
import path from 'node:path'
import { AUDIO_EXTENSIONS } from './audioExtensions'

export interface LocalAudioFile {
  absolutePath: string
}

// Couvre aussi bien un dossier local qu'un lecteur réseau déjà monté par
// Windows (lettre de lecteur ou chemin UNC) : aucune différence côté Node,
// c'est justement l'intérêt de ce connecteur (§2 du doc — "zéro credential à
// gérer côté app, Windows s'en occupe").
export async function listFolderAudioFiles(rootPath: string): Promise<LocalAudioFile[]> {
  const files: LocalAudioFile[] = []

  async function walk(dir: string): Promise<void> {
    const entries = await fs.readdir(dir, { withFileTypes: true })
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        await walk(full)
      } else if (entry.isFile() && AUDIO_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
        files.push({ absolutePath: full })
      }
    }
  }

  await walk(rootPath)
  return files
}
