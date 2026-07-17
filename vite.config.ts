import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import electron from 'vite-plugin-electron/simple'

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
]

export default defineConfig({
  plugins: [
    react(),
    electron({
      main: {
        entry: 'electron/main.ts',
        vite: {
          build: {
            // Vite hash le nom de chaque bundle à chaque build sans jamais
            // nettoyer les anciens par défaut ici — après des dizaines de
            // rebuilds (dev quotidien), dist-electron/ accumule des centaines
            // de bundles orphelins (vérifié en pratique). emptyOutDir vide le
            // dossier avant chaque build, ce qui est sûr : dist-electron/ ne
            // contient que des artefacts générés, jamais de source.
            emptyOutDir: true,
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
