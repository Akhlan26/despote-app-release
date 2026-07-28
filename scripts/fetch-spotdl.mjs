import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

// Exécutable spotDL autonome (PyInstaller, aucun Python système requis) —
// bundlé dans l'export Windows (electron-builder extraResources, cf.
// package.json) pour que l'utilisateur final n'ait rien à installer
// lui-même (voir CLAUDE.md). En dev, spotdlRunner.ts continue d'utiliser
// `python -m spotdl` (inchangé) : ce script ne concerne que `npm run dist`.
const SPOTDL_VERSION = '4.5.2'
const DOWNLOAD_URL = `https://github.com/spotDL/spotify-downloader/releases/download/v${SPOTDL_VERSION}/spotdl-${SPOTDL_VERSION}-win32.exe`

// Épinglée après la première exécution de ce script (empreinte de l'exe
// officiel téléchargé le 25/07/2026) : détecte un asset corrompu ou substitué
// à une future exécution (nouvelle machine, CI, cache vidé) — un binaire tiers
// exécuté avec les mêmes privilèges que l'utilisateur mérite cette vérification,
// même en HTTPS (protège contre une release GitHub compromise après coup, pas
// seulement un MITM réseau).
// MAJ 25/07/2026 : 4.5.0 -> 4.5.2 (4.5.1 plantait au démarrage sur Python 3.10 -
// yt-dlp levait son avertissement de dépréciation comme une erreur fatale,
// corrigé en 4.5.2 ; providers Piped/AZLyrics/Bandcamp de nouveau fonctionnels).
const EXPECTED_SHA256 = '4490ae3b38c4321173e17975a9990a130cf9a9aea8132ee2978afecefbeeb477'
// Audit 22/07/2026 : validation déjà en place (voir sha256File / download()
// ci-dessous) — vérifiée sur le fichier déjà présent et sur le téléchargement
// frais, échec = fichier supprimé + exit(1). Rien à ajouter ici.

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const vendorDir = path.join(__dirname, '..', 'vendor', 'spotdl')
const targetPath = path.join(vendorDir, 'spotdl.exe')

function sha256File(filePath) {
  const hash = crypto.createHash('sha256')
  hash.update(fs.readFileSync(filePath))
  return hash.digest('hex')
}

async function download() {
  fs.mkdirSync(vendorDir, { recursive: true })

  if (fs.existsSync(targetPath)) {
    const digest = sha256File(targetPath)
    if (!EXPECTED_SHA256 || digest === EXPECTED_SHA256) {
      console.log(`spotdl.exe déjà présent et valide (sha256 ${digest.slice(0, 12)}...) — pas de retéléchargement.`)
      return
    }
    console.log('spotdl.exe présent mais empreinte différente de celle épinglée — retéléchargement.')
  }

  console.log(`Téléchargement de spotDL ${SPOTDL_VERSION} (~44 Mo) depuis ${DOWNLOAD_URL}...`)
  const res = await fetch(DOWNLOAD_URL, { redirect: 'follow' })
  if (!res.ok) {
    throw new Error(`Échec du téléchargement (HTTP ${res.status}) : ${DOWNLOAD_URL}`)
  }
  const buffer = Buffer.from(await res.arrayBuffer())
  fs.writeFileSync(targetPath, buffer)

  const digest = sha256File(targetPath)
  if (EXPECTED_SHA256 && digest !== EXPECTED_SHA256) {
    fs.rmSync(targetPath)
    throw new Error(
      `Empreinte SHA-256 inattendue pour spotdl.exe (obtenu ${digest}, attendu ${EXPECTED_SHA256}) — fichier supprimé, build interrompu.`,
    )
  }

  console.log(`Téléchargé : ${targetPath}`)
  console.log(`SHA-256 : ${digest}`)
  if (!EXPECTED_SHA256) {
    console.log(
      "Aucune empreinte épinglée pour l'instant — reporte cette valeur dans EXPECTED_SHA256 (scripts/fetch-spotdl.mjs) pour verrouiller les prochains téléchargements.",
    )
  }
}

download().catch((err) => {
  console.error(err.message)
  process.exit(1)
})
