# Module 07 — Outillage : `audit.ps1` v2 + routine de maintenance

> **Statut : ⬜ transversal, ~½ journée.** Seul artefact du plan v1.0 jamais matérialisé (§5 de `DESPOTE_PHASE1.md` : "❌ absent"). À faire au plus tard **avant le module 05** — le premier module en écriture mérite d'être audité par un outil, pas seulement par des yeux fatigués un dimanche soir.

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

*(vide)*
