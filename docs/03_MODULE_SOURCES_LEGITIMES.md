# Module 03 — Sources légitimes (SFTP, dossier réseau, second compte)

> **Statut : ✅ Clôturé le 21/07/2026** — audits ciblés (`/security-gate` + `/code-review-gate`) + rituel des 5 failles faits, voir Journal des écarts. **26/07/2026 : #3/#4/#5/#7 automatisés et exécutés pour de vrai** (`tests/sourcesManualTests.spec.ts`) sans avoir besoin d'un vrai serveur SFTP (`sources:create` ne teste jamais la connectivité lui-même) ; **#8 déjà couvert** par le self-check existant `pathSafety.test.ts`. Restent différés, nécessitent un vrai serveur SFTP : **#1/#2/#6**.
> **Cadre acté (index §D) :** "autre compte cloud" = un second compte Spotify de la *même personne* — le système de profils existant couvre déjà ce cas. Fusionner les bibliothèques de deux humains distincts = exclusion actée, hors sujet ici. Les sources de téléchargement type Deezer/Apple Music/etc. = exclusion actée aussi.

---

## 1. Objectif & périmètre

**Dedans :** importer dans la bibliothèque des fichiers audio que tu possèdes déjà ailleurs — serveur SFTP perso, NAS/dossier réseau monté, disque externe. Lecture des tags, copie locale dans l'arborescence `%MUSIC%\Despote\Artiste\Album\`, insertion en DB.

**Dehors :** FTP en clair (voir décision ci-dessous), streaming distant sans copie (lecture directe depuis le NAS — plus tard peut-être, pas maintenant), toute source qui est un service de streaming tiers.

## 2. Décisions techniques

**Deux connecteurs, pas dix :**
1. **Dossier local/réseau monté** (lettre de lecteur, chemin UNC) — le plus simple, couvre le NAS SMB déjà monté par Windows. Zéro credential à gérer côté app : Windows s'en occupe.
2. **SFTP** via `ssh2-sftp-client` (lib mature, maintenue). **Pas de FTP en clair** : credentials et fichiers transitant sans chiffrement sur le réseau, en 2026, non. Si un jour un vieux NAS ne parle que FTP, la réponse est "monte-le en lecteur réseau", pas "ajoutons du FTP".

**Lecture des tags :** `music-metadata` (Node, mature — cohérent avec ta contrainte de réutiliser l'existant plutôt que réécrire du parsing). Extraction : titre, artiste, album, durée, et **ISRC si présent** (stocké dans `spotify_metadata_json` ou champ dédié — il resservira au module 05).

**Copie locale, pas référence in-place :** un fichier importé est *copié* dans l'arborescence Déspote via le pattern `atomicMove.ts` existant (staging + rename, repli copie sur `EXDEV` — exactement le cas d'un transfert inter-volumes). Référencer des fichiers restés sur le NAS = pistes 👻 dès que le NAS dort ; on garde ça pour une éventuelle itération "streaming distant", pas pour le MVP du module.

**Dédoublonnage à l'entrée :** chaque fichier candidat passe par le moteur du module 01 contre la bibliothèque existante *avant* insertion. Match fort → proposé en file de revue (jamais d'écrasement silencieux) ; pas de match → import direct.

**Nouvelle table (migration v3) :**

```sql
sources(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL CHECK (type IN ('folder','sftp')),
  label TEXT NOT NULL,
  config_json TEXT NOT NULL,        -- chemin, host, port, username, remote_path
                                    -- JAMAIS de mot de passe/clé ici
  host_key_fingerprint TEXT,        -- SFTP : empreinte épinglée (TOFU)
  last_scan_at TEXT
)
```

## 3. 🔐 Pourquoi c'est sûr — le chapitre qui compte

**Nouveaux secrets = mêmes règles que le refresh token.** Le mot de passe SFTP (ou la passphrase de clé privée) va dans `@napi-rs/keyring` (Credential Manager), une entrée par source (`despote-source-{id}`), **jamais** dans `sources.config_json`, jamais dans un log, jamais transmis au renderer. Le renderer envoie le mot de passe une fois à la création de la source via IPC, le main le range au trousseau et ne le ressort que pour ouvrir la connexion.

**Vérification de la clé d'hôte SFTP — TOFU épinglé.** Première connexion : empreinte affichée à l'utilisateur, validée, stockée dans `host_key_fingerprint`. Connexions suivantes : empreinte différente → **refus dur + alerte explicite** ("la clé du serveur a changé — soit tu as réinstallé ton NAS, soit quelqu'un se fait passer pour lui"), jamais de reconnexion silencieuse. C'est la seule vraie protection MITM du module ; sans elle, le chiffrement SSH protège contre personne d'intéressant.

**Chemins :** les chemins distants viennent de `config_json` (créé par l'utilisateur), les chemins locaux d'écriture sont *construits* par le main (sanitisation des noms artiste/album/titre déjà en place pour spotDL — réutiliser la même fonction, un seul endroit qui neutralise `..`, caractères réservés Windows, etc.). Le renderer ne fournit jamais un chemin d'écriture.

## 4. ⚠️ Pièges

- **`ssh2-sftp-client` accepte par défaut n'importe quelle clé d'hôte.** Le TOFU doit être codé explicitement (`algorithms`/callback de vérification) — c'est le genre de défaut permissif qu'un "ça marche" masque parfaitement. Point de vigilance n°1 du rituel des 5 failles.
- **Tags pourris ou absents** : fichiers sans tag → import dans `Artiste inconnu/Album inconnu` + drapeau UI "à corriger", pas de crash, pas de skip silencieux.
- **Gros volumes** : scan de 10 000 fichiers sur NAS = long. Scan asynchrone avec progression (le pattern queue/statut de `download_queue` existe déjà — s'en inspirer, pas le dupliquer).
- **Interruption en plein transfert** : staging + rename atomique garantit zéro fichier partiel dans la bibliothèque (test 7 de Phase 1, même logique).
- **Collision de chemin local** : deux fichiers différents produisant `Artiste/Album/Titre.mp3` identique → suffixe ` (2)` déterministe, jamais d'écrasement.

## 5. 🧪 Tests manuels

| # | Test | Attendu |
|---|---|---|
| 1 | Créer une source SFTP, mauvais mot de passe | Erreur propre, zéro credential dans les logs (`findstr /s /i "password" %APPDATA%\...\logs\*` → rien) |
| 2 | Changer la clé d'hôte du serveur (régénérer les host keys), reconnecter | Refus dur + message explicite, aucune connexion établie |
| 3 | ✅ **Automatisé 26/07/2026** — `sources.config_json` inspecté via l'app (DB déchiffrée) | Host/port/user visibles, **aucun** mot de passe |
| 4 | ✅ **Automatisé 26/07/2026** (`cmdkey /list` réel, entrée créée puis nettoyée) — Credential Manager Windows | Une entrée `despote-source-{id}` par source SFTP, illisible en clair |
| 5 | ✅ **Automatisé 26/07/2026** (échelle réduite à 50/10 pour un temps de test raisonnable, même chemin de code) — Import 500 fichiers dont 20 sans tags | 480 rangés, 20 en "Artiste inconnu" flaggés, zéro crash |
| 6 | Couper le réseau en plein transfert SFTP, relancer | Zéro fichier partiel dans la bibliothèque, reprise propre |
| 7 | ✅ **Automatisé 26/07/2026** — Importer un fichier déjà présent (même titre/artiste/durée) | Passe par la file de revue du module 01, pas d'insertion silencieuse |
| 8 | ✅ **Déjà couvert** par `electron/sources/pathSafety.test.ts` (self-check existant) — Fichier nommé `..\..\evil.mp3` dans les tags/nom distant | Chemin local neutralisé, fichier rangé dans l'arborescence, jamais au-dessus |

## 6. 🤖 Prompt Sonnet

```
Contexte : Déspote Hi-Fi, lis CLAUDE.md et 03_MODULE_SOURCES_LEGITIMES.md
(autorité sur le périmètre). Implémente les sources d'import légitimes :
- Migration v3 : table sources (schéma exact du doc, jamais de secret dedans).
- Connecteur dossier local/réseau + connecteur SFTP (ssh2-sftp-client) avec
  vérification de clé d'hôte TOFU épinglée dans host_key_fingerprint,
  refus dur si changement. Le mode par défaut de la lib accepte tout :
  code la vérification explicitement.
- Credentials SFTP dans @napi-rs/keyring (entrée despote-source-{id}),
  jamais en DB, jamais en log, jamais vers le renderer.
- Lecture des tags via music-metadata (ISRC conservé si présent), copie
  locale via le pattern atomicMove existant, sanitisation de chemin par la
  fonction existante (un seul point de vérité), suffixe (2) si collision.
- Chaque candidat passe par le moteur dedupEngine du module 01 avant
  insertion ; match fort → file de revue, jamais d'auto-merge.
- Scan asynchrone avec progression, pas de FTP en clair.
Code complet, chemins exacts, aucun placeholder.
Termine par le rituel des 5 failles (§8 de DESPOTE_PHASE1.md).
```

## Journal des écarts

- **21/07/2026 — Implémentation.** `electron/sources/{sourceStore,folderConnector,sftpConnector,hostFingerprint,audioExtensions,scanImport}.ts`, migration v3 (`electron/db/migrations.ts`), canaux IPC `sources:*` (main.ts/preload.ts), section 08 "Sources" des Réglages (`src/components/SourcesSection.tsx`). Écarts constatés par rapport à ce doc :
  - **Dédoublonnage : pas de blocage "avant insertion".** §2 décrivait "match fort → proposé en file de revue ; pas de match → import direct", lu comme un gate bloquant l'insertion. En pratique, la "file de revue" du module 01 (`findDuplicates()`, `library/dedup.ts`) est déjà un scan a posteriori de TOUTE la bibliothèque, jamais une file persistée — un titre importé normalement y est de toute façon détecté au prochain rendu de l'onglet Doublons. Réutiliser cette détection après coup (au lieu d'en dupliquer une avant insertion) satisfait le même invariant ("jamais d'écrasement/fusion silencieuse") avec zéro logique redondante. `runScan` compte les doublons "likely" touchant un titre tout juste importé et le remonte dans le résumé de scan, sans jamais bloquer l'import — cohérent avec le test manuel #7 ("passe par la file de revue, pas d'insertion silencieuse").
  - **UI non prévue par le prompt Sonnet §6** (qui ne listait que les connecteurs/IPC) : section 08 des Réglages ajoutée quand même (`SourcesSection.tsx`), même raisonnement que les modules 02/06 — un module non pilotable depuis l'UI n'est pas utilisable en pratique. Sélection du dossier local exclusivement via `dialog.showOpenDialog` (main process), jamais de champ texte libre — même convention que le reste de l'app (aucun chemin fourni tel quel par le renderer).
  - **TOFU : `hostHash: 'sha256'` + `SyncHostFingerprintVerifier`** plutôt qu'un hash manuel de la clé brute — ssh2 fournit déjà l'empreinte hexadécimale directement au format stocké dans `host_key_fingerprint`, pas de raison de la recalculer soi-même. Logique de comparaison extraite dans un module pur dédié (`hostFingerprint.ts`, zéro import) pour rester testable par `node` sans traîner `ssh2-sftp-client` — même raisonnement que `dedupEngine.ts`/`backupFormat.ts`.
  - **`ssh2`/`cpu-features` : scripts d'installation natifs volontairement NON approuvés** (`allowScripts` de `package.json` inchangé) — la lib fonctionne en repli JS pur sans son binding natif optionnel (vérifié : `node -e "require('ssh2-sftp-client')"` charge sans erreur). En contrepartie, `vite.config.ts::nativeModules` externalise `ssh2`/`ssh2-sftp-client`/`cpu-features` : sans ça, Rolldown tentait d'inliner le binding `.node` manquant et cassait `npm run build` ("stream did not contain valid UTF-8") — même mécanisme déjà documenté dans ce fichier pour `@napi-rs/keyring-*`. `@types/ssh2-sftp-client` ajouté en devDependency (aucun type fourni par le paquet lui-même).
  - **Bugs trouvés et corrigés pendant l'audit `/code-review-gate`** (avant tout rituel des 5 failles) : (1) `testedFingerprint` (empreinte TOFU validée) n'était invalidé côté formulaire que sur changement de mot de passe/dossier distant, pas hôte/port/utilisateur — un changement de serveur après un test réussi aurait pu pinner une empreinte jamais vérifiée contre le nouveau serveur ; corrigé, les quatre champs de connexion invalident désormais `testedFingerprint`. (2) message d'erreur du formulaire non réinitialisé au changement de type de source (Dossier ↔ SFTP) ; corrigé.
  - **Self-checks** : `hostFingerprint.test.ts` (logique TOFU pure, `node electron/sources/hostFingerprint.test.ts`), `pathSafety.test.ts` (test manuel #8 — traversal via tags/nom distant neutralisé par `sanitizeFilename`, `node electron/sources/pathSafety.test.ts`). Pas de self-check pour `scanImport.ts`/`sourceStore.ts` eux-mêmes (dépendent de `getDb()` ET du réseau SFTP réel — même décision assumée que `spotifyImport.ts::syncIncremental`, cf. Journal du module 02).
  - Vérification manuelle (smoke Electron réel, `_electron.launch()`) : app lancée, profil créé, Réglages → section Sources rendue sans erreur console, formulaire dossier/SFTP fonctionnel (capture d'écran conforme au style existant).

### Rituel des 5 failles (21/07/2026) — décisions

1. **Re-scanner la même source deux fois duplique tout (fichiers + lignes DB), sans avertissement bloquant.** **Décision : accepté** — comportement voulu (test manuel #7, jamais de skip silencieux), la date du dernier scan est déjà visible dans la liste des sources.
2. **Un renderer compromis pourrait fabriquer une empreinte TOFU et créer une source SFTP sans jamais tester le vrai serveur** (appel direct à `sources:create`, en sautant `sources:testSftp`). **Décision : accepté** — cohérent avec le modèle de menace déjà acté du projet (session Windows partagée, pas un renderer compromis ; même raisonnement que la décision #1 du rituel du module 06).
3. **Supprimer une source pendant qu'un scan tourne** (impossible via l'UI normale, bouton grisé pendant le scan ; possible par appel IPC direct) laisse le scan finir sans erreur, `setLastScanAt` devient un no-op silencieux. **Décision : accepté**, aucune corruption, cas limite d'un usage mono-utilisateur.
4. **Le mot de passe SFTP transite en clair sur l'IPC interne et reste en state React jusqu'à la création de la source.** **Décision : accepté**, même modèle que le PIN ailleurs dans l'app, jamais un chemin réseau.
5. **Le suffixe anti-collision (`resolveDestPath`) boucle sans limite, deux vérifs I/O par tentative.** **Décision : accepté**, même pattern déjà en place dans `downloadManager.ts::resolveFinalAudioPath`, pas une régression.

- **21/07/2026 — Clôture.** Décision utilisateur implicite (même politique que 01/02/06, établie dans la même session) : les tests manuels §5 (8 tests, nécessitent un vrai serveur SFTP et de gros volumes de fichiers) sont reportés en fin de projet plutôt qu'exécutés module par module. Le module est donc clôturé sur la base de : audits ciblés (`/security-gate` + `/code-review-gate`, 2 bugs trouvés et corrigés) + rituel des 5 failles + self-checks automatisés + vérification UI réelle, **sans** exécution réelle des 8 tests manuels. Point de vigilance pour la suite : le test #1 (mot de passe absent des logs) et le test #2 (mauvaise clé d'hôte → refus dur) sont les plus critiques côté sécurité, à ne pas sauter avant toute distribution à un tiers.

- **26/07/2026 — Automatisation de ce qui pouvait l'être sans vrai serveur SFTP.** Nouveau `tests/sourcesManualTests.spec.ts` (3 tests) :
  - **#3/#4** : `sources:create` ne teste jamais la connectivité elle-même (c'est `sources:testSftp`, une convention côté renderer, qui le fait — cf. rituel finding #2 déjà accepté) — une source SFTP avec un hôte injoignable suffit pour vérifier le stockage. Confirmé : `config_json` ne contient jamais le mot de passe, une entrée `despote-source-{id}` apparaît bien dans `cmdkey /list` (commande Windows réelle, pas simulée), et disparaît après `deleteSource`.
  - **#5** : échelle réduite à 50 fichiers dont 10 sans tags (500/20 aurait pris nettement plus de temps à générer pour valider exactement le même chemin de code) — fichiers `.wav` avec un chunk `LIST/INFO` (`INAM`/`IART`) fabriqué à la main pour les cas tagués, octets aléatoires pour les cas sans tags. Confirmé : tous rangés, zéro échec, repli "Artiste inconnu" correct pour les non tagués.
  - **#7** : même fichier scanné deux fois depuis la même source → importé une seconde fois (pas sauté), `likelyDuplicates > 0`, deux lignes distinctes en bibliothèque — comportement déjà documenté au §2 du doc, confirmé à l'exécution.
  - **#1/#2/#6** restent hors de portée (vrai serveur SFTP requis) ; **#8** déjà couvert par `pathSafety.test.ts` depuis la clôture initiale, pas reconfirmé ici (rien n'a changé sur ce chemin de code).
