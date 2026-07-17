import { chromium } from 'playwright-core'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

// Régénère build/icon.ico (Windows, toutes tailles) et build/icon.png (256px,
// icône de fenêtre en dev, cf. main.ts) à partir de build/icon-source.svg —
// relancer ce script après toute modification du SVG. Rendu par Chromium
// (playwright-core, déjà installé pour les tests E2E) plutôt qu'une nouvelle
// dépendance de conversion SVG->PNG.
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const SVG_PATH = path.join(__dirname, 'icon-source.svg')
const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256]

async function renderPng(browser, size) {
  const page = await browser.newPage({ viewport: { width: size, height: size } })
  await page.goto(pathToFileURL(SVG_PATH).href)
  const buffer = await page.screenshot()
  await page.close()
  return buffer
}

// Format ICO minimal (ICONDIR + ICONDIRENTRY[] + données PNG) : les lecteurs
// Windows acceptent des images PNG directement dans un .ico depuis Vista —
// pas besoin de ré-encoder en BMP/masque AND.
function packIco(pngBuffers, sizes) {
  const count = pngBuffers.length
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0) // reserved
  header.writeUInt16LE(1, 2) // type = icon
  header.writeUInt16LE(count, 4)

  const entries = Buffer.alloc(16 * count)
  let offset = 6 + 16 * count
  const dataParts = []

  for (let i = 0; i < count; i++) {
    const size = sizes[i]
    const png = pngBuffers[i]
    const entryOffset = i * 16
    entries.writeUInt8(size >= 256 ? 0 : size, entryOffset + 0) // width (0 = 256)
    entries.writeUInt8(size >= 256 ? 0 : size, entryOffset + 1) // height
    entries.writeUInt8(0, entryOffset + 2) // color count (0 = true color)
    entries.writeUInt8(0, entryOffset + 3) // reserved
    entries.writeUInt16LE(1, entryOffset + 4) // color planes
    entries.writeUInt16LE(32, entryOffset + 6) // bits per pixel
    entries.writeUInt32LE(png.length, entryOffset + 8) // taille des données
    entries.writeUInt32LE(offset, entryOffset + 12) // offset des données
    dataParts.push(png)
    offset += png.length
  }

  return Buffer.concat([header, entries, ...dataParts])
}

const browser = await chromium.launch()
const pngBuffers = []
for (const size of ICO_SIZES) {
  pngBuffers.push(await renderPng(browser, size))
  console.log(`Rendu ${size}x${size}`)
}
await browser.close()

fs.writeFileSync(path.join(__dirname, 'icon.ico'), packIco(pngBuffers, ICO_SIZES))
console.log('Écrit : build/icon.ico')

const largeIndex = ICO_SIZES.indexOf(256)
fs.writeFileSync(path.join(__dirname, 'icon.png'), pngBuffers[largeIndex])
console.log('Écrit : build/icon.png')
