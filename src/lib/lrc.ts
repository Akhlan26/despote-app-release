export interface LyricLine {
  time: number
  text: string
}

// Format LRC standard : des lignes `[mm:ss.xx]texte`, parfois plusieurs
// horodatages sur une même ligne (répétitions). Les balises de métadonnées
// ([ar:...], [ti:...]) n'ont pas ce format numérique et sont ignorées
// naturellement (aucun match du regex de temps).
const TIME_TAG = /\[(\d{2}):(\d{2})(?:[.:](\d{2,3}))?\]/g

export function parseLrc(raw: string): LyricLine[] {
  const lines: LyricLine[] = []

  for (const line of raw.split('\n')) {
    const matches = [...line.matchAll(TIME_TAG)]
    if (matches.length === 0) continue

    const text = line.replace(TIME_TAG, '').trim()
    for (const m of matches) {
      const minutes = Number(m[1])
      const seconds = Number(m[2])
      const fraction = m[3] ? Number(m[3].padEnd(3, '0')) / 1000 : 0
      lines.push({ time: minutes * 60 + seconds + fraction, text })
    }
  }

  return lines.sort((a, b) => a.time - b.time)
}

// Index de la ligne active pour un temps de lecture donné (dernière ligne
// dont le timestamp est <= currentTime), ou -1 si aucune parole encore.
export function activeLyricIndex(lines: LyricLine[], currentTime: number): number {
  let index = -1
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].time <= currentTime) index = i
    else break
  }
  return index
}
