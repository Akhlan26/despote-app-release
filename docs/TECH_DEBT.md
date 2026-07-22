# Dette technique — diagnostic (audit du 22/07/2026)

> Ce fichier ne contient QUE du diagnostic (P2 de l'audit sécurité/maintenabilité/
> perf). Aucun des points ci-dessous n'a été implémenté — à planifier séparément.

## A. Circularité profileStore ↔ activeProfile

**Constat : pas de circularité.** `electron/profiles/activeProfile.ts` n'importe
strictement rien (module autonome, juste deux variables de process : le profil
actif et un flag `switchingProfile`). `electron/profiles/profileStore.ts`
n'importe pas `activeProfile.ts` non plus — c'est `main.ts` qui orchestre les
deux côte à côte. Aucune action à prévoir ici, le découplage est déjà correct.

## B. main.ts — plan de découpage IPC

`electron/main.ts` fait ~1000 lignes et enregistre ~70 canaux IPC
(`ipcMain.handle`/`.on`) au même niveau que le cycle de vie de `BrowserWindow`.
Domaines identifiés (comptage par préfixe de canal) :

| Domaine    | Préfixe      | Handlers (≈) | Dépendances partagées |
|------------|--------------|--------------|------------------------|
| App        | `app:`       | 5            | `mainWindow`, `app.isPackaged` |
| Profiles   | `profiles:`  | 11           | `mainWindow`, `setActiveProfile`/`activeProfile.ts` |
| DB         | `db:`        | 1            | `getDb`/`closeDb` |
| Auth       | `auth:`      | 6            | `REDIRECT_URI`, config OAuth |
| Settings   | `settings:`  | 2            | — |
| Library    | `library:`   | ~16          | `getDb`, cache pochettes |
| Dedup      | `dedup:`     | 3            | `assertId` (garde locale à main.ts) |
| Download   | `download:`  | 12           | `mainWindow.webContents.send` (progress), `isDownloading`/`startQueueProcessing` |
| Backup     | `backup:`    | 5            | `mainWindow` (progress) |
| Sources    | `sources:`   | 4            | — |
| Update     | `update:`    | 2            | `autoUpdater` |
| Test (E2E) | `test:`      | 2            | double garde `!app.isPackaged && DESPOTE_E2E_SEED===1` |

La dépendance partagée la plus transversale est `mainWindow` (32 usages dans
le fichier, essentiellement pour `webContents.send` — progress téléchargement,
backup, etc.). `assertId`/`assertNonEmptyString` sont des gardes locales à
`main.ts`, actuellement seulement utilisées par `dedup:*`.

**Proposition (non implémentée) :** un fichier par domaine sous
`electron/ipc/handlers/*.ts` (ex. `profiles.ts`, `download.ts`, `library.ts`…),
chacun exportant `registerHandlers(ipcMain, ctx)` où `ctx` porte l'accès à
`mainWindow` (probablement un getter, puisque la fenêtre est créée après le
enregistrement des handlers) et les gardes partagées (`assertId` deviendrait un
module `electron/ipc/assert.ts` plutôt qu'une déclaration locale à `main.ts`).
`main.ts` ne garderait que le cycle de vie Electron (`app.whenReady`,
création de `BrowserWindow`, `autoUpdater`) + un appel à chaque
`registerHandlers`.

## C. Bundle Vite — manualChunks

`vite.config.ts` ne configure **que** le build main/preload Electron (plugin
`vite-plugin-electron`) — aucun bloc `build.rollupOptions`/`rolldownOptions`
pour le renderer (`src/`), donc `manualChunks` n'est pas configuré du tout et
le renderer part sur un seul bundle par défaut.

Chunks pertinents à séparer si la taille du bundle devient un problème :
- `vendor-react` : `react`, `react-dom` (gros, change rarement, bon candidat
  de cache long terme).
- `vendor-ui` : `lucide-react` (bibliothèque d'icônes, potentiellement lourde
  si beaucoup d'icônes importées) + `@tanstack/react-virtual`.
- reste de `src/` : code applicatif, change à chaque release donc pas
  intéressant à isoler du point de vue cache.

## D. logError — redaction des chemins absolus

`redactHomeDir` est défini **localement** dans
`electron/download/spotdlRunner.ts` (ligne 79) et seulement appliqué à deux
endroits, tous les deux liés à spotDL/ffmpeg (stderr de sous-processus,
lignes 457 et 551). `logError` (`electron/lib/errorLog.ts`) écrit
`error.message`/`error.stack` **tels quels**, sans aucune redaction, dans
`error-log.json` (`%APPDATA%/.../logs/`).

`logError` est appelé depuis 16 sites à travers le code (`main.ts` ×5,
`db/connection.ts`, `db/encryptionKey.ts`, `download/downloadManager.ts`,
`download/playlistDownload.ts`, `backup/export.ts`, `backup/restore.ts`,
`sources/scanImport.ts`, `download/spotdlRunner.ts`). En particulier
`uncaughtException`/`unhandledRejection` (`main.ts` lignes 129/133) loggent le
`stack` Node brut, qui contient systématiquement des chemins absolus
(`C:\Users\<nom_utilisateur>\...`) — donc le nom de compte Windows de
l'utilisateur peut finir dans `error-log.json`, un fichier explicitement
accessible depuis Réglages → "Voir les logs d'erreurs" et donc potentiellement
partagé (capture d'écran, copier-coller vers un tiers pour du support).

**Piste (non implémentée) :** déplacer `redactHomeDir` de `spotdlRunner.ts`
vers `lib/errorLog.ts` (ou un module `lib/redact.ts` partagé) et l'appliquer
systématiquement sur `message`/`stack` dans `logError`, avant écriture.
