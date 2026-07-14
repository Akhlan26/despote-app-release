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
