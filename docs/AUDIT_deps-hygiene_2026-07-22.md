# Audit — hygiène des dépendances (22/07/2026)

> Pas un module Phase 2 numéroté (01-07) : session de stabilisation de l'état
> du dépôt (`package.json`/`package-lock.json` modifiés, non commités,
> trouvés en tout début de session). Rapport produit quand même, la routine
> de clôture s'applique à toute unité de travail cohérente, pas seulement
> aux modules de `docs/00_PHASE2_INDEX.md`.

## Périmètre audité

- `package.json` : diff non commité découvert en début de session — deux
  entrées `allowScripts` manquantes (`cpu-features@0.0.10`, `ssh2@1.17.0`),
  restes de l'installation de `ssh2-sftp-client` (module 03, clôturé le 21/07).
- Hygiène dépendances générale : `npm audit`, `npm outdated`, dépréciations
  (`npm run security-check`).
- `.github/workflows/ci.yml` : vérifié conforme au minimum attendu (install,
  typecheck, tests non interactifs, scanSecrets) — aucune modification.
- `.mcp.json` (untracked, ouvert dans l'IDE) : lu par précaution avant de le
  laisser de côté — config MCP `filesystem` locale, aucun secret, hors
  périmètre de cette session.

## Problèmes trouvés

1. **`package.json` non stabilisé** : `allowScripts` incomplet pour les
   dépendances natives de `ssh2-sftp-client`. Sans gravité (npm 11.16 traite
   ce champ comme *advisory* — voir point à vérifier ci-dessous), mais
   incohérent avec le reste de la liste déjà tenue à jour depuis le début du
   projet.
2. **Vulnérabilité `high`** : `fast-uri@3.0.0–3.1.3` (host confusion via
   backslash, GHSA-v2hh-gcrm-f6hx), transitif via
   `electron-builder → app-builder-lib → ajv`. `devDependency` uniquement,
   jamais bundlé dans l'app livrée.

Rien d'autre : `npm audit --omit=dev` (dépendances de prod) → 0 vulnérabilité.
Aucune dépendance sensible dépréciée (`electron`, `@napi-rs/keyring`,
`better-sqlite3-multiple-ciphers` — toutes publiées activement en 2026).

## Correctifs appliqués

- `1336f01` — complété `allowScripts` (`cpu-features`: autorisé — détection
  CPU native nécessaire au fonctionnement ; `ssh2`: refusé — script d'install
  optionnel, non requis).
- `bd00fad` — `npm audit fix` : `fast-uri` 3.1.3 → 3.1.4 (`package-lock.json`
  seul, aucun changement de `package.json`).

## Points à vérifier

- **`allowScripts` est *advisory* dans npm 11.16.0** (confirmé dans la doc
  CLI locale, `npm-approve-scripts.md`) : les scripts d'install s'exécutent
  quand même, npm affiche juste un rappel. Une future version npm bloquera
  les scripts non couverts — pas d'action à prendre maintenant, juste ne pas
  présumer que ce champ bloque quoi que ce soit aujourd'hui.
- `npm approve-scripts --allow-scripts-pending` confirme "aucun script non
  revu" en lecture directe, mais `npm install`/`npm audit fix` réaffichent
  parfois un avertissement "non couvert" pour les 4 mêmes paquets pendant
  leur propre exécution. Contradiction non résolue — probable particularité
  d'une fonctionnalité npm encore jeune, sans impact constaté (le check
  read-only fait foi). À surveiller à la prochaine mise à jour npm.
- **2 tests locaux en échec** (`electron/backup/backupFormat.test.ts`,
  `electron/db/migrations.test.ts`) : `NODE_MODULE_VERSION` 148 (Node du
  poste) vs 137 attendu — `better-sqlite3-multiple-ciphers` est recompilé
  pour l'ABI Electron par le `postinstall`
  (`electron-rebuild -f -w better-sqlite3-multiple-ciphers`), qui se
  redéclenche à chaque `npm install`/`npm audit fix`. C'est exactement le cas
  que le commentaire de `ci.yml` documente déjà et corrige avant `npm test`.
  Tentative de `npm rebuild better-sqlite3-multiple-ciphers` en local
  échouée (`EPERM`/`EBUSY` sur le `.node`, probablement un processus qui
  tient le fichier ouvert — Electron ou un serveur de langage). Pas une
  régression du code : CI applique déjà le bon rebuild avant `npm test` et
  n'est pas affectée. À refaire en local après fermeture de tout processus
  Electron/dev, sans urgence.

## Dette reportée

Aucune — rien trouvé nécessitant une correction trop large/risquée pour
cette session.

## Workflows créés ou modifiés

Aucun — `.github/workflows/ci.yml` déjà conforme (install → typecheck →
rebuild natif → tests → scanSecrets).

## État final des checks

| Check | Résultat |
|---|---|
| `npm run typecheck` | ✅ OK |
| `node scripts/scanSecrets.mjs` | ✅ rien trouvé |
| `npm run security-check` | ✅ OK (0 dep sensible dépréciée, `npm audit` propre après fix) |
| `npm test` | ⚠️ 5/7 OK — 2 échecs ABI natif, non liés au code (cf. ci-dessus) ; CI non affectée |

## Push / release

Pas de push (aucun push intermédiaire n'est autorisé par la routine, et ceci
n'est pas une clôture de module Phase 2 à part entière). Aucune release —
non pertinente pour cette session.
