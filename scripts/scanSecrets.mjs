#!/usr/bin/env node
// scripts/scanSecrets.mjs — Déspote Hi-Fi
// Gate avant publication publique (npm run release, cf. package.json) : le
// binaire packagé part vers despote-app-release, un repo GitHub PUBLIC (voir
// CLAUDE.md — code source dans despote-app, privé, jamais touché par ce
// script). Scanne dist/ et dist-electron/ (le JS qui finit dans l'asar) à la
// recherche de formats de clé/token connus, AVANT que electron-builder ne
// package et publie quoi que ce soit.
//
// ponytail: liste de préfixes connus (GitHub, Google, AWS, Slack, Stripe,
// style OpenAI) — ne détecte pas un format de clé inconnu/sur-mesure (ex. une
// future clé Genius/Musixmatch sans préfixe fixe). Le vrai garde-fou reste
// l'invariant CLAUDE.md "aucun appel API tiers depuis le renderer" : ce
// script n'est qu'un filet de sécurité, pas une preuve d'absence de secret.
// À étendre avec le préfixe exact si un jour une clé de ce type est intégrée.

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const SCAN_DIRS = ['dist', 'dist-electron']

const PATTERNS = [
  { name: 'GitHub token', re: /gh[pousr]_[A-Za-z0-9]{36,}/ },
  { name: 'Google API key', re: /AIza[0-9A-Za-z\-_]{35}/ },
  { name: 'AWS Access Key ID', re: /AKIA[0-9A-Z]{16}/ },
  { name: 'Slack token', re: /xox[baprs]-[A-Za-z0-9-]{10,}/ },
  { name: 'Stripe live key', re: /sk_live_[0-9a-zA-Z]{24,}/ },
  { name: 'Clé style OpenAI/générique sk-', re: /sk-[A-Za-z0-9]{20,}/ },
]

function walk(dir) {
  let files = []
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    const st = statSync(full)
    if (st.isDirectory()) files = files.concat(walk(full))
    else if (/\.(js|mjs|cjs|html)$/.test(entry)) files.push(full)
  }
  return files
}

let found = []
for (const dir of SCAN_DIRS) {
  let files
  try {
    files = walk(dir)
  } catch {
    continue // dossier pas encore buildé — appelé après `npm run build`, ne devrait pas arriver
  }
  for (const file of files) {
    const content = readFileSync(file, 'utf8')
    for (const { name, re } of PATTERNS) {
      const match = content.match(re)
      if (match) found.push({ file, name, sample: match[0].slice(0, 12) + '…' })
    }
  }
}

if (found.length > 0) {
  console.error('✗ Secret potentiel détecté avant publication — annulé.\n')
  for (const f of found) console.error(`  ${f.name} dans ${f.file} (${f.sample})`)
  console.error('\nRetire la clé, vérifie qu\'elle transite uniquement par le main process')
  console.error('(jamais import.meta.env / bundle renderer, cf. CLAUDE.md), puis relance.')
  process.exit(1)
}

console.log('✓ scanSecrets : rien trouvé sur les formats de clé connus.')
