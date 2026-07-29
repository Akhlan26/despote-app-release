# Déspote Hi-Fi — AGENTS.md

> État du code vérifié le 28/07/2026. Fichier compagnon de `CLAUDE.md` (invariants + pointeurs documentaires). Ici : uniquement ce qu'un agent devinerait mal.

## Commandes

```
npm run dev              # Vite (Electron + renderer en hot-reload)
npm run build            # tsc -b && vite build
npm run typecheck        # tsc -b --noEmit
npm run test             # node --test (tests unitaires main-process)
npm run security-check   # node scripts/security-check.mjs (npm audit + dépréciations)
npm run maintenance      # security-check → audit.ps1 → rappel spotdl
npm run dist             # fetch-spotdl → build → electron-builder (pas de publish)
npm run release          # fetch-spotdl → build → scanSecrets → publish GitHub
```

- Pas de lint/format configuré (pas d'ESLint, pas de Prettier). TypeScript fait office de premier garde-fou via `strict: true` + `noUnusedLocals` + `noUnusedParameters`.
- `postinstall` rebuild `better-sqlite3-multiple-ciphers` pour l'ABI Electron. En CI (`ubuntu-latest`), on refait `npm rebuild better-sqlite3-multiple-ciphers` après `npm ci` pour l'ABI Node vanilla (les tests unitaires tournent sans Electron).

## Node

- `.nvmrc` : **Node 24**. Le lockfile est `package-lock.json` (npm, pas pnpm/yarn).

## Architecture

- App Electron + React **mono-package** (pas de monorepo).
- **`electron/`** = main process : IPC handlers, DB, auth OAuth, downloads (spotDL), backup/restore, sources (SFTP/dossier local), dédoublonnage, profils.
- **`src/`** = renderer React : composants, hooks, vues (bibliothèque, playlists, artistes, albums, paramètres).
- **`tests/`** = Playwright E2E (lancement Electron via `_electron.launch()`).
- **`scripts/`** = outils (audit, security-check, scanSecrets, fetch-spotdl, maintenance, install-hooks).
- **`vendor/spotdl/spotdl.exe`** = spotDL 4.5.2 PyInstaller (SHA256 épinglé, bundlé via `extraResources`). En dev, `spotdlRunner.ts` utilise `python -m spotdl` — l'exe n'est téléchargé que pour `npm run dist/release`.
- Le renderer communique avec le main process **uniquement** via `window.despote` (contextBridge dans `electron/preload.ts`) — jamais d'appel API tiers direct depuis le renderer.

## Tests

- Playwright config : **serial** (`workers: 1`), `tests/` comme testDir, 30s timeout. Lancement avec `npx playwright test`.
- Un seul test file : `npx playwright test tests/dedup.spec.ts`
- Chaque test lance une instance Electron neuve avec `--user-data-dir` pointant vers un dossier temp (jamais `%APPDATA%`). `helpers.ts:launchApp()` gère ça.
- `DESPOTE_E2E_SEED=1` (posé automatiquement par `launchApp`) expose `e2e:seedTrack`, `e2e:seedManyTracks`, etc. dans le preload — le seul moyen de peupler la DB sans vrai compte Spotify (OAuth indisponible en test).
- Les tests unitaires (`node --test`) s'exécutent sur le main process sans Electron — d'où le rebuild better-sqlite3 pour Node vanilla en CI.

## Pièges de build

- **Modules natifs** (`better-sqlite3-multiple-ciphers`, `@napi-rs/keyring`, `ssh2`, `cpu-features`) doivent être dans `rolldownOptions.external` (Vite 8 → Rolldown, pas Rollup — `rollupOptions` est ignoré silencieusement).
- **Pas de `emptyOutDir`** dans le build `main` de vite-plugin-electron (sinon le build incrémental de `main.ts` efface `preload.js`).
- `predev` nettoie `dist-electron/` avant chaque `npm run dev` pour éviter l'accumulation de bundles orphelins.

## Sécurité

- La règle absolue : `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false` sur toute `BrowserWindow`. L'audit.ps1 le vérifie (check 1).
- Secrets stockés via `@napi-rs/keyring` (Credential Manager Windows) ou SQLCipher. **Jamais** dans le bundle renderer ni dans les logs.
- Le Client ID Spotify dans `.env` est en clair **intentionnel** (PKCE public, RFC 7636). Ne jamais le flaguer comme fuite.
- Un hook **pre-push** (pas pre-commit) lance `audit.ps1` automatiquement. Installation : `powershell -ExecutionPolicy Bypass -File scripts/install-hooks.ps1`.
- Avant release : `npm run release` exécute `scanSecrets.mjs` qui scanne `dist/` et `dist-electron/` pour des tokens connus (GitHub, AWS, Stripe, etc.).

## Conventions

- Tout le code et les commentaires sont en français (hérité du projet).
- Les tests unitaires du main process sont colocalisés avec leur module (ex. `electron/db/migrations.test.ts`, `electron/backup/backupErrors.test.ts`). Les tests E2E Playwright sont dans `tests/`.
- `DESPOTE_PHASE1.md` dans `docs/` contient la méthode de dev (rituel des 5 failles, workflow d'audit, séquencement).
- Phase 3 est **documentée uniquement** (docs `10_*.md` → `16_*.md`), zéro code. 5 questions ouvertes dont 2 bloquantes — ne pas coder sans les lever avec l'utilisateur.

## Graphify

Un knowledge graph existe dans `graphify-out/` (gitignoré). Pour les questions sur le codebase, utiliser `graphify query`, `graphify path`, ou `graphify explain` avant de faire du grep brut. Après modification de code, `graphify update .` met à jour le graphe.
