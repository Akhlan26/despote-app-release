# 🎛️ DÉSPOTE HI-FI — Phase 2 et suivantes — Index maître

> **Rôle de ce fichier :** carte du jeu de documents modules (01→07). À importer dans les *Connaissances* du projet Claude ET à poser à la racine du repo, à côté de `CLAUDE.md` et `DESPOTE_PHASE1.md`.
> Version 1.0 — 18/07/2026.

---

## §A — Pourquoi ce jeu de docs existe (et pourquoi le prompt v1.0 ne sert plus)

Le prompt d'origine (spec BOOMBOX) décrit un MVP **déjà livré** : v0.1.0 taguée le 17/07/2026, dette §5bis de `DESPOTE_PHASE1.md` intégralement close le 18/07. Regénérer un plan depuis ce prompt reproduirait exactement la dérive documentaire que §0bis du doc Phase 1 diagnostique : keytar y est mort depuis 2022 (remplacé par `@napi-rs/keyring`), Howler.js écarté, FLAC retranché (`AUDIO_FORMAT = 'mp3'` codé en dur), Tauri tranché, et le port de callback réel est `42813`, pas `8888`.

**Ce jeu de docs orchestre donc ce qui reste** : la Phase 2 telle que séquencée (mémoire de projet), les deux modules futurs approuvés, une proposition structurante (sauvegarde), et l'outillage jamais matérialisé.

## §B — Ordre d'autorité

1. `CLAUDE.md` (repo) — fait autorité sur **l'état réel du code**.
2. `DESPOTE_PHASE1.md` v2.2 — fait autorité sur **la méthode** (tests, rituel des 5 failles §8, conventions).
3. Les docs `01_*.md` → `07_*.md` — font autorité sur **le périmètre et les décisions de chaque module**, tant que leur "Journal des écarts" est tenu à jour.

Toute divergence constatée se **signale**, ne se tranche pas silencieusement. Chaque module hérite des conventions Phase 1 : `🔐` / `⚠️` / `🧪` / `🤖`, et se conclut par le rituel des 5 failles.

## §C — Séquencement

| Ordre | Module | Doc | Statut | Dépend de |
|---|---|---|---|---|
| 1 | Dédoublonnage fuzzy-match | `01_MODULE_DEDOUBLONNAGE.md` | ✅ **Clôturé 20/07** (audits + 5 failles faits ; tests manuels §5 #1/#4/#6/#7 non ré-exécutés explicitement, clôturé sur décision utilisateur) | — |
| 2 | Sauvegarde / restauration | `06_MODULE_SAUVEGARDE.md` | ✅ **Clôturé 21/07** — tests manuels §6 reportés en fin de projet (décision utilisateur), à faire avant distribution | Aucune |
| 3 | Sync incrémentale (`snapshot_id`) | `02_MODULE_SYNC_INCREMENTALE.md` | ✅ **Clôturé 21/07** — tests manuels §6 reportés en fin de projet (décision utilisateur), à faire avant distribution | Infra de migrations (incluse dans le module) |
| 4 | Sources légitimes (SFTP/dossier réseau/2e compte) | `03_MODULE_SOURCES_LEGITIMES.md` | ✅ **Clôturé 21/07** — tests manuels §5 reportés en fin de projet (décision utilisateur), à faire avant distribution | 01 (moteur), 02 (migrations) |
| 5 | Pages Artiste/Album | `04_MODULE_PAGES_ARTISTE_ALBUM.md` | ✅ **Clôturé 28/07** — tests manuels §6 (11 tests) reportés en fin de projet (décision utilisateur), à faire avant distribution | 02 (migrations) |
| 6 | Scan local + push métadonnées vers Spotify | `05_MODULE_SCAN_LOCAL_PUSH.md` | ⬜ Après Phase 2 | 01, 02, 03, 07 |
| T | Outillage (`audit.ps1` v2, maintenance) | `07_OUTILLAGE_AUDIT.md` | ✅ **Clôturé 27/07** — codé/testé le 25/07, statut confirmé le 27/07 après ré-exécution complète (voir Journal du module) | Aucune |

**Décisions actées le 18/07/2026 :** le module 06 (sauvegarde) s'insère entre 01 et 02 — c'est le seul module qui dé-risque tous les autres, et chaque module suivant alourdit ce qu'une DB perdue coûterait. Le mode **archive** est confirmé pour la sync (02) : un retrait côté Spotify ne supprime jamais rien localement. Le créneau de 07 est réglé : clôturé le 27/07/2026, avant 05 comme prévu.

**Note de numérotation :** les numéros de fichiers sont des **identifiants stables**, pas l'ordre d'exécution — l'ordre, c'est la colonne « Ordre » de ce tableau. On ne renumérote pas des docs déjà croisés-référencés (et déjà copiés dans le repo et les connaissances) pour suivre une insertion : c'est le tableau qui bouge, pas les noms de fichiers.

## §D — Exclusions actées (ne pas relitiger en douce)

Deux modules envisagés ont été **écartés** lors de sessions précédentes, décisions maintenues ici :

1. **Téléchargement depuis Deezer / Apple Music / YouTube Music / SoundCloud.** Refusé : l'objet deviendrait le contournement systématique de plusieurs plateformes payantes, plus un usage privé ponctuel.
2. **Partage / envoi de musiques entre profils utilisateurs.** Refusé : contredit frontalement le principe fondateur documenté dans `DESPOTE_PHASE1.md` ("zéro fonctionnalité de partage/seed/upload, et ça reste comme ça").

Si l'un des deux revient sur la table, la question à poser n'est pas technique : c'est *est-ce que le projet change de nature ?* — et ça se discute en clair, pas dans un prompt Sonnet.

Corollaire pour le module 03 : "autre compte cloud" = **un second compte de la même personne** (le système de profils existe déjà pour ça). Fusionner les bibliothèques de deux humains différents relève de l'exclusion 2.

## §E — Backlog léger (idées notées, pas planifiées)

- **Relink des fichiers fantômes** (ex-extension du module 01, sortie de son périmètre le 18/07). Réutilise le moteur de score du dédoublonnage pour rattacher un fichier renommé/déplacé hors de l'app à sa piste devenue injouable. Le scoring est gratuit, mais le reste est une mini-feature entière : scan local `%MUSIC%\Despote`, détection des pistes fantômes (aucune n'existe aujourd'hui — pas de vérif d'existence de `file_path`), lecture des tags des orphelins, IPC de re-lien, UI dédiée, validation manuelle. À cadrer comme un module à part (dépend du moteur du 01, déjà écrit). Cf. `01_MODULE_DEDOUBLONNAGE.md` §7. Cas réel rencontré le 20/07 (fichier M83 disparu du disque, base encore à jour) — confirme le besoin, toujours pas construit.
- **Regroupement des doublons par paire d'albums** (proposée le 20/07, retour d'usage réel — un album entier + son remaster créent une paire candidate par titre, fastidieux à traiter une par une dans la liste plate actuelle). Idée : regrouper les paires candidates qui partagent exactement la même combinaison Album A / Album B en un bloc unique (pochette + détail des deux albums), avec 3 actions en lot : « Garder tout Album A », « Garder tout Album B », « Pas des doublons — garder les deux » (l'utilisateur peut vouloir les deux versions d'un remaster). Reste une validation manuelle explicite par bloc, pas un auto-merge — respecte l'invariant de `CLAUDE.md`. À cadrer comme extension du module 01 (clôturé) : détection des groupes (nouvelle logique, absente de `dedupEngine.ts`), UI de groupe distincte de la liste actuelle, action en lot qui rejoue `mergeTracks`/`dismissPair` par paire.
- Export de playlists en `.m3u8` (interop autoradio/autres lecteurs — fichiers perso sur appareils perso, hors périmètre partage).
- Table `play_history` locale (le prompt v1.0 mentionnait "historique", le schéma réel n'en a pas — utile pour stats d'écoute, zéro réseau).
- Vérification d'intégrité des fichiers (checksum au download, re-vérif au scan).
- **Version portable** (retour d'un ami testeur, 19/07/2026). `electron-builder` supporte `target: ["nsis", "portable"]` nativement côté `package.json` — pas de dépendance à ajouter, quasi gratuit. Pas fait le 19/07 faute de demande explicite ce jour-là, à faire dès que prioritaire.
- **Système de mise à jour** (retour ami testeur, 19/07/2026). `electron-updater` + flux GitHub Releases est le chemin standard avec `electron-builder`. Décision préalable nécessaire : où sont hébergées les releases (repo public, ou privé + token) — pas tranché.
- **Certificat de signature de code** (retour ami testeur, 19/07/2026). L'avertissement SmartScreen "éditeur inconnu" est documenté côté contournement (`GUIDE_INSTALLATION.md`, décidé le 19/07) plutôt que résolu par certificat. Si ça devient gênant à l'usage : certificat OV (~100-300€/an, réputation à bâtir) ou EV (~300-600€/an, résout immédiatement) — cher pour un partage entre amis, à retrancher si le besoin grandit.
- **CGU complètes** (retour ami testeur, 19/07/2026). Le 19/07, choix fait d'un avertissement léger dans l'écran d'accueil de l'assistant de connexion plutôt que de vraies CGU — suffisant pour un cercle ≤25 comptes. À revoir seulement si la distribution s'élargit.
- **Version en ligne** (retour ami testeur, 19/07/2026, non actée). Contredit plusieurs invariants actuels (SQLCipher local, keyring natif par machine, "zéro partage entre bibliothèques", app desktop dans son ensemble — cf. `CLAUDE.md`). Comme pour §D : si ça revient sur la table, la question à trancher d'abord n'est pas technique, c'est *le projet change-t-il de nature ?* — à discuter en clair, pas à coder en douce.

## §F — Règle de vie de ces docs

Chaque doc module contient une section **Journal des écarts**. Après chaque session de code, si la réalité diverge du doc : une ligne datée dans le journal, comme §0bis l'a appris à la dure. Un doc qui décrit une architecture qui n'existe plus n'est pas imprécis, il est dangereux.

*Fin de l'index. Les modules sont dans les fichiers 01→07.* 🎛️
