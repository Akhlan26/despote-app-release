# Audit global du dépôt — Déspote Hi-Fi (22/07/2026)

> Audit complet du dépôt (staff engineer + reviewer architecture/sécurité/
> performance + product/UX), pas un bug isolé. Fait suite, le même jour, à
> deux audits ciblés déjà clôturés : `docs/AUDIT_deps-hygiene_2026-07-22.md`
> (hygiène des dépendances) et `docs/AUDIT_player-continuity_2026-07-22.md`
> (bug critique de continuité du lecteur, déjà corrigé, commit `47ea6be`).
> Cet audit ne reproduit pas leur travail — il couvre le reste du dépôt et
> vérifie que leurs correctifs tiennent.

## Méthode

Lecture directe des fichiers critiques (`CLAUDE.md`, `package.json`,
lockfile, `tsconfig.json`, `vite.config.ts`, `.github/workflows/ci.yml`,
`electron/main.ts`, `electron/preload.ts`, `electron/db/*`,
`electron/auth/*`, `scripts/*`, docs de suivi) faite par moi directement.
Le reste du code (~7600 lignes `electron/`, ~5950 lignes `src/`,
~850 lignes `tests/`) a été audité en lecture seule par trois agents en
parallèle, chacun scopé à une tranche (backend Electron, renderer React,
tests/CI/docs), avec pour consigne explicite de ne rapporter que des constats
prouvés par le code, ligne par ligne. Les constats repris ci-dessous ont été
revérifiés par moi (relecture de la ligne citée) avant correction ou
inclusion dans ce rapport.

---

## 1. Cartographie du repo

**Stack** : Electron 43 + React 19, TypeScript 7 (strict), Vite 8/Rolldown,
`better-sqlite3-multiple-ciphers` (SQLCipher), `@napi-rs/keyring` (DPAPI
Windows), `electron-updater`, `ssh2-sftp-client`. App desktop Windows,
usage privé (≤ 25 comptes Spotify, mode Development).

**Structure** :
- `electron/` (main process) : `auth/` (OAuth PKCE), `db/` (connexion
  SQLCipher, schéma, migrations, clé de chiffrement), `download/`
  (orchestration spotDL, file d'attente, téléchargement playlist),
  `sources/` (import dossier/SFTP), `backup/` (export/restore JSON),
  `profiles/` (multi-profil, PIN), `library/` (titres, playlists, dédup),
  `import/` (import Spotify), `spotify/` (client API), `lib/` (utilitaires
  partagés : garde de chemin, log d'erreurs, redaction).
- `src/` (renderer, sandboxé, aucun accès Node direct) : `App.tsx` (racine
  d'état), `components/`, `hooks/`, `views/`, `lib/`.
- `electron/main.ts` (1183 lignes) enregistre ~70 canaux IPC vers
  `electron/preload.ts` (348 lignes, `contextBridge` uniquement).
- `tests/` : suite Playwright E2E (`app.spec.ts`, `dedup.spec.ts`,
  `onboarding.spec.ts`, 31 cas au total) + `helpers.ts`/`testSeed.ts`.
  `electron/**/*.test.ts` : 7 fichiers de tests unitaires (`node --test`).
- `.github/workflows/ci.yml` : job unique `ubuntu-latest` — checkout,
  Node via `.nvmrc`, `npm ci`, `npm run typecheck`, `npm rebuild
  better-sqlite3-multiple-ciphers`, `npm test`, `node scripts/scanSecrets.mjs`.
- `scripts/` : `scanSecrets.mjs` (gate pré-publication, scan de formats de
  clé connus dans `dist/`/`dist-electron/`), `security-check.mjs` (npm
  audit + deps sensibles dépréciées), `fetch-spotdl.mjs` (télécharge
  spotDL, épinglé SHA-256).
- `docs/` : bible Phase 1 (`DESPOTE_PHASE1.md`), index + 7 docs de module
  Phase 2, `TECH_DEBT.md` (dette diagnostiquée non implémentée), les deux
  audits du jour déjà cités.
- Pas d'outil de lint/format configuré (ni ESLint, ni Prettier, ni Biome) —
  `tsc -b --noEmit` en mode strict est le seul contrôle statique.
- `graphify-out/` : graphe de connaissance du dépôt, utilisé pour
  l'orientation tout au long de cet audit (requis par un hook du repo).

---

## 2. Diagnostic global

Code inhabituellement discipliné pour son stade : quasiment chaque décision
de sécurité est justifiée en commentaire (pourquoi, pas quoi), les
invariants de `CLAUDE.md` sont honorés de façon cohérente (isolation
Electron, SQLCipher, PKCE, add-only Spotify, jamais d'auto-merge dédup,
gardes anti-traversée de chemin, secrets uniquement via trousseau natif),
et deux audits menés plus tôt dans la même journée ont déjà corrigé un vrai
bug critique (continuité du lecteur) et une vraie CVE (`fast-uri`). Cet
audit, qui couvre le reste du dépôt (backend téléchargement/sources/backup/
profils, renderer React en entier, couverture de tests, CI, scripts), n'a
trouvé **aucun bug bloquant pour la production dans le périmètre annoncé**.

Les écarts trouvés sont réels mais de portée limitée : une fuite mineure du
nom de compte Windows dans un message d'erreur affiché à l'écran (corrigée),
quelques défauts d'accessibilité (corrigés), deux petits trous de fiabilité
sur des chemins d'erreur secondaires (corrigés), et — le point le plus
structurel — une couverture de tests concentrée sur la logique pure
(classification d'erreurs, sécurité de chemin, moteur de dédoublonnage,
migrations) qui laisse sans aucun test automatisé les chemins les plus
sensibles en pratique : OAuth/refresh token, clé de chiffrement, connecteur
SFTP, orchestration réelle du téléchargement. La suite E2E Playwright qui
existe déjà (31 cas, tous verts — voir §9) ne tourne jamais en CI.

**Réponse aux 3 questions du mandat :**

1. **Prêt pour une mise en production ?** Déjà en production dans le
   périmètre annoncé (v0.1.0/v0.2.0 livrées, usage privé). Pour ce
   périmètre (soi + cercle proche), oui. Pour une distribution plus large,
   non sans les tests manuels différés des modules 01/02/03/06 (déjà
   documentés comme reste-à-faire dans leurs docs respectifs) et sans CI
   Windows/E2E (§8).
2. **Maintenable à moyen terme ?** Oui globalement, mais `main.ts`
   (documenté, `TECH_DEBT.md` §B) et maintenant `App.tsx` (nouvellement
   documenté ici, §6) concentrent une part croissante de l'état/logique
   dans un seul fichier chacun — pas bloquant aujourd'hui, à surveiller.
3. **Suffisamment sûr, testable, robuste ?** Sûr : oui, aucune faille
   structurelle trouvée sur 4 passes de revue croisées (moi + 3 agents).
   Testable : partiellement — excellente discipline sur la logique pure,
   trou net sur l'orchestration I/O et l'auth. Robuste : oui sur le chemin
   nominal ; quelques trous mineurs sur des chemins d'erreur, corrigés
   pendant cet audit.

---

## 3. Problèmes critiques

**Aucun trouvé.** Le seul bug critique découvert aujourd'hui (démontage de
l'élément `<audio>` par le wizard Spotify) avait déjà été corrigé avant le
début de cet audit (commit `47ea6be`, voir
`docs/AUDIT_player-continuity_2026-07-22.md`). L'agent scopé sur le renderer
a spécifiquement recherché d'autres occurrences du même anti-pattern
(composant à état vivant démonté par un rendu parent conditionnel) dans tout
`src/` — aucune autre trouvée.

---

## 4. Problèmes importants

Tous corrigés pendant cet audit sauf mention contraire.

1. **Fuite du nom de compte Windows dans le panneau "Échecs" de l'UI** —
   `electron/download/downloadManager.ts` (`downloadBatch`, chemin par
   défaut de la file principale) construisait son message d'erreur à partir
   du stderr brut de spotDL sans jamais le passer par `redactHomeDir()`,
   contrairement au chemin titre-unique (`spotdlRunner.ts`) qui le fait déjà.
   Plus grave que le gap déjà documenté (`TECH_DEBT.md` §D, log-only) : ici
   le chemin de staging (donc le nom du compte Windows) pouvait s'afficher
   **directement à l'écran**. **Corrigé.**
2. **`electron/lib/errorLog.ts` n'appliquait aucune redaction** —
   `message`/`stack` écrits tels quels dans `error-log.json` (accessible
   depuis Réglages → "Voir les logs d'erreurs", potentiellement partagé
   pour du support). C'était la piste non implémentée de `TECH_DEBT.md` §D.
   **Corrigé** (`redactHomeDir` déplacé dans un module partagé
   `electron/lib/redact.ts`, appliqué dans `logError()`).
3. **6 champs sans label accessible** dans
   `src/components/SourcesSection.tsx` (Nom de la source, Hôte, Port,
   Utilisateur, **Mot de passe**, Dossier distant) — anti-pattern
   placeholder-comme-label, le champ mot de passe étant le plus gênant
   (aucun nom accessible pour un lecteur d'écran ou un gestionnaire de mots
   de passe). **Corrigé** (`aria-label` ajouté sur les 6 champs).
4. **Champ Client ID du wizard d'onboarding** (`OnboardingWizard.tsx`,
   écran 4) sans label, incohérent avec les autres écrans du même
   composant qui utilisent déjà `<label htmlFor>`. **Corrigé** (aligné sur
   le pattern déjà en place à l'écran 3).
5. **3 curseurs `<input type="range">` sans nom accessible** (progression
   ×2 dans `PlayerBar.tsx`/`NowPlayingView.tsx`, volume ×1 dans
   `PlayerBar.tsx`). **Corrigé** (`aria-label`).
6. **`electron/sources/scanImport.ts` — dossier de staging non scopé par
   profil.** Contrairement à `getStagingRoot()` (téléchargement,
   `downloadManager.ts`), déjà scopé par profil depuis l'audit du
   17/07/2026 précisément pour empêcher qu'un profil B ne parcoure `%TEMP%`
   pendant qu'un profil A y a un fichier en transit (session Windows
   partagée), `scanImport.ts` utilisait un dossier global. Même classe de
   fuite inter-profils, appliquée à l'import depuis source (dossier/SFTP)
   plutôt qu'au téléchargement. **Corrigé** (scopé par `getActiveProfile().id`,
   même pattern).
7. **`linkOrCopy` (`electron/download/playlistDownload.ts`) pouvait
   supprimer un fichier playlist valide sans le remplacer** — le code
   supprimait la destination avant de tenter le lien/la copie ; un échec
   transitoire (verrou antivirus, disque plein) sur cette tentative
   laissait la destination vide, y compris si elle contenait un fichier
   valide d'un run précédent. **Corrigé** (fichier temporaire +
   renommage atomique, comme `atomicMove.ts` le fait déjà ailleurs dans le
   projet pour la même classe de problème).
8. **Zéro test automatisé sur les chemins les plus sensibles** :
   OAuth/PKCE/refresh token (`electron/auth/*`), clé de chiffrement
   (`electron/db/encryptionKey.ts`), connecteur SFTP + stockage des
   identifiants (`electron/sources/sftpConnector.ts`, `sourceStore.ts`),
   orchestration réelle du téléchargement (`downloadManager.ts`,
   `spotdlRunner.ts`, `playlistDownload.ts` — seule la classification des
   messages d'erreur est testée). **Non corrigé** — écrire des tests
   n'est pas un "correctif simple et local", voir plan d'action §11.
9. **La suite E2E Playwright (31 cas) ne tourne jamais en CI** —
   `.github/workflows/ci.yml` n'exécute que `node --test` (logique pure).
   Vérifié pendant cet audit que la suite tourne réellement et passe en
   entier dans cet environnement (§9) — la CI a donc une vraie régression
   de couverture facilement comblable, pas un obstacle technique. **Non
   corrigé** (modification de CI documentée comme sujet à valider avec
   l'utilisateur, voir plan d'action).
10. **CI mono-job `ubuntu-latest` pour une app Windows-only** —
    `@napi-rs/keyring` s'appuie sur le Credential Manager Windows,
    `electron-builder` ne cible que `nsis`, et `pathSafety.test.ts` code en
    dur des chemins Windows. Aucune régression spécifique à la plateforme
    cible réelle ne serait attrapée en CI. **Non corrigé** (idem).

---

## 5. Opportunités d'optimisation

- **`src/components/DuplicatesView.tsx`** — la liste des paires de
  doublons n'est pas virtualisée, contrairement à `TrackTable.tsx` qui
  utilise `@tanstack/react-virtual` précisément parce qu'une grosse
  bibliothèque rendait le montage synchrone trop lent. Sur une bibliothèque
  avec beaucoup de doublons détectés, ce montage complet pourrait
  reproduire le même symptôme. Non urgent (volume généralement plus faible
  qu'une bibliothèque complète), à surveiller.
- **`src/components/QueuePanel.tsx`, `PlaylistsGrid.tsx`** — non
  virtualisés, mais volumes attendus faibles ; pas un problème réel en
  l'état.
- **`vite.config.ts`** — aucun `manualChunks` pour le bundle renderer
  (`TECH_DEBT.md` §C, déjà diagnostiqué, non ré-implémenté ici).
- **Aucune étape CI ne lance `npm run dist` / `electron-builder --win`** —
  une régression de packaging ne serait détectée qu'au moment du build de
  release. Gravité mineure (échec bruyant et immédiat en local).
- **`electron/download/playlistDownload.ts` (`worker`)** — une branche
  `throw err` semble morte en pratique (`attemptTrack` n'est censé lever
  que `SpotifyRateLimitedError`) ; code défensif raisonnable, mais sans
  commentaire expliquant pourquoi elle est là si le contrat actuel la rend
  inatteignable. Laissé en l'état (clarté seulement, aucun risque).

---

## 6. Dette technique et architecture

- **`electron/main.ts`** (1183 lignes, ~70 canaux IPC) — déjà documenté et
  chiffré dans `docs/TECH_DEBT.md` §B (plan de découpage par domaine
  proposé, non implémenté). Rien de nouveau à ajouter ici.
- **`src/App.tsx`** (1581 lignes) — **nouveau constat** de cet audit,
  symétrique au précédent côté renderer : porte à peu près tout l'état
  applicatif (lecture, téléchargement, playlists, sources, sauvegarde,
  sync, wizard). Fonctionne, mais tout changement touche un fichier énorme.
  Un découpage par domaine (hooks `useDownloads`, `usePlaylists`,
  `useBackup`...) réduirait le risque de régression croisée. Non bloquant.
- **`src/components/TrackMenu.tsx` / `PlaylistsGrid.tsx`
  (`PlaylistCardMenu`)** — logique d'ouverture/fermeture de menu contextuel
  (clic extérieur + Échap) dupliquée à l'identique. Décision assumée et
  déjà justifiée en commentaire dans le code ("l'abstraction commune
  n'apporterait rien") — pas une régression, juste à revalider si un 3e
  menu apparaît un jour.
- **`src/hooks/useYoutubeCookiesBrowser.ts`** — `COOKIE_BROWSERS` dupliqué
  manuellement depuis la liste équivalente du main process, avec
  commentaire explicite justifiant l'impossibilité de partager (le
  renderer ne peut pas importer `electron/`). Assumé, mais rien ne
  détecterait une divergence silencieuse au build.
- **`electron/backup/backupFormat.test.ts` / `electron/db/migrations.test.ts`**
  exigent l'ABI Electron de `better-sqlite3-multiple-ciphers`, pas l'ABI
  Node — documenté en en-tête de chaque fichier, la CI le gère déjà via une
  étape `npm rebuild` dédiée avant `npm test`. Un contributeur qui lance
  ces deux fichiers juste après `npm install` sans lire l'en-tête tombera
  sur une erreur `NODE_MODULE_VERSION` qu'il pourrait prendre pour un vrai
  bug (vécu concrètement pendant cet audit, voir §9).
- **`electron/download/sanitize.ts::sanitizeFilename()`** — aucune limite
  de longueur. Combiné aux chemins `Artiste/Album/Titre.mp3` et aux
  suffixes de désambiguïsation, un titre/artiste/album long (fréquent dans
  les métadonnées Spotify réelles) peut faire dépasser la limite historique
  Windows de 260 caractères sur une machine sans support des chemins longs
  activé. **Non corrigé délibérément** — une troncature change le
  comportement de nommage pour tous les futurs téléchargements, cette
  fonction n'a aucun test dédié, et le bon seuil dépend de la profondeur
  réelle du dossier musique de l'utilisateur : sujet à trancher avec
  l'utilisateur plutôt qu'à deviner, voir plan d'action.
- **Commentaires devenus faux, corrigés pendant cet audit** (aucun bug de
  comportement, juste des docs qui induisaient en erreur) :
  - `electron/download/spotdlRunner.ts` disait "3 passes maximum" alors que
    le code (`tried.size >= 4`) en autorise 4 depuis l'ajout de la passe
    "sans cookies".
  - `electron/sources/sourceStore.ts::createSource()` décrivait l'ordre
    trousseau-puis-DB alors que le code fait l'inverse (DB d'abord, pour
    obtenir l'`id` requis par le trousseau).

---

## 7. Sécurité

Revue complète de `electron/main.ts`, `electron/preload.ts`,
`electron/db/{connection,encryptionKey}.ts`, `electron/auth/*`,
`electron/lib/pathGuard.ts` par moi directement, plus le reste du backend
(`download/`, `sources/`, `backup/`, `profiles/`, `spotify/`, `import/`,
`library/`) par un agent dédié. Conclusion : **tous les invariants de
`CLAUDE.md` sont honorés** — `contextIsolation`/`sandbox`/`nodeIntegration:
false` sur la `BrowserWindow`, CSP stricte, tous les appels réseau externes
depuis le main process uniquement, chiffrement SQLCipher de la base entière
(clé DPAPI via `@napi-rs/keyring`, jamais en dur ni sur disque en clair),
OAuth PKCE avec `state` anti-CSRF vérifié côté serveur de callback local,
requêtes SQL systématiquement paramétrées, jamais d'auto-merge dédoublonnage
(validation manuelle obligatoire, confirmé dans `library/dedup.ts` et
`library/tracks.ts`), jamais d'écriture destructrice vers Spotify (import en
lecture seule confirmé dans `import/spotifyImport.ts`), garde anti-traversée
de chemin (`lib/pathGuard.ts`, `resolveWithinRoot`) appliquée partout où un
chemin utilisateur/DB touche le disque, canal IPC de seed E2E double-gardé
(`!app.isPackaged && DESPOTE_E2E_SEED==='1'`, confirmé inatteignable dans un
build packagé), PIN de profil avec anti-brute-force (5 essais, verrou 30s,
revérifié côté `profiles:activate` et pas seulement `profiles:unlock`).

**Constats trouvés, tous corrigés** — voir §4 points 1, 2, 6 (fuite de
chemin utilisateur dans l'UI et les logs ; staging non scopé par profil
dans `scanImport.ts`).

**Vérifications ciblées, rien à signaler** :
- `scripts/scanSecrets.mjs` : rien trouvé, avant et après reconstruction
  (`npm run build`) du bundle avec les correctifs de cet audit.
- `scripts/fetch-spotdl.mjs` : vérification d'intégrité SHA-256 déjà en
  place (fichier présent ET téléchargement frais), provenance = releases
  GitHub officielles `spotDL/spotify-downloader`. Confirmé indépendamment
  par moi et par l'agent scopé tests/CI — rien à ajouter.
- `.env` correctement ignoré par Git (`.gitignore:7`) ; `.mcp.json`
  (untracked) est une config MCP `filesystem` locale sans secret.
- Aucun binaire/log volumineux suivi par erreur dans Git (`git ls-files`
  vérifié contre `*.mp3`/`*.exe`/`*.log`/`release/`/`dist*` — rien).
- `npm audit` : 0 vulnérabilité high/critical. Aucune dépendance sensible
  dépréciée (`electron`, `@napi-rs/keyring`, `better-sqlite3-multiple-ciphers`
  toutes publiées activement en 2026).

**Non traité, à noter honnêtement** : `err.message` d'erreurs JS ordinaires
ailleurs dans `downloadManager.ts`/`playlistDownload.ts` (ex. lignes 668/710
de `downloadManager.ts`) ne passe pas par `redactHomeDir()` — ces messages
ne sont pas construits à partir de stderr brut de sous-processus donc moins
susceptibles de contenir un chemin, mais ce n'est pas prouvé absent. Documenté
dans `docs/TECH_DEBT.md` §D pour un futur audit plutôt que deviné ici.

---

## 8. Fiabilité / tests / CI

### Couverture de tests par module critique

| Module critique | Tests ? |
|---|---|
| Auth Spotify (OAuth/PKCE/tokenStore) | **Non** |
| Chiffrement DB (`encryptionKey.ts`) | **Non** |
| Download / spotDL (orchestration réelle) | Partiel (erreurs testées, orchestration non) |
| Backup / restore | Partiel (transaction cœur testée, wrappers IPC non) |
| Sources SFTP / dossier (connecteur, credentials) | Partiel (path-safety + TOFU testés, connecteur/scan non) |
| Dédoublonnage (moteur + UI) | **Oui** (unitaire + E2E) |
| Migrations DB | **Oui** |
| Profils (PIN/lockout/keyring) | Partiel (E2E seulement, et l'E2E ne tourne pas en CI) |
| Suite E2E Playwright — exécution automatique en CI | **Non** (existe, 31/31 verts en local, ne tourne jamais seule) |

### Fiabilité — corrections apportées

- `electron/download/downloadManager.ts::resetStaleDownloads()` — le
  nettoyage du dossier de staging par titre n'était pas protégé (try/catch),
  contrairement au nettoyage des dossiers de LOT juste en dessous dans la
  même fonction. Un seul dossier verrouillé (antivirus/ffmpeg, risque déjà
  documenté ailleurs dans ce fichier) faisait échouer tout le nettoyage au
  démarrage/à l'activation de profil. **Corrigé** (même style
  `.catch(() => {})` que le reste du fichier).
- Voir aussi §4 point 7 (`linkOrCopy`).

### CI — état réel vs. attendu

`.github/workflows/ci.yml` fait exactement ce qu'il annonce (checkout,
install, typecheck, rebuild natif, tests unitaires, scan de secrets) et le
fait bien — pas de régression trouvée ici. Les deux trous sont des
**omissions**, pas des erreurs : aucun job Windows, et la suite Playwright
(qui existe et fonctionne, voir ci-dessous) n'est jamais invoquée.

---

## 9. Correctifs appliqués

| Fichier | Changement |
|---|---|
| `electron/lib/redact.ts` (nouveau) | `redactHomeDir()` déplacé ici depuis `spotdlRunner.ts`, module partagé |
| `electron/lib/errorLog.ts` | `logError()` applique `redactHomeDir()` sur `message`/`stack` avant écriture |
| `electron/download/spotdlRunner.ts` | Importe `redactHomeDir` depuis `lib/redact.ts` (au lieu d'une copie locale) ; commentaire "3 passes" corrigé en "4 passes" |
| `electron/download/downloadManager.ts` | Redaction appliquée au stderr brut du chemin batch avant affichage UI ; `resetStaleDownloads()` : nettoyage par titre protégé par `.catch()` |
| `electron/download/playlistDownload.ts` | `linkOrCopy()` réécrit (fichier temporaire + renommage atomique) pour ne plus jamais supprimer une destination valide sans remplacement |
| `electron/sources/scanImport.ts` | Dossier de staging scopé par profil actif (même pattern que `getStagingRoot()`) |
| `electron/sources/sourceStore.ts` | Commentaire d'ordre trousseau/DB corrigé pour refléter le code réel |
| `src/components/SourcesSection.tsx` | `aria-label` ajouté sur 6 champs (Nom, Hôte, Port, Utilisateur, Mot de passe, Dossier distant) |
| `src/components/OnboardingWizard.tsx` | `<label htmlFor>` ajouté sur le champ Client ID (aligné sur le pattern déjà utilisé à l'écran 3) |
| `src/components/PlayerBar.tsx` | `aria-label` sur les curseurs progression et volume |
| `src/components/NowPlayingView.tsx` | `aria-label` sur le curseur de progression |
| `docs/TECH_DEBT.md` | §D marquée résolue, détail du correctif et de ce qui reste hors scope |

Non corrigé, documenté pour décision ultérieure : couverture de tests
manquante (§4.8), CI E2E/Windows (§4.9-10), taille de `App.tsx` (§6),
absence de limite de longueur dans `sanitizeFilename()` (§6).

---

## 10. Checks exécutés et résultats

| Check | Résultat |
|---|---|
| `npm run typecheck` (avant correctifs) | ✅ OK |
| `npm test` (avant correctifs, ABI native non reconstruite) | ⚠️ 5/7 — 2 échecs `NODE_MODULE_VERSION` (ABI native Node vs Electron, pré-existant, documenté dans `AUDIT_deps-hygiene_2026-07-22.md`) |
| `npm rebuild better-sqlite3-multiple-ciphers` | ✅ réussi (l'échec précédent en session `deps-hygiene` ne s'est pas reproduit) |
| `npm test` (après rebuild ABI Node) | ✅ **7/7 OK** |
| `npx electron-rebuild -f -w better-sqlite3-multiple-ciphers` | ✅ ABI Electron restaurée pour `npm run dev` (état final du dépôt) |
| `node scripts/scanSecrets.mjs` (avant correctifs) | ✅ rien trouvé |
| `node scripts/security-check.mjs` | ✅ 0 vulnérabilité high/critical, 0 dépendance sensible dépréciée |
| `npm run typecheck` (après correctifs) | ✅ OK |
| `npm test` (après correctifs, ABI Node) | ⚠️ 5/7 — attendu, ABI repassée Electron entre-temps (voir ci-dessus) ; les 5 fichiers indépendants de l'ABI native passent |
| `node --test` ciblé sur les fichiers indépendants de l'ABI (`downloadErrors`, `pathSafety`, `hostFingerprint`, `dedupEngine`, `backupErrors`) | ✅ **5/5 OK** |
| `npm run build` (rebuild dist/dist-electron avec les correctifs) | ✅ OK |
| `node scripts/scanSecrets.mjs` (après rebuild avec correctifs) | ✅ rien trouvé |
| `npx playwright test` (suite E2E complète, 3 specs, 31 cas) | ✅ **31/31 OK** — confirme qu'aucun correctif de cet audit (redaction, labels a11y, `linkOrCopy`, staging scopé) n'a introduit de régression, et que la suite est réellement exécutable non-interactivement dans cet environnement |
| Lint | Non disponible (aucun outil configuré dans le dépôt) |
| Workflows GitHub | `.github/workflows/ci.yml` présent, conforme à ce qu'il annonce ; aucun autre workflow dans `.github/workflows/` |

**Note sur l'ABI native** : le dépôt est laissé avec `better-sqlite3-multiple-ciphers`
reconstruit pour l'ABI **Electron** (nécessaire à `npm run dev`), qui est
l'état normal attendu hors session de test — c'est exactement la précondition
que la CI recrée elle-même via son étape `npm rebuild` dédiée avant
`npm test`. Le run 7/7 ci-dessus prouve que le code est correct ; le 5/7
qui suit après le rebuild Electron n'est pas une régression.

---

## 11. Points à vérifier manuellement

- **Tests manuels différés des modules 01/02/03/06** (déjà connus, non
  ré-audités ici — voir leurs docs respectifs et `docs/DESPOTE_PHASE1.md §7`).
- **Scénario réel du correctif §4.1/§4.2** : provoquer un échec de
  téléchargement par lot (ex. couper le réseau en cours de lot) et vérifier
  que le panneau "Échecs" affiche `~` à la place du chemin utilisateur.
- **Scénario réel du correctif §4.6** : lancer un scan de source
  (dossier ou SFTP) et vérifier qu'il fonctionne toujours normalement — le
  changement ajoute juste un sous-dossier par profil dans `%TEMP%`, sans
  changement de comportement visible attendu.
- **Accessibilité** : test réel au clavier/lecteur d'écran sur le
  formulaire "Ajouter une source" (SFTP), l'écran Client ID du wizard, et
  les curseurs du lecteur — l'audit a vérifié la présence des attributs
  ARIA/labels, pas le rendu réel avec un lecteur d'écran.
- **Décision produit à prendre, pas un correctif de code** : faut-il
  ajouter la suite Playwright à la CI (§4.9) et/ou un job Windows (§4.10) ?
  Les deux ont un coût (minutes CI, complexité de config) que seul
  l'utilisateur peut arbitrer — cet audit se limite à documenter que c'est
  faisable (31/31 verts constatés) et pourquoi c'est utile.
- **Décision produit à prendre** : seuil de troncature pour
  `sanitizeFilename()` (§6) — dépend de la profondeur réelle du dossier
  musique de l'utilisateur, non devinable depuis le code seul.

---

## 12. Plan d'action

**P0 (fait pendant cet audit)** : redaction du nom de compte Windows
(UI + logs), 6+3+1 correctifs d'accessibilité, `linkOrCopy` non-destructif,
staging scopé par profil dans `scanImport.ts`, nettoyage best-effort dans
`resetStaleDownloads()`, 2 commentaires corrigés.

**P1 (important, non fait — nécessite une décision ou un effort dépassant
"correctif simple et local")** :
- Écrire des tests pour `electron/auth/*` (OAuth/PKCE/refresh) et
  `electron/db/encryptionKey.ts` — les deux chemins les plus sensibles du
  projet sans aucun filet de régression.
- Décider si la suite Playwright rejoint `ci.yml` (faisabilité confirmée
  §10) et si un job Windows est ajouté.
- Découpage de `src/App.tsx` par domaine (symétrique au plan déjà écrit
  pour `main.ts` dans `TECH_DEBT.md` §B).

**P2 (opportunités, non urgent)** :
- Virtualisation de `DuplicatesView.tsx` si la taille des lots de doublons
  détectés devient un problème observé en pratique.
- `manualChunks` pour le bundle renderer (`TECH_DEBT.md` §C).
- Limite de longueur dans `sanitizeFilename()`, une fois le seuil validé
  avec l'utilisateur.
- Étape CI de packaging (`npm run dist`) pour attraper une régression
  electron-builder avant la release plutôt qu'au moment de la release.
