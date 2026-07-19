// Self-check du moteur de dédoublonnage — zéro framework (doc §5 : moteur
// testable unitairement). Lance directement : `node electron/library/dedupEngine.test.ts`
// (Node ≥ 23 strippe les types TS nativement). Échoue bruyamment si une
// invariante casse ; silencieux et exit 0 si tout passe.

import assert from 'node:assert/strict'
import {
  jaroWinkler,
  normalizeTitle,
  normalizeArtist,
  scorePair,
  findDuplicateCandidates,
  LIKELY_THRESHOLD,
  REVIEW_THRESHOLD,
  type DedupTrack,
} from './dedupEngine.ts'

// --- Jaro-Winkler : bornes ---
assert.equal(jaroWinkler('martha', 'martha'), 1, 'identiques → 1')
assert.equal(jaroWinkler('', ''), 1, 'deux vides → 1')
assert.equal(jaroWinkler('abc', ''), 0, 'un vide → 0')
assert.ok(jaroWinkler('martha', 'marhta') > 0.9, 'quasi-identiques → haut')
assert.ok(jaroWinkler('abcde', 'xyzuv') < 0.4, 'disjoints → bas')

// --- Normalisation titre : le bruit tombe, l'affichage reste intact ailleurs ---
assert.equal(normalizeTitle('Bohemian Rhapsody - Remastered 2011'), 'bohemian rhapsody')
assert.equal(normalizeTitle('Get Lucky (feat. Pharrell Williams)'), 'get lucky')
assert.equal(normalizeTitle('Something [Live at Wembley]'), 'something')
assert.equal(normalizeTitle('Éléphant'), 'elephant', 'diacritiques retirés pour le matching')

// --- Normalisation artiste : ordre des feat. indifférent (doc §4) ---
assert.equal(
  normalizeArtist('Daft Punk feat. Pharrell Williams'),
  normalizeArtist('Pharrell Williams, Daft Punk'),
  'A feat. B == B, A',
)

// --- Vrai doublon : remaster vs original, même artiste, ~même durée ---
const dup = scorePair(
  { id: 1, title: 'Bohemian Rhapsody - Remastered 2011', artist: 'Queen', duration: 355 },
  { id: 2, title: 'Bohemian Rhapsody', artist: 'Queen', duration: 354 },
)
assert.ok(dup.score >= LIKELY_THRESHOLD, `vrai doublon attendu ≥ ${LIKELY_THRESHOLD}, obtenu ${dup.score}`)

// --- Faux ami : Live vs studio, titres normalisés identiques MAIS durée très
// différente → doit tomber en zone "à vérifier", jamais en "très probable". ---
const live = scorePair(
  { id: 3, title: 'Song (Live)', artist: 'Band', duration: 300 },
  { id: 4, title: 'Song', artist: 'Band', duration: 200 },
)
assert.ok(
  live.score >= REVIEW_THRESHOLD && live.score < LIKELY_THRESHOLD,
  `faux ami attendu en [${REVIEW_THRESHOLD}, ${LIKELY_THRESHOLD}[, obtenu ${live.score}`,
)

// --- Pistes clairement différentes : exclues ---
const diff = scorePair(
  { id: 5, title: 'Purple Rain', artist: 'Prince', duration: 520 },
  { id: 6, title: 'Smells Like Teen Spirit', artist: 'Nirvana', duration: 301 },
)
assert.ok(diff.score < REVIEW_THRESHOLD, `pistes différentes attendues < ${REVIEW_THRESHOLD}, obtenu ${diff.score}`)

// --- findDuplicateCandidates : blocking correct, paires canoniques a<b, tri ---
const library: DedupTrack[] = [
  { id: 10, title: 'Bohemian Rhapsody', artist: 'Queen', duration: 354 },
  { id: 11, title: 'Bohemian Rhapsody - Remastered 2011', artist: 'Queen', duration: 355 },
  { id: 12, title: 'Purple Rain', artist: 'Prince', duration: 520 },
  { id: 13, title: 'Get Lucky (feat. Pharrell Williams)', artist: 'Daft Punk', duration: 369 },
  { id: 14, title: 'Get Lucky', artist: 'Daft Punk, Pharrell Williams', duration: 369 },
]
const pairs = findDuplicateCandidates(library)
for (const p of pairs) assert.ok(p.a < p.b, 'paire canonique a<b')
const has = (x: number, y: number) => pairs.some((p) => p.a === x && p.b === y)
// Les deux vrais doublons sont détectés (Bohemian remaster + Get Lucky feat.).
assert.ok(has(10, 11), 'doublon Bohemian Rhapsody détecté')
assert.ok(has(13, 14), 'doublon Get Lucky détecté')
// Trié par score décroissant, et la meilleure paire est "très probable".
assert.ok(pairs[0].score >= LIKELY_THRESHOLD && pairs[0].band === 'likely', 'tête de liste = likely')
for (let i = 1; i < pairs.length; i++) assert.ok(pairs[i - 1].score >= pairs[i].score, 'tri décroissant')
// Purple Rain (seul dans son bucket de durée) ne matche personne.
assert.ok(!pairs.some((p) => p.a === 12 || p.b === 12), 'Purple Rain non apparié')

console.log(`OK — ${pairs.length} paires détectées, toutes les assertions passent.`)
