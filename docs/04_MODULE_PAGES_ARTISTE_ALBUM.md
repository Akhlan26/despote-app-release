# Module 04 — Pages Artiste/Album (discographie complète)

> **Statut : ⬜ après Phase 2** (acté en session précédente : légitime, scoping simple).
> Lecture pure de l'API Spotify — aucun nouveau scope, aucun nouveau secret.

---

## 1. Objectif & périmètre

**Dedans :** page Artiste (discographie complète via API, y compris albums/titres absents de la bibliothèque locale, affichés "fantômes" avec bouton *Télécharger* → `download_queue` existante) et page Album (tracklist complète, présents vs manquants). Cache local agressif.

**Dehors :** artistes "similaires", recommandations, top titres mondiaux — pas une copie de Spotify, une bibliothèque avec du contexte. Toute écriture vers Spotify (module 05).

## 2. ⚠️ Préalable — un bug latent du schéma à corriger d'abord

`artists(name UNIQUE NOT NULL)` : deux artistes homonymes distincts (ça existe, et pas qu'un peu) **fusionnent silencieusement** dans la table actuelle. Tant que la clé d'identité était le nom, c'était invisible ; dès qu'on affiche des discographies par artiste, ça devient faux à l'écran.

**Migration v4 :**

```sql
ALTER TABLE artists ADD COLUMN spotify_artist_id TEXT;
CREATE UNIQUE INDEX idx_artists_spotify_id ON artists(spotify_artist_id)
  WHERE spotify_artist_id IS NOT NULL;
-- L'unicité migre vers l'id Spotify. La contrainte UNIQUE(name) d'origine
-- reste physiquement (SQLite ne droppe pas une contrainte inline sans
-- recréer la table) → recréation de table artists dans la migration :
-- CREATE artists_new sans UNIQUE(name) → INSERT SELECT → DROP → RENAME.
-- Backfill de spotify_artist_id depuis tracks.spotify_metadata_json quand
-- l'info y est ; sinon rattrapage paresseux au premier affichage de la page
-- artiste (GET /v1/tracks/{id} unitaire — le batch est mort, §1bis).
```

Les homonymes déjà fusionnés dans les données existantes ne se sépareront pas par magie : le backfill assigne l'id du premier match, une action UI "scinder cet artiste" est hors périmètre v1 (backlog léger) — le noter honnêtement plutôt que prétendre que la migration répare le passé.

## 3. Décisions techniques

- **Endpoints** : `GET /v1/artists/{id}/albums` (paginé, `include_groups=album,single,compilation`) et `GET /v1/albums/{id}/tracks` (paginé). ⚠️ **Règle §1bis avant de coder** : vérifier que ces endpoints n'ont pas rejoint le cimetière du batch tracks depuis (tester à la main avec un token valide *avant* la session Sonnet — 10 minutes qui évitent une session entière dans le mur).
- **Cache (migration v4 aussi)** : table `api_cache(cache_key PK, payload_json NOT NULL, fetched_at NOT NULL)`. TTL 7 jours + bouton "actualiser" manuel. Objectif : la page artiste se rouvre offline et n'assomme pas l'API (rate limits Spotify réels).
- **Fantômes → téléchargement** : un titre absent localement affiche *Télécharger* → `INSERT OR IGNORE` en `download_queue` avec son `spotify_track_id` — le pipeline existant (spotDL, staging, atomicMove) fait le reste sans une ligne de plus.
- **Navigation** : clic sur artiste/album depuis `TrackTable` → page dédiée. Réutiliser la virtualisation existante pour les grosses discographies.

## 4. 🔐 Pourquoi c'est sûr

- Lecture pure, scopes inchangés, aucun secret nouveau. Le cache ne contient que des métadonnées publiques de catalogue — il vit dans la DB chiffrée par cohérence, pas par nécessité.
- Le bouton *Télécharger* ne fait transiter qu'un `spotify_track_id` (string opaque validée côté main contre le format Spotify) — pas d'URL, pas de chemin, rien d'injectable dans la commande spotDL au-delà de ce que le pipeline actuel accepte déjà.

## 5. ⚠️ Pièges

- **Pagination** : certains artistes ont 200+ releases (rééditions, compiles). Paginer jusqu'au bout, mais afficher progressivement — pas d'écran blanc de 8 secondes.
- **Doublons de releases** : le même album existe en 3 éditions régionales. Dédoublonner à l'affichage par (nom normalisé + année) avec un toggle "tout afficher" — c'est cosmétique, pas de la donnée.
- **Marchés** : `available_markets` peut rendre des titres non téléchargeables par spotDL — l'échec arrivera dans la queue avec son statut d'erreur existant, ne pas essayer de le prédire.
- **Offline** : cache expiré + réseau coupé → afficher le cache périmé avec un bandeau "données du {date}", jamais une page vide (test 4 de Phase 1, même philosophie).

## 6. 🧪 Tests manuels

| # | Test | Attendu |
|---|---|---|
| 1 | Créer à neuf vs migrer, comparer schémas | Convergence (routine héritée du module 02) |
| 2 | Deux artistes homonymes réels (en importer un via une playlist test) | Deux lignes distinctes, deux pages distinctes |
| 3 | Page d'un artiste à 100+ releases | Affichage progressif, pagination complète, UI fluide |
| 4 | Rouvrir la même page artiste | Zéro appel réseau (cache < 7 j — vérifier au log) |
| 5 | Réseau coupé, ouvrir une page déjà visitée | Cache affiché + bandeau date, zéro crash |
| 6 | *Télécharger* sur un titre fantôme | Entrée en queue, pipeline normal, fichier rangé, piste passe de fantôme à locale |
| 7 | *Télécharger* deux fois le même fantôme | Une seule entrée en queue (`UNIQUE` + `OR IGNORE`) |

## 7. 🤖 Prompt Sonnet

```
Contexte : Déspote Hi-Fi, lis CLAUDE.md et 04_MODULE_PAGES_ARTISTE_ALBUM.md.
PRÉALABLE : je confirme avoir testé à la main que /v1/artists/{id}/albums et
/v1/albums/{id}/tracks répondent encore (règle §1bis). [Ne coder qu'après ce OK.]
Tâche :
- Migration v4 : recréation de artists sans UNIQUE(name), ajout
  spotify_artist_id + index unique partiel, backfill depuis
  tracks.spotify_metadata_json, rattrapage paresseux sinon ; table api_cache.
- spotify/api.ts : fetch paginé discographie + tracklist, cache TTL 7 j,
  refresh manuel, validation du format des id côté main.
- UI : pages Artiste et Album, titres fantômes avec Télécharger →
  INSERT OR IGNORE en download_queue, affichage progressif, bandeau cache
  périmé en offline, dédoublonnage cosmétique des éditions avec toggle.
Code complet, chemins exacts, aucun placeholder.
Termine par le rituel des 5 failles (§8 de DESPOTE_PHASE1.md).
```

## Journal des écarts

- **27/07/2026 — Préalable §1bis vérifié avant codage.** `GET /v1/artists/{id}/albums` (Pitbull, `include_groups=album,single,compilation`) et `GET /v1/albums/{id}/tracks` testés à la main via la console officielle Spotify (utilisateur connecté à son compte réel) : réponses paginées normales (`items`, `next`, `total`), aucune dépréciation. Feu vert pour coder.

- **27/07/2026 — Migration réellement en version 5, pas 4.** Ce doc (§2) parle de "Migration v4" — écrit avant que la version 4 ne soit prise entre-temps par le module 07 (`ignored_downloads`, cf. `electron/db/migrations.ts`). Le code fait foi (CLAUDE.md, Ordre d'autorité) : c'est la migration **version 5**.

- **27/07/2026 — Bug trouvé et corrigé dans le mécanisme de migrations LUI-MÊME, avant même d'écrire cette migration.** La recette du §2 (recréer `artists` : `CREATE artists_new` → `INSERT SELECT` → `DROP` → `RENAME`) suppose `PRAGMA foreign_keys = OFF` pendant l'opération pour éviter qu'un `DROP TABLE artists` référencée par `tracks`/`albums` (`ON DELETE CASCADE`) ne cascade. Or `runMigrations` exécute chaque `up()` À L'INTÉRIEUR d'un `db.transaction()`, et SQLite traite ce PRAGMA comme un no-op au milieu d'une transaction (documenté). Vérifié empiriquement avant d'écrire le vrai code (petit script jetable, `ELECTRON_RUN_AS_NODE=1 electron`) : basculer `foreign_keys = OFF` DANS le `up()` ne désactivait rien, et le `DROP TABLE` supprimait réellement toutes les lignes `tracks`/`albums` dépendantes. Corrigé dans `migrations.ts::runMigrations` : le PRAGMA bascule maintenant AUTOUR de `db.transaction()` (jamais dedans), remis à `ON` après chaque migration y compris en cas d'échec. Revérifié avec le même script : les tracks survivent, et l'enforcement FK reprend normalement juste après. Ce correctif profite à toute future migration qui recréerait une table référencée, pas seulement celle-ci.

- **27/07/2026 — Backend livré (API + cache + téléchargement fantôme + IPC), pause avant l'UI (décision utilisateur).**
  - `spotify/api.ts` : `fetchArtistAlbums` (`/v1/artists/{id}/albums`, `include_groups=album,single,compilation`) et `fetchAlbumTracks` (`/v1/albums/{id}/tracks`), paginées via `paginateAll` déjà en place. `SpotifyAlbumTrackSimplified` distinct de `SpotifyTrack` : cet endpoint ne renvoie ni `album` ni `external_ids` (vérifié en pratique, pas supposé).
  - **Deuxième bug de plan trouvé (pas de code, juste la lecture de `downloadManager.ts`) : le fantôme-vers-`download_queue` du §3 ("`INSERT OR IGNORE`... le pipeline existant fait le reste") ne fonctionne PAS tel quel.** Le worker sélectionne sa file via `JOIN tracks t ON t.spotify_id = q.spotify_track_id` — un fantôme (aucune ligne `tracks`) resterait en queue indéfiniment, jamais ramassé. Corrigé : `library/artistAlbum.ts::enqueueGhostTrackDownload` crée d'abord la ligne `tracks` via `fetchFullTrack` (métadonnées complètes, ISRC/jaquette requis par spotDL — l'objet simplifié de la tracklist album ne suffit pas) + `upsertTrack` (exporté depuis `spotifyImport.ts`, réutilisé tel quel — gère aussi le cas merged-away), puis met en queue. Zéro nouvelle dépendance.
  - `library/artistAlbum.ts` : cache lecture/écriture sur `api_cache` (TTL 7j, `forceRefresh` court-circuite), `resolveSpotifyArtistId` (rattrapage paresseux si la migration n'a pas pu backfiller un artiste), `getArtistDiscography`/`getAlbumTracks` (repli sur cache périmé si le réseau échoue — `stale: true` pour que l'UI affiche le bandeau, doc §5), `enqueueGhostTrackDownload` (ci-dessus). `ArtistNotLinkedError` renvoyée en résultat balisé (`{ok: false, reason: 'not-linked'}`) plutôt que jetée à travers l'IPC, même convention que `profiles:activate`.
  - IPC (`main.ts`/`preload.ts`) : `artist:getDiscography`, `album:getTracks`, `download:enqueueGhostTrack`. `spotify_track_id`/`spotify_album_id` validés contre le format réel (22 caractères base62) avant tout usage — jamais un chemin, une URL, ni du SQL libre.
  - **Pas de self-check `node --test` pour `artistAlbum.ts`** : ce module appelle `getDb()` lui-même dans ses fonctions publiques, même catégorie que `library/dedup.ts`/`import/spotifyImport.ts` dans ce repo — aucun des deux n'a de test unitaire, validés seulement via e2e. Tenté puis abandonné : exporter les parties pures (cache, résolution paresseuse) pour un test direct échoue à l'exécution (`node --test` sur des fichiers `.ts` exige des imports relatifs avec extension explicite ; `connection.ts` et tout ce qu'il importe n'en ont pas, comme le reste du repo — corriger ça en cascade pour un seul test aurait été un refactor hors sujet). La logique de résolution/backfill est déjà couverte indirectement par le self-check de la migration (même algorithme). Reste à couvrir en e2e une fois l'UI branchée : `getArtistDiscography`/`getAlbumTracks` (cache frais/périmé/absent) et `enqueueGhostTrackDownload` côté "déjà local" (testable sans vrai compte Spotify) — le côté "vraiment fantôme" appelle `fetchFullTrack` en réseau réel, même limite que le reste du module (nécessite un vrai compte Spotify, cf. `CLAUDE.md`).
  - Vérifié : `npm test` (8/8), `npm run typecheck` (vert), `npx playwright test` (42/42, confirme que la migration s'applique proprement sur les profils de test existants sans rien casser).

- **27/07/2026 — UI livrée (pages Artiste/Album, navigation, style `/brutalism`) + bug critique trouvé et corrigé en cours de route.**
  - **Bug critique** : `upsertArtist` (`spotifyImport.ts`) et la fusion de backup (`backupFormat.ts::applyMerge`) reposaient tous les deux sur `INSERT INTO artists (name) VALUES (?) ON CONFLICT(name) DO NOTHING` — valide tant que `artists.name` portait `UNIQUE(name)`. La migration v5 a retiré cette contrainte (c'est son but), rendant cette clause `ON CONFLICT` invalide (aucune contrainte à cibler) : **toute création d'artiste échouait avec une erreur SQLite**, silencieusement avalée par le scan de sources (100 % d'échecs) et par la fusion de restauration. Trouvé en relançant `npx playwright test` en entier après la phase UI (3 tests jusque-là verts ont échoué : `sourcesManualTests.spec.ts` #5, `mergeRestore.spec.ts`, `backupManualTests.spec.ts` "file_path arbitraire") — pas en le cherchant activement, la suite complète l'a révélé. Corrigé aux deux endroits (select-puis-insert au lieu de `ON CONFLICT`) ; `upsertArtist` fait au passage le vrai travail du module : priorité à `spotify_artist_id` quand connu (deux homonymes restent deux lignes), repli sur le nom sinon (import 100 % local, module 03 — même limite qu'avant). `upsertTrack` passe maintenant `track.artists[0]?.id` à chaque import/sync, pas seulement au moment de la migration — sans ce fil, la correction n'aurait profité qu'aux données déjà là au moment de la migration. `applyMerge` (backup) reste par nom (le backup n'exporte pas `spotify_artist_id` — rattrapage paresseux au premier affichage de la page artiste, `spotify_metadata_json` étant préservé par le backup).
  - **UI** : `ArtistView.tsx` (grille façon `PlaylistsGrid`, dédoublonnage cosmétique par nom+année avec toggle "afficher toutes les éditions", bandeau cache périmé, bouton Actualiser) et `AlbumView.tsx` (hero façon `PlaylistView`, tracklist présents/fantômes, bouton Télécharger par fantôme). `SpotifyCover.tsx` sert les pochettes via une nouvelle route `despote-media://spotify-cover` (main process fetch + cache disque, URL validée contre le domaine exact `i.scdn.co` avant tout fetch — sinon bloquée par la CSP `img-src` et contraire à l'invariant "jamais d'appel réseau externe depuis le renderer").
  - **Navigation** : nom d'artiste/album cliquable directement dans `TrackTable`/`PlaylistView` (pas de nouvelle entrée sidebar, même principe que `duplicates`). Un album local sans lien Spotify affiche un toast plutôt que de naviguer vers une page vide (`resolveAlbumSpotifyId`, symétrique de `resolveSpotifyArtistId` mais côté album, sans backfill dédié — un album a rarement plus de 2-3 titres locaux à vérifier).
  - **Vérifié réellement, pas juste supposé** : lancement manuel de l'app (Playwright, capture d'écran) confirmant navigation + état "non lié" + bouton Retour ; 3 nouveaux tests e2e permanents (`tests/artistAlbum.spec.ts`) couvrant ce qui est automatisable sans compte Spotify réel (état non-lié, album local non lié, téléchargement fantôme côté "déjà local" — idempotent, ne déclenche jamais `fetchFullTrack`). `npm test` (8/8), `npm run typecheck`, `npm run build`, `npx playwright test` (45/45) tous verts après correctif.
  - **Reste hors de portée sans compte Spotify réel** (même catégorie que le reste du module, cf. plus haut) : le rendu réel de la discographie/tracklist avec vraies pochettes, le dédoublonnage d'éditions sur de vraies données, et le téléchargement fantôme côté "vraiment fantôme" (appelle `fetchFullTrack` en réseau réel).
  - **Pas encore fait** : gates de clôture (`/security-gate`, `/code-review-gate`), rituel des 5 failles, tests manuels §6 en conditions réelles — le module n'est pas clôturé, seulement construit et vérifié dans les limites de cet environnement.

- **27/07/2026 — Premier test manuel en conditions réelles (vrai compte Spotify, bibliothèque existante) : `HTTP 400` sur `/v1/artists/{id}/albums`.** Deux correctifs faits en attendant le diagnostic exact (le corps de la réponse Spotify n'était pas encore capturé, donc la vraie raison du 400 restait inconnue) :
  - `spotifyFetch` (spotify/api.ts) inclut désormais le corps de la réponse dans le message d'erreur — un statut HTTP seul ne suffisait pas à diagnostiquer.
  - `resolveSpotifyArtistId`/`resolveSpotifyAlbumId` (artistAlbum.ts) valident maintenant la FORME de l'id (22 caractères base62) avant de le renvoyer — un id déjà posé mais mal formé (backfill historique bogué, ou toute autre corruption) déclenche une nouvelle tentative de dérivation plutôt que d'être servi tel quel indéfiniment ; toujours invalide après ça → traité "non lié" (repli propre) plutôt qu'un appel réseau voué à l'échec. Auto-réparant : une valeur invalide stockée est écrasée dès qu'une bonne peut être re-dérivée.
  - **Cause racine confirmée par le retour utilisateur** (corps de la réponse capturé grâce au correctif ci-dessus) : `{"error":{"status":400,"message":"Invalid limit"}}`, reproduit à l'identique sur DEUX artistes différents (System Of A Down, Christophe Beck) — donc pas un id corrompu comme supposé, un vrai rejet de `limit=50` par `/v1/artists/{id}/albums`. Cet endpoint n'avait été vérifié (règle §1bis) qu'avec `limit=10` (test manuel du 27/07/2026 via la console officielle) — 50 n'a jamais été confirmé, juste réutilisé par réflexe depuis d'autres endpoints de `spotify/api.ts` qui l'acceptent (playlists, titres likés). **Corrigé** : `limit=20` pour `fetchArtistAlbums` ET `fetchAlbumTracks` (ce dernier n'a jamais été testé à 50 non plus — seul le défaut imposé par Spotify via `GET /v1/albums/{id}` a été vu à 50, pas un `?limit=50` explicite sur `/tracks`). Plafond réel au-delà de 20 non confirmé, valeur délibérément conservatrice.
  - Le garde-fou de forme d'id (ajouté pendant l'investigation, avant de connaître la vraie cause) reste utile indépendamment — auto-réparation d'un `spotify_artist_id` mal formé, quelle qu'en soit l'origine future.

- **27/07/2026 — `limit=20` (entrée précédente) était encore faux : le vrai plafond est 10, pas 20.** Le 400 persistait à l'identique sur `PERTURBATOR` avec `limit=20`. Bissection testée en pratique (`limit=1..50` un par un) **avec un token émis par le Client ID BYOC réel de l'app** (pas la console développeur officielle) : `limit=1` à `10` → `200 OK` ; `limit=11` à `50` → `400 "Invalid limit"` à chaque valeur, avec ou sans `include_groups`. Plafond confirmé exactement à **10**, pas approximatif. **Corrigé** : `fetchArtistAlbums` passe à `limit=10`.
  - **Leçon sur la règle §1bis elle-même** : le test manuel du 27/07/2026 "via la console officielle Spotify" (entrée plus haut) a donné un faux feu vert parce que la console utilise le **client OAuth de Spotify**, pas le Client ID BYOC de cette app — les deux n'ont pas le même quota/accès catalogue. Tester "avec un token valide" ne suffit pas ; il faut un token émis par CE Client ID précis. À appliquer à tout futur test §1bis sur un endpoint catalogue (déjà le cas pour `/v1/tracks?ids=`, cf. CLAUDE.md "Points bloquants").
  - `fetchAlbumTracks` (`/v1/albums/{id}/tracks`) testé dans la même passe à `limit=10/20/49/50` : tous `200 OK`, aucun plafond caché sur cet endpoint. Remonté à `limit=50` (moins de pages, aucune régression) — distinct du problème de `fetchArtistAlbums`, ne pas confondre les deux à l'avenir.

- **27/07/2026 — Deuxième test manuel en conditions réelles : `SpotifyRateLimitedError` (retry ~1381 min) sur `/v1/artists/{id}/albums` pour un artiste jamais visité (SPOON).** Le quota de cet endpoint pour ce Client ID BYOC en mode Development s'est révélé bien plus serré que documenté ou supposé — la bissection de l'entrée précédente (~25-30 appels en rafale) a suffi à l'épuiser pour ~23h. Un appel réseau déclenché à chaque première visite d'une page Artiste (comportement livré jusqu'ici) rend donc ce module fragile en usage réel : visiter quelques artistes jamais cachés d'affilée peut bloquer TOUTE la fonctionnalité "discographie" pour le reste de la journée, sans repli possible (pas de cache existant pour un artiste jamais vu).
  - **Corrigé** : `syncAllArtistDiscographies` (artistAlbum.ts), synchronisation groupée sur toute la bibliothèque en un seul passage — skip les artistes déjà en cache frais (< 7j), pause de 300ms entre deux appels, s'arrête proprement (sans épuiser le reste de la file) dès qu'un `SpotifyRateLimitedError` survient. Naturellement reprenable : un nouveau passage ne refait que le travail restant, même principe que `download_queue`. IPC `artist:syncAllDiscographies` (garde anti-double-lancement au niveau du handler, même convention que `download:start`/`isDownloading`), déclenché manuellement depuis Réglages (§03 "Compte & bibliothèque").
  - **Non fait délibérément** : les pages Artiste/Album individuelles gardent leur repli "appel réseau à la première visite si pas en cache" (inchangé) — la synchronisation groupée réduit le risque en pré-remplissant le cache, elle ne l'élimine pas pour un artiste ajouté après le dernier passage. Pas de bouton d'arrêt manuel pour la synchronisation groupée (bibliothèques visées : quelques centaines d'artistes au plus, un passage complet se termine en minutes hors rate-limit).
  - **Au passage** : `ArtistView.tsx`/`AlbumView.tsx` utilisent maintenant `formatIpcError` (déjà la convention partout ailleurs dans l'app, `src/lib/format.ts`) au lieu du message brut — l'enveloppe technique Electron ("Error invoking remote method '...': SpotifyRateLimitedError: ...") n'était affichée que sur ces deux pages, nulle part ailleurs.
  - **Pas re-vérifié par `npm test`** cette fois : le module natif `better-sqlite3-multiple-ciphers` est actuellement compilé pour l'ABI Electron (le process `npm run dev` de l'utilisateur tournait pendant la session, fichier verrouillé) — `node --test` (ABI Node système) échoue sur les deux fichiers qui ouvrent une vraie DB (`migrations.test.ts`, `backupFormat.test.ts`), sans lien avec ce diff (aucun fichier touché ici). `npm run typecheck` vert. À revérifier avec `npm test` une fois l'app fermée.

- **27/07/2026 — Amélioration future actée, PAS encore scopée ni codée : une solution hors connexion Spotify pour les utilisateurs qui ne pourront pas connecter de compte.** Tout le module 04 (discographie artiste, tracklist album, pochettes) dépend aujourd'hui entièrement de l'API Spotify (`spotify_artist_id`/`spotify_metadata_json`) — un profil sans compte Spotify connecté (import 100% local, module 03) n'a accès à aucune de ces pages. À rediscuter avant de coder : source de métadonnées alternative (ex. tags locaux déjà en base, MusicBrainz...), périmètre réduit possible (pages Artiste/Album basées uniquement sur ce qui est déjà en bibliothèque locale, sans discographie complète ni fantômes), et vérifier que ça ne contredit pas les exclusions déjà actées (`docs/00_PHASE2_INDEX.md §D`). Ne pas relitiger seul — décision à prendre avec l'utilisateur, cf. CLAUDE.md "Ordre d'autorité".
