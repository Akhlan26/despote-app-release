# Module 02 — Sync incrémentale (`snapshot_id`) + infra de migrations

> **Statut : ⬜ à faire — troisième dans l'ordre d'exécution** (le module 06, sauvegarde, s'intercale avant — décision du 18/07/2026, cf. index §C).
> Ce module embarque un prérequis structurel : **la première migration de schéma du projet**. À traiter proprement ici, tous les modules suivants (03, 04, 05) en dépendent.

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

*(vide)*
