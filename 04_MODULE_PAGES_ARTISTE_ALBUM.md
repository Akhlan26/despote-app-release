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

*(vide)*
