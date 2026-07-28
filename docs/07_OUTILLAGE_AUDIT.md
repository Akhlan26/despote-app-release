# Module 07 — Outillage : `audit.ps1` v2 + routine de maintenance

> **Statut : ✅ Clôturé le 27/07/2026** (codé et testé le 25/07 — voir Journal ; statut formellement confirmé le 27/07 après ré-exécution complète de la suite). `scripts/audit.ps1` (10 vérifications), `npm run maintenance`, `scripts/install-hooks.ps1` livrés. Tests manuels §5 (les 6) exécutés, rituel des 5 failles fait (5 trouvées et corrigées). Seul point restant : `npm audit` #9 en `[!]` sur un risque accepté documenté (`brace-expansion`, GHSA-mh99-v99m-4gvg, à revoir avant le 2026-10-25) — pas un blocage de clôture.

---

## 1. Objectif & périmètre

**Dedans :** un `scripts/audit.ps1` qui vérifie en < 30 s les invariants de sécurité du projet, exécutable à la main et en hook Git pre-push. Une commande `npm run maintenance` qui regroupe l'hygiène récurrente.

**Dehors (limite déjà posée dans le prompt v1.0, toujours vraie) :** ce script détecte les erreurs évidentes, il ne remplace ni le rituel des 5 failles, ni les tests manuels, ni un humain qui lit. "Rien ne clignote au rouge" ≠ "c'est solide" — la ligne reste affichée en fin de script, littéralement.

## 2. Contenu de `audit.ps1` — la checklist qui fait foi

Chaque vérif = un bloc avec sortie `[OK]` verte / `[!]` jaune / `[FAIL]` rouge, exit code ≠ 0 si au moins un FAIL.

**Config Electron (invariants Phase 1) :**
1. `contextIsolation: true`, `sandbox: true` présents dans `electron/main.ts` ; `nodeIntegration: true` absent partout.
2. CSP présente (grep des blocs `Content-Security-Policy` aux lignes attendues — si le grep échoue parce que le code a bougé, c'est un `[!]` "vérifier manuellement", pas un faux `[OK]`).

**Secrets & fuites :**
3. `findstr /s /i "refresh_token client_secret api_key"` dans `out\` et `dist\` → zéro résultat (test 1 du protocole §7, automatisé).
4. Aucun `console.log`/`logError` dont l'argument contient `token` dans `electron\` (heuristique : grep `token` sur les lignes contenant `log` — faux positifs possibles, sortie en `[!]` à revue humaine, jamais en `[OK]` silencieux).
5. Résidu `safeStorage.encryptString|decryptString` dans `electron\` → `[!]` "migration incomplète ou régression ?" (repris de §9A).
6. **Nouveau (module 03)** : grep `password|passphrase` dans les chemins qui écrivent en DB (`sources`, `config_json`) → tout stockage de credential hors keyring = `[FAIL]`.
7. **Nouveau (module 05)** : grep des appels HTTP `DELETE` vers `api.spotify.com` dans `electron\spotify\` → toute occurrence = `[FAIL]` (verrou add-only).
8. **Nouveau (module 06)** : grep `oauth_tokens` dans `electron\backup\` → toute occurrence = `[FAIL]` (le chemin d'export ne doit jamais toucher cette table).

**Dépendances :**
9. `npm audit --omit=dev` → vulnérabilités high/critical = `[FAIL]`, le reste = `[!]`.
10. `npm view @napi-rs/keyring deprecated` et idem pour `better-sqlite3-multiple-ciphers`, `ssh2-sftp-client`, `music-metadata` → une dépendance dépréciée = `[!]` bruyant (le fantôme de keytar veille).

## 3. `npm run maintenance`

Enchaîne : `npm run security-check` existant → `audit.ps1` → rappel `pipx upgrade spotdl` (affiché, pas exécuté automatiquement — une mise à jour de spotdl en plein download planifié serait une mauvaise surprise). À lancer en début de session de code, comme le prescrit déjà l'annexe C de Phase 1.

## 4. 🔐 / ⚠️

- Le script lit, ne modifie rien, ne réseau-te rien (à part `npm view`/`npm audit` qui parlent au registre npm) — auditable en une lecture.
- **Piège principal : la pourriture du grep.** Un grep qui ne matche plus parce que le code a été refactoré doit dégrader en `[!]` "cible introuvable, vérifier à la main" — jamais conclure `[OK]` sur une absence. C'est LE défaut classique des scripts d'audit maison et exactement le "faux sentiment de sécurité" que ton prompt v1.0 pointait déjà.
- Hook Git : `pre-push`, pas `pre-commit` (30 s à chaque commit, tu le désactiverais en une semaine — et un garde-fou désactivé protège moins qu'un garde-fou absent, parce qu'on croit qu'il est là).

## 5. 🧪 Tests manuels (tester le testeur)

| # | Test | Attendu |
|---|---|---|
| 1 | Lancer sur le repo sain | Tout `[OK]`/`[!]` justifié, exit 0, < 30 s |
| 2 | Injecter volontairement `nodeIntegration: true` dans un fichier de test | `[FAIL]` + exit ≠ 0 |
| 3 | Écrire une fausse ligne `console.log(refreshToken)` | Détectée en `[!]` minimum |
| 4 | Ajouter un faux appel `DELETE` vers api.spotify.com | `[FAIL]` (verrou add-only opérationnel avant même le module 05) |
| 5 | Renommer `main.ts` temporairement | Les greps concernés passent en `[!]` "cible introuvable", pas en `[OK]` |
| 6 | `git push` avec un `[FAIL]` présent | Push bloqué par le hook |

## 6. 🤖 Prompt Sonnet

```
Contexte : Déspote Hi-Fi, lis CLAUDE.md et 07_OUTILLAGE_AUDIT.md (la
checklist §2 fait foi, dans l'ordre). Tâche :
- scripts/audit.ps1 : les 10 vérifications exactement, sortie
  [OK]/[!]/[FAIL] colorée, exit code ≠ 0 sur FAIL, et règle absolue :
  une cible de grep introuvable = [!] "vérifier manuellement",
  jamais [OK]. Dernière ligne affichée : "Rien au rouge ≠ solide —
  rituel des 5 failles et tests manuels toujours obligatoires."
- npm run maintenance : security-check existant + audit.ps1 + rappel
  affiché (non exécuté) de pipx upgrade spotdl.
- Hook git pre-push installable (script d'installation, pas d'écrasement
  silencieux d'un hook existant).
Code complet, chemins exacts, aucun placeholder.
Termine par le rituel des 5 failles (§8) appliqué au script lui-même :
comment cet audit peut-il mentir ou rassurer à tort ?
```

## Journal des écarts

- **25/07/2026** — Codé : `scripts/audit.ps1` (10 vérifications §2), `npm run maintenance`
  (`scripts/maintenance.ps1` : security-check → audit.ps1 → rappel spotdl affiché) et
  `scripts/install-hooks.ps1` (installe `pre-push`, refuse d'écraser un hook existant
  non marqué). Écarts par rapport au doc :
  - Check #1 (contextIsolation/sandbox/nodeIntegration) fusionné en une seule vérification
    au lieu de deux, pour coller au total de "10 vérifications" du §6.
  - Check #6 (credential hors keyring) et #8 (oauth_tokens hors backup) scopés aux lignes
    contenant `.prepare(` (requête SQL réelle) plutôt qu'à toute occurrence du mot — sinon
    faux positifs garantis sur les commentaires qui *documentent* l'invariant (ex. le
    commentaire "Ne touche JAMAIS oauth_tokens" de `export.ts:23`).
  - Check #9 (npm audit) : ajout d'une garde explicite sur `metadata.vulnerabilities`
    absent — sans ça, un `npm audit` qui échoue structurellement (testé : `ENOLOCK`, pas
    de lockfile) retombait en faux `[OK]` silencieux, exactement le piège que §4 interdit.
  - Hook `pre-push` écrit en ASCII sans accents et sans BOM : un hook shebang `#!/bin/sh`
    précédé d'un BOM (ce que fait `-Encoding utf8` en PowerShell 5.1) n'est plus reconnu
    par `sh`. Testé en clonant les 4 violations (contextIsolation/nodeIntegration, DELETE
    Spotify, oauth_tokens, password en SQL) dans un dossier jetable : chaque check bascule
    bien en `[FAIL]`, `npm audit`/`npm view` (checks 9/10) intacts sur le vrai repo.
  - Statut du module (§C de `00_PHASE2_INDEX.md`) volontairement non touché ici : reste
    aux tests manuels §5 + rituel des 5 failles (gate humain, cf. `/cloture-module`).

- **25/07/2026** — Rituel des 5 failles passé sur `audit.ps1`/`install-hooks.ps1`, 5 failles
  trouvées et corrigées (toutes vérifiées par fixture jetable avant/après) :
  1. Check #9 excluait `electron`/`electron-builder`/`@electron/rebuild` du seuil high/critical
     (`--omit=dev`, alors que ces trois paquets sont en `devDependencies` mais SONT le runtime
     distribué) → `--omit=dev` retiré. Conséquence immédiate : `npm audit` remonte désormais
     16 vraies vulnérabilités high, toutes transitives à la chaîne de build d'electron-builder
     (`app-builder-lib`, `dmg-builder`, `glob`/`minimatch`/`brace-expansion`, `ejs`/`jake`...) —
     à trier par l'utilisateur (`npm audit fix` ou MAJ manuelle), pas corrigé ici.
  2. Check #3 scannait `dist/`/`out/` au lieu des vraies sorties de build (`dist-electron/`
     confirmé dans `vite.config.ts`, `release/` confirmé dans `package.json` →
     `build.directories.output`) → dirs corrigés. Effet de bord découvert en testant : grep
     du nom seul ("refresh_token") crie au loup en permanence sur `dist-electron/` (nom de
     colonne SQL / clé JSON légitime, ex. `SELECT refresh_token FROM oauth_tokens`) → pattern
     resserré à "mot-clé + `:`/`=` + chaîne quotée ≥ 20 caractères" (ressemble à une vraie
     valeur, pas une référence de champ).
  3. Checks #6/#7 n'attrapaient le mot sensible que sur la même ligne que `.prepare(`/
     `method:` → passé en lecture pleine-fichier. Premier essai (fenêtre de 300 caractères)
     a produit un faux positif réel sur `sourceStore.ts` (le mot "password" d'un paramètre de
     fonction, sans rapport, tombait dans la fenêtre d'un `.prepare()` plus haut) → resserré à
     l'intérieur d'UNE chaîne litérale `.prepare('...')`, plus une fenêtre de 40 caractères
     pour `method: 'DELETE'` (assez court pour ne pas déborder sur un autre appel).
  4. Check #1 ne voyait que `electron/**/*.ts` — aveugle à un `<webview nodeintegration>`
     côté renderer (`src/**/*.tsx`) → scan étendu à `src/`.
  5. `install-hooks.ps1` résolvait le dossier hooks via `git rev-parse --git-dir` +
     `/hooks/pre-push` codé en dur, ignorant `core.hooksPath` → remplacé par
     `git rev-parse --git-path hooks` (respecte le réglage, testé en le forçant
     temporairement sur ce repo).

- **25/07/2026** — Passage de fraîcheur sur toutes les dépendances (npm + binaires
  vendorisés), suite au finding #1 du rituel ci-dessus :
  - **`brace-expansion` (16 high, transitif à `electron-builder`) : tenté puis annulé.**
    Override `overrides.brace-expansion: ^5.0.8` testé — casse réellement le packaging :
    `brace-expansion@5.x` a changé de forme d'export (objet `{expand}` au lieu d'une
    fonction nue), incompatible avec les vieux `minimatch@3.1.5`/`5.1.9`/`9.0.9` utilisés
    par `@electron/asar`/`@electron/universal`/`dir-compare` (confirmé en lisant leur
    code compilé : `var expand = require('brace-expansion')` puis `expand(str)` plante
    sur la nouvelle forme). Seul `minimatch@10.2.5` (dépendance directe d'electron-builder)
    sait consommer la 5.x (`brace_expansion_1.expand(...)`). Corriger proprement
    demanderait de forcer aussi `minimatch` vers 10.x sous ces vieux consommateurs — trop
    de sauts majeurs non testés par leurs mainteneurs pour un DoS build-only (crash par
    OOM, exploitable seulement si quelqu'un contrôle le pattern glob passé localement,
    pas le cas ici). **Risque accepté, non corrigé** — le check #9 restera `[FAIL]`
    jusqu'à ce qu'electron-builder bump nativement sa chaîne `@electron/asar`/`glob`.
  - `tar` (1 modéré, sans rapport) : fix propre via `npm audit fix` (pas de `--force`).
  - `electron-builder` : le tag npm `latest` (26.15.3) est resté figé alors que le
    mainteneur publie les patchs actifs de la branche 26.x sous le tag `v26` (26.15.7,
    18/07/2026) — `npm outdated`/`npm update` suivent `latest` et auraient fait
    régresser la version déjà installée ; réinstallé explicitement en `26.15.7`.
  - Bumps sans risque (dans la plage déjà déclarée) : `electron` 43.1.1→43.2.0,
    `react`/`react-dom` 19.2.7→19.2.8, `lucide-react` 1.24.0→1.26.0,
    `@tanstack/react-virtual` 3.14.6→3.14.8, `@vitejs/plugin-react` 6.0.3→6.0.4,
    `@playwright/test` 1.61.1→1.62.0.
  - `vendor/spotdl/spotdl.exe` (binaire Windows figé, hors npm) : 4.5.0→4.5.2. **4.5.1
    plantait au démarrage** sur Python 3.10 (l'avertissement de dépréciation de yt-dlp
    levé comme erreur fatale) — 4.5.2 corrige ce plantage et remet en état les
    providers Piped/AZLyrics/Bandcamp. Nouvelle empreinte SHA-256 recalculée sur le
    binaire officiel fraîchement téléchargé et vérifiée par `fetch-spotdl.mjs` lui-même.
  - `requirements.txt` (spotdl Python, mode dev) : déjà en borne ouverte (`spotdl>=4.5.0`),
    rien à changer, absorbe 4.5.2 automatiquement.
  - Vérifié après coup : `npm run typecheck` + `npm test` (7/7) passent, avec le
    rappel habituel qu'un `npm install`/`update` déclenche `postinstall` →
    `electron-rebuild` (ABI Electron), donc `npm test` (Node nu) exige un
    `npm rebuild better-sqlite3-multiple-ciphers` avant, puis un nouveau
    `electron-rebuild` après pour retrouver l'état normal de dev.

- **25/07/2026** — Tests manuels §5 exécutés (les 6). Deux bugs réels trouvés et
  corrigés au passage :
  - Check #3 scannait `release/` en entier (1,6 Go, 6 vieux installeurs .exe jamais
    nettoyés + runtime Electron) au lieu du seul `app.asar` réellement packagé →
    audit passé de **91,5 s à 2,5 s** (la cible §2/§4 est "< 30 s"). Les tentatives
    de parallélisation des appels npm (checks #9/#10) restent en place (2 process de
    fond au lieu de 8) mais n'étaient pas la vraie cause du dépassement.
  - Check #9 (`npm audit`) plantait proprement en `[!]` sur un JSON d'erreur — bug
    trouvé en testant, pas en le cherchant.
  - Le `pre-push` réel bloque bien un push (`git push` vers un dépôt bare local
    jetable, sans toucher au vrai remote) quand un `[FAIL]` est présent.
  - Constat opérationnel après coup : le risque `brace-expansion` accepté plus haut
    faisait échouer check #9 **en permanence**, bloquant tout futur `git push` — pas
    acceptable pour un garde-fou censé rester actif (cf. §4 : "un garde-fou désactivé
    protège moins qu'un garde-fou absent"). Mécanisme "risque accepté" ajouté :
    `$acceptedRisks` dans `audit.ps1` (id GHSA + raison + `reviewBy`) ; check #9 ne
    compte plus dans le high/critical un identifiant GHSA présent dans CE tableau,
    mais bascule en `[FAIL]` normal si un identifiant non listé apparaît (une
    nouvelle CVE sur `brace-expansion` ne serait jamais masquée par accident), et
    repasse en `[FAIL]` explicite si `reviewBy` est dépassée sans avoir été
    revalidée — testé dans les deux sens (date passée → FAIL ; id inventé → FAIL
    normal ; état réel → `[!]`, exit 0).
  - Reste non fait, consolidé avec ce qui était déjà noté dans `00_PHASE2_INDEX.md` :
    tests 01 (dédoublonnage), 02 (sync), 03 (sources), 06 (sauvegarde) hors ceux déjà
    couverts par les self-checks existants (`dedupEngine.test.ts`, `migrations.test.ts`,
    `pathSafety.test.ts`, `backupFormat.test.ts`) — la majorité exige soit un vrai
    compte Spotify connecté, soit un serveur SFTP réel, soit de piloter l'app Electron
    complète (`_electron.launch()` Playwright) — pas fait cette session.

- **27/07/2026 — Clôture formelle.** Ce qui était automatisable sans infra réelle
  (01/03/06, cf. leurs Journaux du 26/07/2026) l'a été entre-temps. Ré-exécution
  complète aujourd'hui pour confirmer, pas seulement relire les docs : `npm test`
  (8/8 self-checks), `npm run typecheck` (vert), `npx playwright test` (42/42),
  `scripts/audit.ps1` (10/10, seul #9 en `[!]` sur le risque accepté déjà documenté).
  Statut du module passé à Clôturé dans `00_PHASE2_INDEX.md` §C en conséquence.
  Restent différés (nécessitent une vraie infra, à faire avant toute distribution) :
  02 en entier + 01#4/#7 + 03#1/#2/#6 + 06#6/#8 (Alt+F4) — inchangé, déjà listé
  dans `CLAUDE.md`. **Divergence signalée, pas tranchée** : le statut de `01_MODULE_DEDOUBLONNAGE.md`
  groupe aussi le test #1 ("3 vrais doublons + 2 faux amis via retag manuel") avec #4/#7
  comme "nécessite Spotify ou Alt+F4" — mais #1 ne dépend ni de l'un ni de l'autre à la
  lecture de son propre énoncé (§5). Peut-être automatisable comme #6 l'a été, pas vérifié
  ici ; à trancher avant de le compter comme définitivement différé.
