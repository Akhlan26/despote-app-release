import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import electron from 'vite-plugin-electron/simple'

// Modules natifs (bindings .node) : ne jamais les laisser esbuild/rollup les
// inliner comme s'ils étaient du JS — ils doivent rester de vrais `require()`
// résolus par Node/Electron au runtime.
const nativeModules = ['better-sqlite3-multiple-ciphers', '@napi-rs/keyring']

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
            rollupOptions: {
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
