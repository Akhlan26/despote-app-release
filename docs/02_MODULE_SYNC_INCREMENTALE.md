# Module 02 — Sync incrémentale (`snapshot_id`) + infra de migrations

> **Statut : ✅ Clôturé le 21/07/2026, re-clôturé le 25/07/2026** (étape 0 migrations + étape 1 sync incrémentale, chacune avec son rituel des 5 failles + audits ciblés `/security-gate`+`/code-review-gate`). Voir Journal des écarts pour les décisions prises, y compris la réouverture du 25/07 (bugs 02#2/#3/#5 trouvés en tests manuels, corrigés). **Tests manuels §6 reportés en fin de projet** (décision utilisateur, même politique que module 06) — dont la re-vérification de 02#2/#3/#5 après correctif — à faire avant toute distribution.
> Ce module embarquait un prérequis structurel : **la première migration de schéma du projet**. Fait, tous les modules suivants (03, 04, 05) peuvent s'appuyer dessus.

---

## 1. Objectif & périmètre

**Dedans :** re-synchroniser la bibliothèque sans tout refetch — seules les playlists modifiées côté Spotify sont relues, seuls les nouveaux likes sont récupérés, seuls les nouveaux titres entrent en `download_queue`.

**Dehors :** sync temps réel/webhooks (n'existe pas côté API Spotify), sync bidirectionnelle (l'écriture vers Spotify, c'est le module 05 et lui seul), retéléchargement de fichiers déjà présents.

## 2. Étape 0 obligatoire — mécanisme de migrations

Le schéma actuel (9 tables) est créé d'un bloc. Ajouter `snapshot_id` impose un vrai mécanisme, pas un `ALTER TABLE` sauvage :

- `PRAGMA user_version` comme numéro de version du schéma (entier, démarre à 1 pour l'existant).
- `electron/db/migrations.ts` : tableau ordonné `{ version, up(db) }`, appliqué dans **une transaction par migration** à l'ouverture de la connexion (après déchiffrement SQLCipher, avant tout usage).
- Une migration qui échoue → rollback + erreur bloquante explicite à l'activation du profil (réutiliser le pattern `ActivationErrorScreen` de §5bis — le canal `profiles:activate` sait déjà transporter un `{ ok: false, reason }`).
- **Interdit :** modifier `schema.ts` rétroactivement pour les DB existantes. `schema.ts` reste la création à neuf (et passe à la version courante) ; `migrations.ts` est le chemin des DB vivantes. Les deux doivent converger vers un schéma identique — c'est testable (créer à neuf vs migrer, comparer `sqlite_master`).

**Migration v2 :**

```sql
ALTER TABLE playlists ADD COLUMN snapshot_id TEXT;
ALTER TABLE playlists ADD COLUMN last_synced_at TEXT;
ALTER TABLE tracks ADD COLUMN removed_from_source INTEGER NOT NULL DEFAULT 0;
-- mode archive acté le 18/07/2026 — voir §3
```

## 3. Décisions techniques

**Playlists (fast path) :** `GET /me/playlists` renvoie le `snapshot_id` de chaque playlist possédée. Si identique au local → skip total (zéro appel `/items`). Si différent (ou NULL local) → refetch complet des items de *cette* playlist, diff contre le local, mise à jour, nouveau `snapshot_id` stocké. Le `snapshot_id` change aussi pour des éditions cosmétiques (renommage) — refetch pour rien de temps en temps, coût acceptable, ne pas sur-ingénier.

**Titres likés (pas de snapshot côté API) :**
- *Additions* : `GET /me/tracks` trié par date décroissante, pagination stoppée dès qu'on atteint un `added_at` déjà connu localement. Coût = O(nouveautés).
- *Retraits* : indétectables par curseur. Détection par comparaison du `total` renvoyé par l'API vs le compte local ; si mismatch → parcours complet de réconciliation. Proposé aussi en action manuelle "Réconciliation complète" dans l'UI. C'est un compromis assumé : le retrait d'un like est rare et non urgent.

**Mode archive — acté le 18/07/2026 :** un titre retiré des likes/playlists Spotify **reste** dans la bibliothèque locale, marqué `removed_from_source` (colonne incluse en migration v2 ci-dessus), filtrable dans l'UI. Raison : le projet s'appelle "reprendre le contrôle" — laisser Spotify supprimer tes fichiers locaux par ricochet serait exactement l'inverse. Le mode miroir strict (suppression locale) n'est **pas implémenté** et ne le sera pas sans une nouvelle décision explicite, documentée ici et au Journal.

**Download queue :** seuls les `spotify_track_id` absents de `tracks` *et* de `download_queue` sont enfilés — la contrainte `UNIQUE` existante fait déjà le gros du travail, l'insert utilise `INSERT OR IGNORE`.

**Contraintes héritées (§1bis de Phase 1, non négociables) :** les playlists suivies non possédées restent exclues (403 depuis février 2026) ; le batch `GET /v1/tracks?ids=` est mort — la sync doit rester en O(playlists modifiées), jamais en O(toutes les pistes). Avant de rouvrir l'un de ces deux sujets : vérifier qu'un changement d'API a été *annoncé*, pas supposé.

## 4. 🔐 Pourquoi c'est sûr

- Aucun nouveau secret, aucun nouveau scope OAuth — la sync reste en lecture pure avec le refresh token existant.
- Les `snapshot_id` sont des identifiants opaques non sensibles, stockés dans la DB chiffrée comme le reste.
- Moins d'appels réseau = moins de surface d'erreur et moins de bruit dans les logs (qui restent muets sur les tokens, test 5 de Phase 1 toujours applicable).

## 5. ⚠️ Pièges

- **Migrer avant de coder la sync.** Si Sonnet mélange les deux dans un seul commit intestable, refuse : étape 0 = migrations seules + test de convergence schéma, étape 1 = sync.
- **`added_at` local vs Spotify** : le curseur des likes compare l'`added_at` *Spotify* (présent dans la réponse `/me/tracks`), pas le `added_at` local d'import. Ne pas confondre les deux horloges.
- **Playlist supprimée côté Spotify** : disparaît de `/me/playlists` — la marquer `removed_from_source`, ne pas la supprimer localement (cohérent avec le mode archive).
- **Interruption réseau en plein diff** : le diff d'une playlist s'applique en transaction unique — soit l'ancienne version, soit la nouvelle, jamais un mélange.

## 6. 🧪 Tests manuels

| # | Test | Attendu |
|---|---|---|
| 1 | Créer à neuf vs migrer une vieille DB, comparer les schémas | Identiques (`user_version` égal, mêmes tables/colonnes) |
| 2 | Sync sans aucun changement côté Spotify | Log : 0 playlist refetchée, 0 appel `/items`, durée < 2 s |
| 3 | Modifier 1 playlist sur 10 côté Spotify, sync | Exactement 1 refetch `/items` (compter dans le log) |
| 4 | Liker 3 titres, sync | 3 entrées en queue, pagination stoppée tôt (visible au log) |
| 5 | Retirer un like côté Spotify, sync rapide puis réconciliation complète | Sync rapide : rien ; réconciliation : titre marqué retiré, fichier local intact |
| 6 | Couper le wifi pendant le diff d'une grosse playlist, relancer | Playlist dans son état d'avant OU d'après, jamais partiel ; re-sync propre |
| 7 | Double sync consécutive | La seconde est un quasi no-op |

## 7. 🤖 Prompt Sonnet

```
Contexte : Déspote Hi-Fi, lis CLAUDE.md et 02_MODULE_SYNC_INCREMENTALE.md
(autorité sur le périmètre). Deux étapes SÉPARÉES, dans l'ordre :

ÉTAPE 0 — migrations : electron/db/migrations.ts avec PRAGMA user_version,
tableau ordonné de migrations transactionnelles appliqué à l'ouverture,
échec → { ok:false, reason:'migration-failed' } via profiles:activate et
ActivationErrorScreen. Migration v2 : playlists.snapshot_id,
playlists.last_synced_at, tracks.removed_from_source. schema.ts (création
à neuf) mis à jour pour converger. Fournis le test de convergence.

ÉTAPE 1 — sync incrémentale dans electron/import/spotifyImport.ts :
fast path snapshot_id par playlist, curseur added_at pour les likes,
réconciliation complète sur demande, mode archive (removed_from_source,
jamais de suppression locale), INSERT OR IGNORE en download_queue,
exclusion des playlists non possédées (403) inchangée, diffs transactionnels.
Code complet, chemins exacts, aucun placeholder.
Termine CHAQUE étape par le rituel des 5 failles (§8 de DESPOTE_PHASE1.md).
```

## Journal des écarts

- **21/07/2026 — Étape 0 (migrations) codée.** `electron/db/migrations.ts`, câblé dans `connection.ts::getDb()` juste après `applySchema()`, erreur propagée via `profiles:activate` (`reason: 'migration-failed'`) jusqu'à `ActivationErrorScreen` (`ProfilePicker.tsx`). Self-check de convergence : `electron/db/migrations.test.ts` (lancer via `ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron electron/db/migrations.test.ts`, même contrainte ABI que le module 06).
  - **`schema.ts` volontairement NON modifié**, contrairement à ce que §2 pouvait laisser supposer ("schema.ts... passe à la version courante"). Chaque `up()` de migration est gardée par `PRAGMA table_info` (même pattern que les ALTER ad hoc déjà présents dans `schema.ts` pour `spotify_metadata_json`/`playlists.cover_path`) : elle no-op si la colonne existe déjà. Résultat : une base neuve (créée par `schema.ts`, donc SANS les colonnes v2) et une base existante convergent par le **même** chemin de code (`applySchema` puis `runMigrations`), au lieu de deux implémentations séparées de "à quoi ressemble la v2" qui pourraient diverger. Le test de convergence (§6 test #1) vérifie ça directement : colonnes identiques entre une DB neuve et une DB "existante" pré-remplie puis migrée, plus les valeurs par défaut sur les lignes déjà présentes (`removed_from_source=0`, `snapshot_id`/`last_synced_at=NULL`).
  - **`PRAGMA user_version` à 0 traité comme équivalent à version 1** : toute base réelle antérieure à ce module n'a jamais posé ce pragma (défaut SQLite = 0), alors qu'elle contient déjà tout le contenu "v1" (schéma actuel, 11 tables). `runMigrations` traite donc `stored === 0` comme `current = 1`, pas comme "base vide à tout migrer depuis zéro".
  - Rituel des 5 failles (étape 0) : voir décisions ci-dessous.

### Rituel des 5 failles — Étape 0 migrations (21/07/2026)

1. **`PRAGMA user_version = ${migration.version}` en interpolation de chaîne** (PRAGMA n'accepte pas de paramètre lié). **Décision : accepté, sans risque.** `migration.version` vient exclusivement du tableau `MIGRATIONS` codé en dur, jamais d'une entrée utilisateur ou du fichier — aucune injection possible par construction.
2. **Migrations exécutées dans l'ordre du tableau, pas trié par version** — une migration future ajoutée hors séquence (ex. v4 poussée avant v3 dans le fichier) aurait pu s'exécuter dans le mauvais ordre. **Décision : corrigé** — tri explicite par `version` avant boucle.
3. **Une migration future qui toucherait le système de fichiers (pas seulement du SQL) ne serait PAS protégée par le rollback transactionnel** — `db.transaction()` ne protège que les écritures DB, pas un effet de bord fichier. **Décision : accepté pour l'instant** (la seule migration existante, v2, est purement SQL) — à revoir explicitement le jour où une migration a besoin de toucher le disque, pas à découvrir en production.
4. **Migrations séquentielles multi-versions, échec à mi-chemin** (ex. v3 réussit, v4 échoue) : vérifié que chaque migration committe sa PROPRE transaction (y compris son propre `PRAGMA user_version`), donc un échec en v4 laisse la base correctement à v3, pas dans un état intermédiaire ambigu. **Aucune faille — comportement voulu, confirmé par lecture de code.**
5. **Fermeture de l'instance DB avant relance en cas d'échec de migration** (même pattern que `DatabaseKeyOrCorruptionError`) — sans ça, un handle SQLite resterait ouvert (verrou fichier Windows) et "Réessayer" rouvrirait par-dessus un verrou orphelin. **Décision : déjà implémenté dès l'écriture initiale** (`connection.ts`), pas une correction après-coup.

- **21/07/2026 — Étape 1 (sync incrémentale) codée.** `electron/spotify/api.ts` (`SpotifyPlaylist.snapshot_id`, `fetchLikedTracksIncremental`, `fetchLikedTracksTotal`), `electron/import/spotifyImport.ts` (`syncIncremental`, `reconcileLikedTracks`, `upsertPlaylist` étendu pour persister `snapshot_id`/`last_synced_at` — y compris depuis l'import complet, pour que le premier `syncIncremental()` suivant profite déjà du fast path). Câblé : `library:syncIncremental` + `library:reconcileLikedTracks` (main.ts/preload.ts), boutons "Synchroniser (rapide)" et "Réconciliation complète des titres likés" dans Réglages §03.
  - **Pas de self-check automatisé pour cette étape** (contrairement au module 06 et à l'étape 0) — décision assumée, pas un oubli. `syncIncremental`/`reconcileLikedTracks` dépendent à la fois de `getDb()` (Electron) ET d'appels réseau Spotify réels (`getValidAccessToken()`, OAuth) — aucune des deux couches n'est mockée nulle part dans ce repo aujourd'hui, et `importFromSpotify()` (le code existant qu'on étend) n'a lui-même jamais eu de test automatisé, validé uniquement par les tests manuels de Phase 1. Construire une infra de mock pour ce seul module serait disproportionné. Couverture : tests manuels §6 ci-dessous (repoussés en fin de projet, décision utilisateur du 21/07/2026, cf. clôture du module 06).
  - **Divergence doc/schéma — "playlist supprimée côté Spotify" (§5, piège 3).** Le piège dit "la marquer `removed_from_source`" mais la migration v2 (§2) n'ajoute cette colonne qu'à `tracks`, pas à `playlists` — aucune colonne de ce nom n'existe sur `playlists`. Comportement réellement implémenté : une playlist absente de `/me/playlists` lors d'une sync est simplement IGNORÉE par la boucle (ni son `snapshot_id`, ni `playlist_tracks`, ni la ligne `playlists` elle-même ne sont touchés) — ça satisfait littéralement "ne pas la supprimer localement", sans le flag explicite que le texte du piège laissait supposer. Pas de nouvelle colonne ajoutée pour rester dans le périmètre exact de la migration v2 donnée dans le doc ; à trancher explicitement si un signal UI dédié ("cette playlist a disparu de Spotify") devient nécessaire.
  - **Retraits de titres likés : interprétation du mode archive.** Le doc ne précise pas l'opération DB exacte. Décidé : `reconcileLikedTracks()` supprime la ligne `liked_tracks` (la liaison "aimé" — ce n'est plus vrai) mais ne touche jamais `tracks` ni le fichier déjà téléchargé, seulement `removed_from_source = 1` pour rester filtrable. Cohérent avec la promesse du mode archive ("le TITRE reste dans la bibliothèque locale") qui porte sur la ligne `tracks`/le fichier, pas sur le statut "aimé" en tant que tel.

### Rituel des 5 failles — Étape 1 sync incrémentale (21/07/2026)

1. **Détection de retrait par mismatch de total, potentiellement bruitée par une incohérence transitoire côté API Spotify** (eventual consistency entre `/me/tracks?limit=1` et la pagination complète). **Décision : accepté.** Au pire, une réconciliation complète se déclenche pour rien une fois — coûteux (un aller-retour réseau de plus) mais jamais incorrect (`reconcileLikedTracks` est idempotente).
2. **Curseur `added_at` et égalité stricte de timestamps** : si plusieurs titres likés partagent EXACTEMENT le même `added_at` et qu'un crash/fermeture précédent en a laissé certains non enregistrés localement, le curseur (`<=`) pourrait les considérer "déjà connus" indéfiniment. **Décision : accepté, mitigé par construction** — tant que ces titres manquent, le compte local reste inférieur au total distant, ce qui redéclenche `reconcileLikedTracks()` (fetch complet, pas de dépendance au curseur) à CHAQUE sync suivante jusqu'à correction. Le filet de sécurité existe déjà, pas de correctif nécessaire.
3. **`reconcileLikedTracks` exclut les lignes `liked_tracks` dont `tracks.spotify_id IS NULL`** de la détection de retrait. **Décision : accepté, sans impact réel** — `liked_tracks` n'est aujourd'hui alimentée que par les chemins d'import/sync Spotify (toujours avec un `spotify_id`) ; les titres seedés localement (tests E2E) n'ont pas vocation à être réconciliés contre une API qui ne les connaît pas.
4. **Transaction par playlist** (`db.transaction()` dans la boucle de diff) : vérifié que chaque playlist s'applique atomiquement, une interruption réseau à la playlist 40/100 laisse les 39 premières correctement à jour et n'affecte jamais leur état. **Aucune faille — comportement voulu, confirmé par lecture de code** (divergence assumée par rapport à `importFromSpotify`, qui utilise UNE transaction pour tout l'import — correct pour lui, pas pour un diff incrémental, cf. §2 du doc).
5. **`download_queue` non nettoyée pour un titre retiré d'une playlist ou d'unliked** : un téléchargement déjà en attente pour ce titre continue normalement. **Décision : accepté, cohérent avec le mode archive** — le fichier local n'est jamais conditionné à la présence Spotify, un téléchargement qui se termine après un retrait distant n'est pas un bug.

### Audits ciblés (`/security-gate` + `/code-review-gate`, 21/07/2026)

- **Trouvé et corrigé** : la boucle playlists de `syncIncremental()` attrapait TOUTE erreur de `fetchPlaylistItems` (y compris `SpotifyRateLimitedError`) comme "cette playlist est inaccessible (403)" et continuait sur la suivante — un rate-limit est une limite de TOKEN, pas de playlist, donc ça aurait mal étiqueté "ignorée" chaque playlist restante au lieu de stopper proprement la sync avec un message clair. Corrigé : `SpotifyRateLimitedError` est maintenant détectée en premier et relancée telle quelle (même principe que `download/downloadManager.ts`), le message convivial existant (`SpotifyRateLimitedError.message`) remonte tel quel jusqu'à Réglages.
- **Observation, non corrigée (hors périmètre du module 02)** : `importFromSpotify()` (code Phase 1, pas touché par ce module) a exactement le même défaut dans sa boucle playlists — un rate-limit y serait mal étiqueté playlist par playlist plutôt que stoppé proprement. Signalé ici plutôt que corrigé en douce dans un fichier hors scope du module ; à traiter si/quand `importFromSpotify` est retouché.
- Reste : aucune nouvelle fuite de secret, aucun nouveau scope OAuth, toutes les requêtes SQL du module restent paramétrées (vérifié sur `migrations.ts`, `spotifyImport.ts`).

- **21/07/2026 — Vérification post-clôture.** Re-contrôle du code pour les décisions "corrigé" des deux rituels des 5 failles : tri explicite par `version` avant boucle confirmé (`migrations.ts::runMigrations`), fermeture de l'instance DB avant relance sur échec de migration confirmée (`connection.ts`), `SpotifyRateLimitedError` bien relancée en premier dans la boucle playlists de `syncIncremental` (`spotifyImport.ts`, cf. audit ciblé). Self-check `migrations.test.ts` relancé (`ELECTRON_RUN_AS_NODE=1 electron`) : vert. Aucun self-check équivalent pour l'étape 1 (sync réseau, cf. Journal ci-dessus — décision assumée) : les tests manuels §6 restent la seule couverture pour cette étape, tous encore à exécuter en conditions réelles (compte Spotify réel, coupure réseau) — reportés en fin de projet, même politique que le module 06.

- **25/07/2026 — Réouverture puis re-clôture : deux bugs trouvés en exécutant enfin les tests manuels §6 (02#2/#3/#5), corrigés.** L'utilisateur a exécuté les tests manuels reportés depuis le 21/07 — ce sont eux qui ont révélé les bugs, pas une relecture de code.
  - **02#2/#3 (affichage trompeur)** : `App.tsx` gardait `importResult` et `syncResult` dans deux états séparés, jamais effacés l'un par l'autre. Cliquer "Importer" une fois puis "Synchroniser (rapide)" ensuite laissait l'ancien résumé d'import complet ("Playlists importées : N") affiché AU-DESSUS du résumé de sync réel, donnant l'impression que la sync réimporte tout — alors que la logique de fast-path (`syncIncremental`, déjà correcte) ne refetchait bien que les playlists modifiées. Corrigé : `handleImport`/`handleSync` effacent maintenant le résultat/l'erreur de l'autre action au démarrage.
  - **02#5 (retrait non visible)** : un retrait détecté par `reconcileLikedTracks()` (like retiré côté Spotify) ou par le diff de `syncIncremental()` (titre retiré d'une playlist) était bien appliqué EN BASE, mais la vue actuellement affichée ("Titres likés" ou une playlist quelconque) restait sur son cache (`playlistTrackCacheRef`, `App.tsx`), jamais invalidé après import/sync/réconciliation/restauration — seulement après un téléchargement. Corrigé : ces quatre chemins appellent maintenant `performTrackListsRefresh()` (helper déjà existant pour ce cas précis, simplement pas branché partout).
  - Ces deux bugs partagent la même cause racine (état de résumé/cache jamais invalidé par le bon déclencheur) — un seul correctif par catégorie, pas un patch par symptôme.
  - **Tests § 6 restant à re-vérifier en conditions réelles après ce correctif** (reportés, décision utilisateur du 25/07/2026, même politique que le 21/07) : 02#2, 02#3 et 02#5 (confirmer que le correctif résout bien ce qui a été observé) ; 02#6 (coupure réseau en plein diff, jamais exécuté) reste également en attente, sans rapport avec ce correctif.
