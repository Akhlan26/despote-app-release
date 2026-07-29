# Déspote Hi-Fi — CLAUDE.md (état du code)

> Ce fichier est chargé à chaque session. Il tient volontairement en ~120 lignes :
> invariants + pointeurs, pas de contenu détaillé. Le détail vit dans les docs
> lus à la demande (voir Ordre d'autorité et Pointeurs conditionnels).

## Contexte (5 lignes)
App Electron + React, desktop Windows, bibliothèque musicale personnelle. Usage
strictement privé — soi + cercle proche (≤ 25 comptes Spotify en mode Development),
aucune distribution publique/store. **v0.1.0 livrée** : MVP Phase 1 terminé
(import Spotify OAuth, download spotDL, bibliothèque triable/recherchable, lecteur
+ paroles .lrc, playlists, file d'attente). **Phase 2 terminée** ; modules
01 (dédoublonnage), 06 (sauvegarde/restauration), 02 (sync incrémentale +
migrations), 03 (sources légitimes), 07 (outillage) et 04 (pages Artiste/Album) **clôturés** (20/07–21/07,
07 le 27/07, 04 le 28/07 ; 02 et 06 rouverts puis re-clôturés le 25/07 — bugs trouvés aux
tests manuels, corrigés ; 06 a gagné la fusion à la restauration,
Fusionner/Remplacer/Annuler). Prochain sur la liste : 05, hors périmètre
Phase 2 (`docs/00_PHASE2_INDEX.md` §C). **26/07–27/07 :
tests manuels automatisables de 01/03/06/07 automatisés, exécutés et
re-vérifiés pour de vrai** (trouvé + corrigé au passage : un bug de perf dédup
à 5000 titres, un bug d'ordre de playlist après fusion). **Ce chantier est
clos pour l'instant** — ne restent différés que ce qui exige un vrai compte
Spotify (02 en entier, 01#7, **04 en entier (11 tests §6) depuis le 28/07**,
cf. Journal de `04_MODULE_PAGES_ARTISTE_ALBUM.md`),
un vrai serveur SFTP (03#1/#2/#6) ou un Alt+F4 minuté (01#4, 06#6/#8) — à
exécuter avant toute distribution à un tiers (01#1 groupé avec ces deux
derniers dans le doc du module mais sans dépendance apparente aux deux :
divergence signalée, pas tranchée, cf. Journal de `07_OUTILLAGE_AUDIT.md`).
Passer une copie à un ami
est OK : chacun son instance, sa `despote.db`, son compte + Client ID Spotify (wizard BYOC).
**29/07/2026 — Portraits d'artiste : couverture portée à 100 % (mesurée sur deux
échantillons indépendants d'artistes réels).** Retiré une source SPARQL Wikidata morte
(timeout à 100 %, 10 s perdues par artiste, zéro portrait) et une passe MusicBrainz
« score ≥ 95 » qui attribuait de VRAIS faux portraits (le score MusicBrainz est relatif
à la requête, pas absolu) ; corrigé deux bugs de repli dans `getArtistImageFile` ; ajouté
Deezer (98 % à elle seule, vrais portraits) et iTunes (pochette d'album, pis-aller). Détail
complet et chiffres dans le Journal de `docs/04_MODULE_PAGES_ARTISTE_ALBUM.md`.
**Dette ouverte, bloquante pour une commercialisation** : Deezer/iTunes sont des API
publiques gratuites mais dont les CGU encadrent l'usage commercial — réglage §07 des
Réglages pour les couper (retour à 45-65 % de couverture, 100 % sources libres), à
trancher avant toute mise en vente. Les crédits CC des images Wikimedia Commons sont
désormais stockés et affichés (ils étaient absents, ce qu'exigent ces licences dès
qu'il y a redistribution).
**28/07/2026 — Phase 3 cadrée (documentation seule, zéro code) :** refonte noyau + plugins pour
retirer toute dépendance structurelle à Spotify du cœur de l'app (`docs/00_PHASE3_INDEX.md`,
`docs/10_*.md`→`16_*.md`). 5 questions ouvertes non tranchées, dont 2 bloquantes — ne rien coder
dessus sans lever le blocage avec l'utilisateur en premier.

## Invariants non négociables (liste sèche)
Ne jamais enfreindre. Justification détaillée : voir Pointeurs conditionnels.
- `contextIsolation: true` + `sandbox: true` + `nodeIntegration: false` sur toute `BrowserWindow`.
- Aucun secret hors keyring natif (`@napi-rs/keyring`) / SQLCipher. Aucune clé API (Spotify/Genius/Musixmatch) dans le bundle renderer ni dans les logs (`%APPDATA%`).
- OAuth : **refresh token uniquement**, chiffré au repos (DB entière SQLCipher, clé dans le Credential Manager). Jamais de mot de passe. Rotation/expiration auto.
- Tous les appels API externes depuis le **main process** via IPC (`contextBridge` + `ipcMain`) — jamais direct depuis le renderer.
- **Add-only vers Spotify** (module 05) : like / ajout à une playlist seulement, **jamais** de suppression ni d'écrasement côté Spotify.
- **Jamais d'auto-merge dédup** (module 01) : validation manuelle obligatoire avant toute fusion définitive.
- **Zéro partage entre bibliothèques** : pas de seed / upload / stream vers d'autres utilisateurs. Chaque instance reste indépendante.
- **Exclusions actées** (`docs/00_PHASE2_INDEX.md §D`) : pas de download Deezer/Apple Music/YT Music/SoundCloud ; pas de partage entre profils. Ne pas relitiger sans rediscuter la nature du projet.
- Client ID Spotify **en clair = intentionnel** (client PKCE public, RFC 7636). Ne jamais le flaguer comme fuite.
- Le `redirect_uri` (`REDIRECT_URI`) est une **constante de code**, jamais un champ éditable/dérivé d'une saisie utilisateur (protège le flow BYOC).
- Download via source tierce (YouTube…) = zone grise légale **assumée pour usage privé** — ne jamais construire de fonctionnalité de partage autour.
- À chaque étape sensible (auth / stockage / IPC) : **justifier explicitement pourquoi c'est sûr**, pas juste livrer du code qui marche.

## Ordre d'autorité
- **CLAUDE.md** = état du code réel.
- **docs/DESPOTE_PHASE1.md** = méthode (tests, rituel des 5 failles, séquencement) + historique des décisions.
- **docs modules `01`–`07`** (+ index `docs/00_PHASE2_INDEX.md`) = périmètre de chaque module Phase 2.
- **docs `10`–`16`** (+ index `docs/00_PHASE3_INDEX.md`) = périmètre Phase 3 (refonte noyau + plugins) — **documentation seule, aucun code écrit** (28/07/2026). 5 questions ouvertes non tranchées en tête de l'index, dont deux bloquantes (`13`, et l'espace de schéma de `10`) — ne pas coder dessus sans lever le blocage avec l'utilisateur.
- Divergence constatée entre ces docs → **signaler, ne pas trancher silencieusement**.

## Pointeurs conditionnels (lire à la demande, jamais d'avance)
- Auth / OAuth / tokens / BYOC / Client ID / SQLCipher / keyring → `docs/DESPOTE_PHASE1.md` §1, §2, §3, §5, **§5.3bis** (wizard BYOC détaillé).
- Coder un module Phase 2 → `docs/00_PHASE2_INDEX.md`, **puis UNIQUEMENT** le doc du module concerné (`docs/0X_MODULE_*.md`) — jamais les 8 d'un coup.
- Points bloquants API Spotify (403 sur playlists suivies, batch `GET /v1/tracks?ids=` mort) → `docs/DESPOTE_PHASE1.md §1bis` **avant** de rouvrir le sujet (exiger un changement d'API *annoncé*, pas supposé).
- Hygiène des dépendances (`npm view <pkg> deprecated`, `npm run security-check` à chaque session, CVE Electron) → `docs/DESPOTE_PHASE1.md §5, §9A, §9C`.
- Tests manuels (sécurité + fonctionnels, 12 points) → `docs/DESPOTE_PHASE1.md §7`.
- Choix d'outil d'audit / cadence / séquences → `docs/DESPOTE_PHASE1.md §10`. Prompts prêts = commandes `/security-gate`, `/code-review-gate`, `/e2e-electron`, `/cloture-module`.
- Rituel des 5 failles (gate humain final, non délégable) → `docs/DESPOTE_PHASE1.md §8`.
- Refonte noyau + plugins (Phase 3) → `docs/00_PHASE3_INDEX.md` **d'abord** (questions ouvertes),
  **puis UNIQUEMENT** le doc `10`–`16` concerné — même règle que Phase 2, jamais les 7 d'un coup.

## Règles d'économie de contexte
- Ne jamais relire un fichier déjà présent dans le contexte.
- Ne jamais lire tous les docs modules d'un coup (Phase 2 `01`–`07` ou Phase 3 `10`–`16`) — seulement celui du module actif.
- Scoper tout audit à un module, jamais « tout le repo » par défaut.

## MCP / connecteurs
Les connecteurs claude.ai sont **désactivés par défaut** au démarrage
(`.claude/settings.json` → `disableClaudeAiConnectors`) pour alléger le contexte
fixe. Désactivé ≠ retiré. Si un MCP/connecteur désactivé est nécessaire à la
tâche, **dis-le-moi explicitement (nom + raison)** et attends que je l'active via
`@` ou `/mcp` avant de continuer.

## Dette technique
Résolue : `electron/db/encryptionKey.ts::getOrCreateEncryptionKey()` — gestion
d'erreur codée, rituel des 5 failles passé (`docs/DESPOTE_PHASE1.md §5bis`, RÉSOLUE ;
clé fausse et fichier corrompu → même erreur `SQLITE_NOTADB`, signalée
honnêtement via `DatabaseKeyOrCorruptionError`). Reste ouvert, sciemment reporté :
items mineurs 2 / 4 / 5 du rituel §5bis (UX polish, non sécurité).

## graphify

This project has a knowledge graph at graphify-out/ with god nodes, community structure, and cross-file relationships.

Rules:
- For codebase questions, first run `graphify query "<question>"` when graphify-out/graph.json exists. Use `graphify path "<A>" "<B>"` for relationships and `graphify explain "<concept>"` for focused concepts. These return a scoped subgraph, usually much smaller than GRAPH_REPORT.md or raw grep output.
- If graphify-out/wiki/index.md exists, use it for broad navigation instead of raw source browsing.
- Read graphify-out/GRAPH_REPORT.md only for broad architecture review or when query/path/explain do not surface enough context.
- After modifying code, run `graphify update .` to keep the graph current (AST-only, no API cost).
