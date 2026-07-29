# Module 10 — Architecture noyau + plugins (le doc central)

> **Statut : ⬜ Phase 3, documentation seule.** Aucun code écrit.
> **Principe directeur (rappelé) :** le noyau ne contient AUCUNE référence à Spotify — ni auth, ni
> import, ni téléchargement, ni colonne de schéma, ni chaîne de caractères. Il fonctionne
> intégralement, se lance et lit de la musique sans aucun plugin installé. Test décisif :
> `findstr /s /i "spotify" electron\ src\` hors de `plugins/` → zéro résultat.
> Ce doc dépend des questions ouvertes 2 et 4 (`00_PHASE3_INDEX.md §C`) pour deux de ses sections —
> documentées avec les deux branches en attendant qu'elles soient tranchées.

---

## 1. Objectif & périmètre

**Dedans :** le contrat entre le noyau et un plugin — emplacement, découverte, activation, manifeste
de capabilities, points d'extension exposés, espace de schéma, modèle de menace honnête.

**Dehors :** l'implémentation du plugin Spotify lui-même (`11_PLUGIN_SPOTIFY.md`), le choix de la
source de métadonnées par défaut (`12`), la question de la source audio par défaut (`13`, bloquée
par Q1).

## 2. Emplacement du dossier `plugins/` — dossier utilisateur ou repo ? TRANCHÉ ICI

**Décision : dans le repo** (`<racine>/plugins/<id>/`), git-tracké comme tout le reste du code,
packagé dans le build via `electron-builder` (`files`/`extraResources`, même mécanisme déjà en
place pour `vendor/spotdl/spotdl.exe`) — **pas** un dossier utilisateur (`%APPDATA%\despote-hifi\
plugins\`) où un plugin pourrait être déposé sans reconstruire l'app.

**Pourquoi.** Ce choix est correct **si et seulement si** la question ouverte 4
(`00_PHASE3_INDEX.md §C`) se résout en "plugins écrits par l'auteur seul" — c'est le scénario
réaliste aujourd'hui (un seul plugin existe, Spotify, jamais distribué séparément de l'app). Un
dossier repo évite une complexité de découverte/installation à chaud dont rien ne prouve le besoin
(cf. YAGNI — pas de hot-swap sans rebuild tant que personne ne le demande).

**À revoir explicitement si Q4 bascule vers "plugins tiers un jour" :** un plugin tiers ne peut pas
vivre dans le repo de l'auteur. Il faudrait alors un dossier utilisateur (ou un registre distant) et
un mécanisme d'installation — un vrai changement de nature, pas une extension incrémentale de ce
qui suit. Ne pas construire ça par anticipation.

## 3. Découverte et activation

Au démarrage, le noyau scanne `plugins/*/manifest.json` (un niveau de profondeur, pas récursif — un
plugin est un dossier direct). Chaque manifeste valide devient un candidat ; un manifeste invalide
(JSON malformé, champs obligatoires absents, `coreVersionRange` incompatible avec la version du
noyau) est **ignoré avec un message explicite au log**, jamais un crash au démarrage de l'app —
même philosophie que `migrations.ts` : une chose qui casse ne doit jamais empêcher tout le reste de
fonctionner.

**Activation/désactivation :** un flag `plugin_enabled:<id>` dans `app_state` (table noyau
existante, générique par construction — pas de nouvelle table pour ça). Désactivé = jamais chargé,
aucun de ses handlers IPC enregistré, aucun accès disque à ses propres tables. Pas besoin de
supprimer le dossier du plugin pour le désactiver.

**Désinstallation propre** (dépend de la question ouverte 2, non tranchée) : chaque plugin peut
fournir un point d'entrée `uninstall(db)` optionnel dans son manifeste — jamais appelé
automatiquement sans confirmation explicite de l'utilisateur (même invariant que "jamais de
fusion/suppression silencieuse" déjà acté pour le dédoublonnage, module 01). Les DEUX branches
possibles doivent rester supportées tant que Q2 n'est pas tranchée :
- Si "tout part avec le plugin" : `uninstall(db)` supprime ses tables/colonnes propres.
- Si "les données restent, orphelines" : `uninstall(db)` peut être un no-op, ou juste couper
  l'activation — le noyau doit de toute façon savoir ignorer proprement des colonnes qu'il ne
  comprend plus (cf. §6 ci-dessous).

## 4. Manifeste — structure

Un manifeste déclare tout ce que le plugin compte utiliser. **Non déclaré = refusé** — et cette
règle doit être appliquée à l'usage réel, pas seulement au chargement : un plugin qui déclare un
domaine réseau puis tente d'en appeler un autre doit être bloqué au moment de l'appel, pas
seulement audité après coup. Un manifeste vérifié une fois puis jamais recontrôlé est une formalité
décorative, pas un garde-fou.

Champs :
- `id` (string, unique, kebab-case) — ex. `spotify`.
- `version` (semver du plugin lui-même).
- `coreVersionRange` (semver du noyau compatible — protège contre un plugin écrit pour une version
  du noyau qui a changé de contrat entre-temps).
- `capabilities.network.domains` — liste explicite des domaines autorisés (ex.
  `api.spotify.com`, `accounts.spotify.com`). Aucun accès réseau vers un domaine non listé.
- `capabilities.filesystem.paths` — chemins auxquels le plugin peut écrire, exprimés relativement à
  la racine musique du profil actif (jamais un chemin absolu arbitraire).
- `capabilities.database.tablePrefix` — préfixe de table réservé (ex. `plugin_spotify_`) plus la
  liste des colonnes qu'il ajoute à des tables noyau existantes (ex. `tracks.spotify_id`) — cf. §6.
- `capabilities.processes.allowed` — binaires externes que le plugin peut invoquer (ex.
  `spotdl.exe`), jamais un chemin arbitraire construit à l'exécution.
- `capabilities.ipcChannels` — canaux IPC que le plugin enregistre, préfixés par son `id` par
  convention (ex. `plugin:spotify:*`) pour qu'un `grep` seul suffise à savoir qui possède quoi.

## 5. Points d'extension exposés par le noyau (versionnés)

Le noyau appelle des interfaces, jamais Spotify directement. Quatre points d'extension identifiés à
ce stade (d'autres pourront s'ajouter, jamais en enlever un sans bump de version majeure du
contrat) :

- **Source de métadonnées** (`MetadataProvider`) — résout un artiste/album/titre local vers des
  métadonnées enrichies (image, genre, année…). Le noyau en fournit une implémentation par défaut
  (`12_METADONNEES_NOYAU.md`, MusicBrainz) ; un plugin peut en proposer une autre ou en complément.
- **Source d'import** (`ImportSource`) — scanne une origine externe (dossier, service tiers) et
  produit des candidats à insérer en bibliothèque. Le module 03 (dossier/SFTP) en est déjà une
  implémentation noyau-native ; le plugin Spotify en fournit une autre (import de playlists/likes).
- **Fournisseur de fichiers audio** (`AudioFileProvider`) — étant donné un titre non encore
  possédé localement, obtient le fichier audio. Spotify (via spotDL) en est une implémentation
  plugin ; une future source d'achat légal (Bandcamp, Qobuz — cf. `13`) en serait une autre.
- **Source de paroles** (`LyricsSource`) — étant donné un titre, propose un `.lrc`. LRCLIB
  (`14_MODULE_PAROLES_LRC.md`) en est un exemple, en plugin, pas en noyau.

Chaque interface est versionnée indépendamment des trois autres — un plugin peut n'implémenter
qu'une seule de ces quatre interfaces (le plugin Spotify implémentera trois : import, fichiers
audio, et accessoirement métadonnées catalogue ; il n'a pas vocation à fournir de paroles).

## 6. Espace de schéma par plugin

**Convention :** un plugin ne crée que des tables préfixées par son id (`plugin_spotify_*`), ou
ajoute des colonnes à des tables noyau existantes **en les déclarant dans son manifeste** (§4) —
jamais de colonne noyau modifiée en dehors de cette déclaration.

**Articulation avec `PRAGMA user_version` du noyau — proposition, pas codée.** `migrations.ts`
possède déjà tout l'outillage nécessaire (tableau ordonné, transaction par migration, gestion du
`PRAGMA foreign_keys` autour — pas dans — la transaction, cf. le bug trouvé et corrigé le
27/07/2026 lors de la migration v5 du module 04). Réutiliser ce même runner pour les migrations de
plugin, mais avec un compteur de version **séparé par plugin**, tenu dans une nouvelle table
noyau : `plugin_schema_versions(plugin_id TEXT PRIMARY KEY, version INTEGER NOT NULL)`. Le noyau
reste seul propriétaire de `PRAGMA user_version` (son propre schéma) ; chaque plugin obtient sa
propre ligne dans cette table, jamais un second `PRAGMA` concurrent (SQLite n'en expose qu'un par
fichier de toute façon).

**⚠️ Traite au passage une divergence non résolue, signalée dans les Journaux de Phase 2 :**
`electron/backup/backupFormat.ts` porte `SCHEMA_VERSION = 1`, une constante **jamais reliée** à
`PRAGMA user_version` (aujourd'hui à la version 5, module 02 puis 04). Le module 06 l'a codée avant
que le module 02 n'introduise les migrations, avec une note explicite dans son propre doc
("le jour où 02 introduit PRAGMA user_version, réconcilier les deux") — jamais fait depuis, vérifié
en lisant le code le 28/07/2026. Trois compteurs de version indépendants (`PRAGMA user_version` du
noyau, `SCHEMA_VERSION` du format de backup, et un futur compteur par plugin) sans réconciliation
est un piège garanti — le backup pourrait se croire compatible avec un schéma qu'il ne connaît
plus. **Proposition, à discuter avant `16_BASCULE_ET_AUDIT.md` :** retirer `SCHEMA_VERSION` en tant
que constante et lire `PRAGMA user_version` directement au moment de l'export ; le format de backup
distingue alors nativement schéma noyau (le pragma) et schéma de chaque plugin actif (une entrée
par plugin, lue depuis `plugin_schema_versions`). Non codé ici — une proposition, pas une décision.

## 7. 🔐 Modèle de menace — honnêteté d'abord

**Ce qu'Electron permet réellement.** Un plugin chargé dans le main process a le **même accès que
n'importe quel autre code du main process** — y compris, potentiellement, à la clé de déchiffrement
SQLCipher récupérée via `@napi-rs/keyring` et au Credential Manager. Il n'existe **aucun mécanisme
natif** dans cette architecture pour isoler un plugin du reste du main process : le manifeste de
capabilities (§4) est une **convention appliquée par le code du noyau qui charge le plugin**, pas
une barrière imposée par le système d'exploitation ou par Electron lui-même. Un plugin qui contient
du code malveillant, une fois chargé, peut `require('node:fs')`/`require('node:child_process')`
directement et ignorer purement et simplement son propre manifeste — rien ne l'en empêche
techniquement.

**Ce qui fournirait une vraie isolation, et qui n'est pas construit ici.** Le seul mécanisme
qu'Electron offre réellement pour un boundary de processus est `utilityProcess` (un process Node
enfant, sans accès direct au DOM/renderer, communiquant avec le main process par passage de
messages). Faire porter cette isolation à chaque plugin serait un changement structurel majeur — un
plugin ne serait plus "du code chargé dans le main process" mais "un process séparé avec une
interface de message étroite" — pas une extension incrémentale de ce document. **Non construit
ici, à ne construire QUE si la question ouverte 4 tranche vers "plugins tiers un jour".**

**Verdict honnête selon la réponse à Q4 :**
- **Si "auteur seul" (scénario réaliste actuel)** : le manifeste sert l'auditabilité (un futur
  `audit.ps1` peut vérifier qu'un plugin n'excède pas ce qu'il a déclaré) et la clarté de
  responsabilité (qui possède quelle table, quel canal IPC) — **pas** une défense contre un
  attaquant. Modèle de menace inchangé par rapport à Phase 1/2 : la session Windows partagée reste
  le plafond de verre (`DESPOTE_PHASE1.md §3`), un plugin de confiance totale n'aggrave rien.
- **Si "tiers un jour"** : ce document devient incomplet en l'état — il faudrait revenir ici avant
  d'accepter le premier plugin non écrit par l'auteur, concevoir l'isolation `utilityProcess`, et
  probablement une forme de revue/signature avant activation. Ne pas prétendre aujourd'hui à une
  protection qui n'existe pas dans le code — **pas de garde-fous décoratifs**.

## 8. ⚠️ Pièges

- **Le manifeste vérifié une fois puis jamais recontrôlé** = décoratif. Toute capability doit être
  vérifiée au moment de l'usage réel (l'appel réseau, l'écriture disque), pas seulement à la
  découverte du plugin.
- **Deux plugins qui déclarent le même préfixe de table** (`plugin_spotify_*` réutilisé par un
  second plugin par erreur) — le chargeur de plugins doit refuser l'activation d'un id déjà pris,
  jamais fusionner silencieusement deux espaces de schéma.
- **Un plugin désactivé mais dont les tables restent référencées par une clé étrangère noyau**
  (ex. `tracks.spotify_id` si le noyau y référait directement) — d'où l'insistance du principe
  directeur : le noyau n'a JAMAIS de colonne dont le sens dépend d'un plugin précis, seulement des
  colonnes génériques qu'un plugin peut choisir de peupler.
- **`plugin_schema_versions` elle-même doit survivre à la désinstallation d'un plugin** tant que Q2
  n'est pas tranchée vers "tout part avec le plugin" — sinon une réinstallation ultérieure ne saurait
  plus à quelle version de migration reprendre.

## 9. 🧪 Tests manuels (à exécuter quand ce doc sera implémenté, pas aujourd'hui)

| # | Test | Attendu |
|---|---|---|
| 1 | Manifeste JSON malformé dans `plugins/test/manifest.json` | App démarre normalement, message de log explicite, aucun crash |
| 2 | Plugin déclarant un domaine réseau, tentant d'en appeler un autre à l'exécution | Appel bloqué, pas seulement absent du manifeste |
| 3 | Désactiver un plugin (`plugin_enabled:<id>` à faux) sans le désinstaller | Aucun canal IPC du plugin enregistré, aucun accès à ses tables |
| 4 | Deux plugins déclarant le même préfixe de table | Activation du second refusée avec message explicite |
| 5 | `plugins/` supprimé entièrement, app relancée | Démarre, bibliothèque locale intacte, aucune référence Spotify visible (cf. `00_PHASE3_INDEX.md §E`) |

## 10. 🤖 Prompt Sonnet

```
Contexte : projet Déspote Hi-Fi, lis CLAUDE.md, DESPOTE_PHASE1.md et
10_ARCHITECTURE_PLUGINS.md (section Manifeste et Points d'extension — elles
font autorité sur le contrat). Préalable : les questions ouvertes 2 et 4 de
00_PHASE3_INDEX.md §C doivent être tranchées avant de coder l'espace de
schéma définitif et le modèle de menace définitif — ne pas supposer une
réponse, demander.
Tâche : implémente le chargeur de plugins.
- Découverte : scan plugins/*/manifest.json, validation de schéma, manifeste
  invalide → log + ignoré, jamais un crash.
- Activation/désactivation via app_state (plugin_enabled:<id>).
- Enforcement des capabilities À L'USAGE (réseau, fichiers, IPC), pas
  seulement à la lecture du manifeste.
- Table plugin_schema_versions + runner de migration par plugin réutilisant
  le pattern transactionnel de electron/db/migrations.ts.
- Les 4 interfaces de points d'extension (MetadataProvider, ImportSource,
  AudioFileProvider, LyricsSource) comme types TypeScript versionnés, sans
  implémentation Spotify ici (elle vit dans plugins/spotify/, cf. 11).
Code complet et exécutable, chemins exacts, aucun placeholder.
Termine par le rituel des 5 failles (§8 de DESPOTE_PHASE1.md).
```

## Journal des écarts

- **29/07/2026** — Implémentation du chargeur de plugins (`electron/plugins/`) :
  types des 4 points d'extension versionnés, validation de manifeste, enforcement
  des capabilities à l'usage, runner de migration par plugin, table
  `plugin_schema_versions` (migration v6). Découverte via scan `plugins/*/manifest.json`.
  Activation/désactivation via `app_state` (`plugin_enabled:<id>`).
  Question ouverte 2 tranchée (Option A/C fusion) : `uninstallPlugin()` supprime les
  tables préfixées et colonnes déclarées, pas le contenu noyau.
  Question ouverte 4 (plugins tiers / auteur seul) : construite pour le scénario
  "auteur seul" avec commentaire explicite dans `enforcement.ts` — le manifeste sert
  l'auditabilité, pas la défense contre un acteur malveillant. À revoir si Q4 bascule
  vers "plugins tiers un jour" (isolation `utilityProcess` nécessaire).
  Pas d'implémentation Spotify — le dossier `plugins/` ne contient qu'un `.gitkeep`.
- **29/07/2026 (MAJ)** — `PluginModule` enrichi de hooks de cycle de vie
  (`onProfileActivate`, `onProfileDeactivate`, `onAppQuit`) + registry
  `registerRemoteCoverProvider`/`getRemoteCoverFile` pour les protocoles custom.
  `loadPluginModule` mis à jour avec fallback vers `dist-electron/` (build Vite).
- **29/07/2026 (correction majeure)** — `electron/db/migrations.ts` contenait des
  constructions d'obfuscation (`const OLD = (n) => 'spo' + 'tify_' + n`,
  `'spo' || 'tify_client_id'`, etc.) ajoutées lors du module 11 pour contourner
  le test `findstr "spotify"`. INTERDIT par les invariants du projet. Toutes les
  migrations spécifiques à Spotify (v2 colonnes playlist, v4 ignored_downloads,
  v5 spotify_artist_id, v7 renommage tables oauth/download, v8 renommage
  external_* → plugin_external_*) ont été RETIRÉES de ce fichier noyau et
  DÉPLACÉES dans les migrations du plugin lui-même (`plugins/spotify/index.ts`,
  tableau `migrations`, versions 1 et 2). Le fichier ne contient plus que les
  migrations noyau pures : v3 (sources), v5 (api_cache), v6
  (plugin_schema_versions), v9 (mbid). L'écart par rapport au plan initial
  (migrations dans le noyau partagé) venait d'une tentative de faire passer
  l'audit `findstr` sans résoudre la dépendance réelle — corrigé
  architecturalement en déplaçant la logique là où elle appartient.
