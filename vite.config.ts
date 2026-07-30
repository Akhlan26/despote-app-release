import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import electron from 'vite-plugin-electron/simple'
import fs from 'node:fs'
import path from 'node:path'

// Modules natifs (bindings .node) : ne jamais les laisser le bundler (Rolldown
// depuis Vite 8, ex-Rollup) les inliner comme s'ils étaient du JS — ils
// doivent rester de vrais `require()` résolus par Node/Electron au runtime.
// @napi-rs/keyring ne charge pas son binding directement : son index.js fait
// `require('@napi-rs/keyring-<plateforme>')` selon process.platform/arch (ex.
// @napi-rs/keyring-win32-x64-msvc sur Windows) — Rolldown trace CE require
// implicite et essaie de parser le .node qu'il trouve comme du JS, provoquant
// une erreur de build ("stream did not contain valid UTF-8") tant que ce
// sous-paquet n'est pas, lui aussi, explicitement externalisé. Un préfixe
// plutôt qu'un nom exact : couvre toutes les plateformes que le paquet peut
// résoudre (utile si l'app tourne un jour aussi en ARM64), pas seulement
// win32-x64-msvc.
const nativeModules = [
  'better-sqlite3-multiple-ciphers',
  '@napi-rs/keyring',
  /^@napi-rs\/keyring-/,
  // ssh2 (module 03, sources SFTP) charge en option cpu-features/sshcrypto.node
  // pour accélérer sa crypto — même mécanisme que ci-dessus, avec repli JS pur
  // si le binding est absent (cf. Journal des écarts de
  // 03_MODULE_SOURCES_LEGITIMES.md, scripts d'install volontairement non
  // approuvés). Sans cette externalisation, Rolldown tente d'inliner le
  // binding manquant et casse le build ("stream did not contain valid UTF-8").
  'ssh2',
  'ssh2-sftp-client',
  'cpu-features',
]

export default defineConfig({
  plugins: [
    react(),
    {
      name: 'copy-plugin-manifests',
      writeBundle() {
        const outDir = path.join(import.meta.dirname, 'dist-electron', 'plugins')
        const srcDir = path.join(import.meta.dirname, 'plugins')
        if (!fs.existsSync(srcDir)) return
        for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
          if (!entry.isDirectory()) continue
          const manifestSrc = path.join(srcDir, entry.name, 'manifest.json')
          if (!fs.existsSync(manifestSrc)) continue
          const manifestDest = path.join(outDir, entry.name, 'manifest.json')
          fs.mkdirSync(path.dirname(manifestDest), { recursive: true })
          fs.copyFileSync(manifestSrc, manifestDest)
        }
      },
    },
    electron({
      main: {
        entry: (() => {
          const base: Record<string, string> = { main: 'electron/main.ts' }
          const pluginDir = path.join(import.meta.dirname, 'plugins')
          if (!fs.existsSync(pluginDir)) return base
          for (const dirent of fs.readdirSync(pluginDir, { withFileTypes: true })) {
            if (!dirent.isDirectory()) continue
            const idx = path.join(pluginDir, dirent.name, 'index.ts')
            if (fs.existsSync(idx)) base[`plugins/${dirent.name}/index`] = idx
          }
          return base
        })(),
        vite: {
          build: {
            // PAS de emptyOutDir ici : main et preload sont deux builds Vite
            // indépendants qui écrivent dans le même dist-electron/. En dev
            // (rebuild incrémental à chaque sauvegarde), modifier main.ts
            // seul ne redéclenche QUE le build main — un emptyOutDir ici
            // viderait aussi preload.js sans le reconstruire, laissant
            // window.despote undefined jusqu'au prochain edit de preload.ts
            // (vérifié en pratique : plantage total au démarrage). Le
            // nettoyage des bundles orphelins (accumulés sur des dizaines de
            // rebuilds) se fait une fois au lancement de `npm run dev` via le
            // script "predev", pas à chaque rebuild individuel.
            //
            // Depuis Vite 8, le bundler par défaut est Rolldown : la clé de
            // config effective devient `rolldownOptions` (`rollupOptions` est
            // silencieusement ignorée — vérifié en pratique, le build
            // "réussissait" sans jamais appliquer `external` avant ce
            // changement de clé, cf. le commentaire de vite-plugin-electron
            // sur ce point).
            rolldownOptions: {
              external: nativeModules,
            },
          },
        },
      },
      preload: {
        input: 'electron/preload.ts',
      },
    }),
  ],
})
