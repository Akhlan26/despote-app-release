# 🧩 DÉSPOTE HI-FI — Phase 3 — Index maître (noyau + plugins)

> **Rôle de ce fichier :** carte du jeu de documents Phase 3 (`10`→`16`). Documentation uniquement —
> aucune ligne de code applicatif n'a été écrite pour cette phase. À poser à la racine de `docs/`,
> à côté de `00_PHASE2_INDEX.md`.
> Version 1.0 — 28/07/2026.

---

## PRINCIPE DIRECTEUR (rappelé en tête de chaque doc de cette phase)

**Le NOYAU ne contient AUCUNE référence à Spotify** — ni auth, ni import, ni téléchargement, ni
colonne de schéma, ni chaîne de caractères. Le noyau fonctionne intégralement, se lance et lit de
la musique **sans aucun plugin installé**. Toute l'intégration Spotify vit dans `plugins/spotify/`,
retirable en supprimant le dossier, sans casser la bibliothèque existante.

Test décisif : `findstr /s /i "spotify" electron\ src\` hors du dossier `plugins/` → **zéro résultat**.
Définition vérifiable complète en §E ci-dessous.

**29/07/2026 — renégocié explicitement par l'utilisateur : passage en « mode légal total ».**
L'app n'est plus scopée à un usage strictement privé pour cette refonte — une commercialisation est
désormais envisagée, et le noyau doit être conçu pour être légalement vendable, pas seulement
techniquement indépendant de Spotify. Ceci contredit la phrase originale de cette section
(« inchangé depuis Phase 1, non renégocié par cette refonte ») — signalé plutôt que corrigé en
silence, conformément à `CLAUDE.md`. Voir l'audit juridique complet (Deezer/iTunes/TheAudioDB/
Discogs/MusicBrainz/Commons/YouTube/Spotify Developer Terms) mené le 29/07/2026, dont la conclusion
directe est que la source audio du noyau (Q1 ci-dessous) et le statut du plugin Spotify (toujours
non vendu) sont les deux leviers qui rendent un noyau vendable légalement propre.
`docs/03_MODULE_SOURCES_LEGITIMES.md` conserve son périmètre Phase 2 inchangé ; c'est son usage qui
change de statut ici (promu, cf. Q1).

---

## §A — Pourquoi cette refonte

Le 04/08 juillet 2026 (module 04, portraits d'artiste), le projet a construit — sans le préméditer
comme un chantier d'architecture — la première brique de métadonnées 100 % non-Spotify de la
bibliothèque : la chaîne TheAudioDB → MusicBrainz → Wikidata → Commons → pochette locale
(`electron/library/artistAlbum.ts`, journal du 28/07/2026 dans `04_MODULE_PAGES_ARTISTE_ALBUM.md`).
Cette chaîne fonctionne pour un artiste sans aucun `spotify_artist_id`. C'est le signal que ce
document formalise : le projet peut évoluer vers un lecteur légal, ouvert, et moins dépendant de
Spotify — pas en remplaçant Spotify par une autre plateforme fermée, mais en faisant du noyau une
bibliothèque qui n'a besoin de personne pour exister, et de Spotify comme **une façon de la remplir
parmi d'autres**.

Ce n'est pas un refactor de surface. Le schéma actuel est imprégné de Spotify à neuf endroits
distincts (table par table, colonne par colonne : voir `16_BASCULE_ET_AUDIT.md`), et deux modules
Phase 2 entiers (02 — sync incrémentale, 04 — pages Artiste/Album) en dépendent presque
intégralement. Ne pas sous-estimer l'ampleur au prétexte que "c'est juste bouger des fichiers".

## §B — Ordre d'autorité (inchangé)

1. `CLAUDE.md` (repo) — fait autorité sur **l'état réel du code**.
2. `DESPOTE_PHASE1.md` v2.2 — fait autorité sur **la méthode** (tests, rituel des 5 failles §8).
3. `00_PHASE2_INDEX.md` + `01`→`07` — fait autorité sur **le périmètre acté de Phase 2**, toujours
   valable : cette refonte ne relitige pas ce qui y est tranché, elle en hérite la matière première.
4. Les docs `10_*.md`→`16_*.md` de ce jeu — font autorité sur **le périmètre et les décisions de
   Phase 3**, tant que leur "Journal des écarts" est tenu à jour.

Toute divergence constatée se **signale**, ne se tranche pas silencieusement.

## §C — Questions ouvertes (À NE PAS TRANCHER ICI)

Ces cinq questions conditionnent des pans entiers de l'architecture. Ce jeu de docs les documente,
propose des options et leurs conséquences, et **s'arrête avant de choisir**. Certaines bloquent
d'autres documents — marquées explicitement.

**1. Après retrait du plugin Spotify, d'où vient l'audio ?** — **TRANCHÉE le 29/07/2026 : Option B.**
Sous « mode légal total », le module 03 (SFTP/dossier réseau/second compte) devient LA
fonctionnalité centrale d'acquisition du noyau, à égalité avec Spotify dès l'écran d'accueil.
Raison : c'est la seule option qui garantit que le noyau vendable ne dépend jamais de spotDL/YouTube
(le risque juridique le plus grave identifié dans l'audit du 29/07/2026 — précédent YouTube-mp3.org
vs. précédent youtube-dl). Spotify (et donc spotDL/YouTube) reste confiné au plugin, non vendu
(§F). Conséquence directe à traiter dans `13_SOURCES_AUDIO_NOYAU.md` : repenser l'écran d'accueil
pour mettre ce chemin en avant, et évaluer si module 03 doit être formellement "promu" hors de son
statut actuel de module Phase 2 parmi d'autres. *(Texte original des trois options conservé
ci-dessous pour mémoire.)*
- *Option A — fichiers déjà possédés uniquement.* Rips CD, achats numériques déjà sur disque. Le
  noyau ne "découvre" jamais de nouveaux titres par lui-même, il range ce que l'utilisateur pointe.
- *Option B — le module 03 (dossier/réseau/SFTP) devient LA fonctionnalité centrale d'acquisition
  du noyau*, pas une entrée discrète en Réglages §08. Implique de repenser l'écran d'accueil
  ("Bienvenue dans Déspote Hi-Fi") pour mettre ce chemin en avant à égalité avec Spotify.
- *Option C — combinaison* : noyau strictement passif (lit ce qui existe), acquisition entière
  déléguée aux plugins (Spotify aujourd'hui, Bandcamp/Qobuz/autres demain via le même point
  d'extension "source d'import" défini en `10_ARCHITECTURE_PLUGINS.md`).
- Conséquence directe : le poids par défaut du wizard d'onboarding, et si module 03 doit être
  "promu" hors de son statut actuel de module Phase 2 parmi d'autres.

**2. Les données créées par le plugin (spotify_id, snapshot_id, tokens) survivent-elles à sa
désinstallation ?** — **TRANCHÉE le 29/07/2026 : Option A/C fusionnées, proposée par l'agent et non
contredite par l'utilisateur (à confirmer explicitement si besoin de revenir dessus).** Désinstaller
le plugin supprime exactement les tables/colonnes qu'il déclare posséder dans son manifeste (10) ;
tout ce que le noyau a lui-même écrit reste, même dérivé d'un import Spotify passé (titre/artiste/
durée/chemin — déjà noyau). Raison : c'est la seule lecture cohérente avec §E (définition vérifiable
de "noyau propre" = zéro trace Spotify sans le plugin) une fois qu'on vise un noyau vendable, pas
seulement une désinstallation propre en usage privé. *(Texte original des trois options conservé
ci-dessous pour mémoire.)*
- *Option A — tout part avec le plugin.* Désinstaller supprime les tables/colonnes qu'il possède.
  Le fichier audio et les métadonnées locales (titre/artiste/durée/chemin, toujours noyau) restent ;
  le lien vers le catalogue Spotify disparaît définitivement.
- *Option B — les données restent, orphelines mais lisibles.* Le noyau ignore simplement les
  colonnes qu'il ne comprend pas. Réinstaller le plugin plus tard les retrouve intactes.
- *Option C — hybride explicite* : seules les colonnes/tables déclarées "propriété du plugin" dans
  son manifeste (10) partent ; tout ce que le noyau a lui-même écrit (même dérivé d'un import
  Spotify passé) reste.
- Une bibliothèque importée depuis Spotify doit-elle rester utilisable sans le plugin ? C'est
  exactement cette question, posée autrement.

**3. Le module 05 (push vers Spotify, jamais commencé) devient un sous-module du plugin — le
maintient-on au programme, ou l'abandonne-t-on ?**
- Non bloquante en soi (zéro ligne codée à ce jour, cf. `05_MODULE_SCAN_LOCAL_PUSH.md`, Journal des
  écarts vide) — mais conditionne si `11_PLUGIN_SPOTIFY.md` doit lui réserver une place ou l'omettre.

**4. Plugins tiers autorisés un jour, ou plugins écrits par l'auteur seul ?**
- Si tiers un jour : le manifeste (10) devient une **API publique versionnée à maintenir**, avec
  compatibilité ascendante, revue de sécurité par plugin avant installation — et le modèle de
  menace de `10_ARCHITECTURE_PLUGINS.md` §🔐 doit changer de nature (isolation réelle nécessaire,
  pas seulement déclarative).
- Si auteur seul : le manifeste sert l'auditabilité et la séparation des responsabilités, pas la
  défense contre un acteur malveillant — s'écrit honnêtement comme tel plutôt que d'inventer des
  garde-fous décoratifs qui ne protègent contre rien de réel dans ce cas.

**5. Monétisation de thèmes/extensions — hors périmètre Phase 3.** Ne rien concevoir pour ça
aujourd'hui, mais noter ce que l'architecture ne doit pas rendre impossible plus tard :
- Le manifeste de capabilities (10) ne doit jamais présumer qu'un plugin est gratuit ou interne.
- Le noyau ne doit imposer aucun appel réseau/télémétrie qui rendrait un plugin tiers payant
  impossible à isoler proprement.
- Le principe directeur ("le noyau fonctionne intégralement sans aucun plugin") est déjà, en soi,
  la meilleure garantie qu'une distribution payante d'extensions reste concevable sans casser
  l'usage gratuit de base — c'est une conséquence heureuse du principe, pas une raison de le
  renforcer artificiellement pour ce cas précis.

**6. Phase 4 (déploiement Linux/Mac + développement mobile Android/iOS) — hors périmètre Phase 3,
noté le 29/07/2026.** Annoncée par l'utilisateur avant la clôture de Phase 3, explicitement pour
que l'architecture en cours ne l'ignore pas puis doive être refaite. Le mobile restera en
développement "le plus longtemps possible" sans déploiement réel (stores) — même logique que Q5 :
ne rien concevoir pour ça maintenant, seulement noter ce que Phase 3 ne doit pas rendre impossible.
- **Desktop Linux/Mac** : risque faible, pas architectural. Electron est déjà multi-plateforme ;
  le seul soin à avoir dans le code noyau écrit pendant Phase 3 est l'hygiène habituelle (
  `app.getPath('userData')` plutôt que `%APPDATA%` en dur, `path.join` plutôt que des chemins à
  backslashes). `vendor/spotdl/spotdl.exe` est Windows-only aujourd'hui — point de packaging pour
  plus tard (spotDL publie des builds Linux/Mac), pas un problème de conception.
- **Mobile Android/iOS** : rupture de runtime totale, pas un portage — Electron/Node ne tournent
  pas sur mobile, ni `better-sqlite3-multiple-ciphers`, ni `@napi-rs/keyring`. Ce que ça implique
  concrètement pour `10_ARCHITECTURE_PLUGINS.md` en cours de rédaction : le contrat logique du
  noyau (signatures de fonctions, formes de données échangées) doit rester exprimable en données
  simples indépendantes des types Electron (`ipcMain`/`contextBridge`) — pas une nouvelle couche
  d'abstraction à construire maintenant, juste discipliner un pattern déjà largement en place
  (`listArtists`, `getTracksBySpotifyIds`... : fonctions pures enveloppées par de fins handlers
  IPC). `electron/db/schema.ts` (DDL SQL) est le contrat portable entre runtimes ; l'implémentation
  d'accès aux données ne l'est pas et devra être entièrement réécrite pour mobile le moment venu —
  ce n'est pas à résoudre aujourd'hui.
- **Convergence avec Q1 (déjà tranchée)** : un noyau mobile ne pourrait de toute façon jamais
  embarquer spotDL/YouTube — Apple App Store et Google Play interdisent tous deux le téléchargement
  et l'exécution de code arbitraire, et sanctionnent le "stream ripping" bien plus agressivement
  qu'un exécutable Windows discret. La décision Q1 (module 03 promu, Spotify/spotDL confiné au
  plugin non vendu) est donc déjà alignée avec Phase 4 — aucune reprise à prévoir de ce côté.
- Rien d'autre à trancher ici. Revisiter formellement à la clôture de Phase 3, pas avant — pas de
  `00_PHASE4_INDEX.md` créé aujourd'hui, ce serait prématuré tant que Phase 3 n'est pas close.

**Divergence signalée dans le prompt d'origine de cette phase, non tranchée ici :** la question 2
est marquée comme bloquante pour les docs "10 et 17". Ce jeu de livrables ne contient que `00` et
`10`→`16` — aucun doc `17` n'a été commandé. Possibilités : un identifiant réservé pour un futur
document (ex. un doc de compatibilité inter-plugins non encore cadré), ou une erreur de frappe pour
`16`. Signalé plutôt que corrigé en silence — à clarifier avec l'auteur du prompt avant de
considérer qu'un doc manque.

## §D — Séquencement

| Ordre | Doc | Sujet | Dépend de |
|---|---|---|---|
| 1 | `00_PHASE3_INDEX.md` | Ce fichier | — |
| 2 | `10_ARCHITECTURE_PLUGINS.md` | Contrat noyau/plugin, manifeste, modèle de menace | Q4 pour le modèle de menace définitif ; Q2 pour l'espace de schéma définitif — les deux sont documentés avec les deux branches en attendant |
| 3 | `11_PLUGIN_SPOTIFY.md` | Extraction de l'intégration Spotify existante | 10 (le contrat que l'extraction doit respecter) |
| 4 | `12_METADONNEES_NOYAU.md` | MusicBrainz + Cover Art Archive par défaut | 10 (espace de schéma), s'appuie sur du code déjà écrit le 28/07/2026 (module 04) |
| 5 | `13_SOURCES_AUDIO_NOYAU.md` | D'où vient l'audio sans Spotify | 🔴 Q1 (non tranchée — le doc décrit les options sans choisir) |
| 6 | `14_MODULE_PAROLES_LRC.md` | Édition .lrc + récupération LRCLIB en plugin | 10 pour le contrat plugin de la récupération auto |
| 7 | `15_GAMIFICATION.md` | play_history, succès, progression | 12/13 pour les données qu'elle observe ; ne dépend d'AUCUN plugin par construction |
| 8 | `16_BASCULE_ET_AUDIT.md` | Plan de migration + `audit.ps1` v3 | Tous les précédents ; nécessite une sauvegarde réelle (module 06) avant exécution |

## §E — Définition VÉRIFIABLE de "noyau propre"

Pas une intention — une liste de conditions binaires, testables mécaniquement, qui composeront les
nouveaux checks d'`audit.ps1` v3 (`16_BASCULE_ET_AUDIT.md`) :

1. `findstr /s /i "spotify" electron\ src\` **hors du dossier `plugins/`** → zéro résultat.
2. L'app démarre, active un profil, affiche la bibliothèque et lit un fichier audio local avec le
   dossier `plugins/` **physiquement absent du disque** (pas juste désactivé en configuration).
3. `PRAGMA table_info` sur une base créée par le noyau seul ne contient **aucune** des
   colonnes/tables listées comme "propriété plugin" dans `16_BASCULE_ET_AUDIT.md` (`oauth_tokens`
   absente, `download_queue` absente, `tracks.spotify_id`/`spotify_metadata_json` absentes,
   `artists.spotify_artist_id` absente, `playlists.snapshot_id`/`last_synced_at` absentes,
   `tracks.removed_from_source` absente, `app_state` sans clé `spotify_client_id`).
4. `npm run build` réussit avec `plugins/` vide ou absent — aucune erreur de module manquant,
   aucun import cassé côté noyau.
5. Aucun texte visible de l'UI (menus, boutons, écrans) ne mentionne "Spotify" quand `plugins/` est
   absent — vérification manuelle complémentaire au grep statique (une chaîne peut être construite
   dynamiquement et échapper au grep).
6. Le check #1 ci-dessus est automatisé dans `scripts/audit.ps1` v3 et s'exécute au hook
   `pre-push` existant (module 07) — pas seulement vérifié une fois à la main.

## §F — Exclusions actées (reprises telles quelles, non relitigées)

- Zéro partage / seed / upload entre bibliothèques ou entre profils.
- Pas de téléchargement depuis Deezer / Apple Music / YouTube Music / SoundCloud.
- Pas de fusion de bibliothèques entre humains distincts.
- Le format `.lrc` et le moteur de **lecture** des paroles ne changent pas (`src/lib/lrc.ts`,
  `PlayerBar`) — seule l'**édition** s'ajoute (`14_MODULE_PAROLES_LRC.md`).
- Le plugin Spotify n'est ni distribué ni vendu : usage privé, tests. **Précision du 29/07/2026,
  suite à Q1 tranchée en Option B :** ceci couvre aussi spotDL/YouTube — le noyau vendable ne
  télécharge jamais depuis YouTube, cette capacité reste entièrement confinée au plugin Spotify non
  vendu. Les sources d'images propriétaires (Deezer, iTunes, Discogs — CGU confirmées le 29/07/2026
  interdisant explicitement l'usage commercial des Restricted Data, aucune n'offre d'exception) et
  l'accès API MusicBrainz au-delà d'un usage non-commercial (palier payant MetaBrainz dès qu'il y a
  "revenue stream") suivent la même logique : à traiter dans `12_METADONNEES_NOYAU.md`, pas
  supposées acquises pour le noyau vendable par défaut.

## §G — Règle de vie de ces docs

Chaque doc `10`→`16` contient une section **Journal des écarts**, vide à la livraison de cette
phase (aucun code écrit). Dès qu'une session de code touche cette refonte, une ligne datée y
consigne tout écart entre ce qui est décrit ici et ce qui est réellement construit — même
discipline que `00_PHASE2_INDEX.md §F`, pour la même raison : un doc qui décrit une architecture
qui n'existe plus n'est pas imprécis, il est dangereux.

*Fin de l'index. Les documents sont dans les fichiers `10`→`16`.* 🧩
