# Module 16 — Bascule et audit (plan de migration + `audit.ps1` v3)

> **Statut : ⬜ Phase 3, documentation seule.** Aucun code écrit.
> **Principe directeur (rappelé) :** le noyau ne contient aucune référence à Spotify. Ce document
> est celui qui doit prouver, mécaniquement, que le principe tient — pas seulement l'affirmer.
> **Précondition non négociable : sauvegarde complète du profil actif via le module 06
> AVANT toute étape de cette bascule.** Le module 06 existe précisément pour ce genre de moment
> ("chaque module suivant enrichit cette DB et alourdit la perte potentielle" — sa propre
> justification, `06_MODULE_SAUVEGARDE.md §1`). Ne pas l'utiliser ici serait ignorer sa propre
> raison d'être.

---

## 1. Objectif & périmètre

**Dedans :** la table de bascule complète (table par table, colonne par colonne), l'ordre des
étapes, la question de la coexistence pendant la migration, et `audit.ps1` v3.

**Dehors :** l'implémentation de chaque module (`10`→`15`) — ce document orchestre, il ne détaille
pas le contenu de chacun.

## 2. Table de bascule — noyau vs plugin, table par table

| Table / colonne | Aujourd'hui | Devient | Doc concerné |
|---|---|---|---|
| `oauth_tokens` (table entière) | Refresh token Spotify | `plugin_spotify_oauth_tokens` | `11 §4` |
| `download_queue` (table entière) | File de téléchargement spotDL | `plugin_spotify_download_queue` | `11 §4` |
| `tracks.spotify_id` | Identifiant catalogue Spotify | Colonne déclarée par le plugin, migrée vers son espace | `11 §5` |
| `tracks.spotify_metadata_json` | Métadonnées brutes Spotify | Idem | `11 §5` |
| `tracks.removed_from_source` | Mode archive (module 02) | Idem — sémantique propre à la sync Spotify | `11 §5` |
| `artists.spotify_artist_id` | Désambiguïsation par catalogue Spotify | Idem — coexiste avec le nouveau `artists.mbid` (noyau) | `11 §5`, `12 §3` |
| `playlists.snapshot_id` | Fast-path de sync (module 02) | Idem | `11 §5` |
| `playlists.last_synced_at` | Idem | Idem | `11 §5` |
| `app_state` (clé `spotify_client_id`) | Client ID BYOC | Reste dans `app_state` (table noyau générique), mais n'est plus jamais lue par le noyau | `11 §5` |
| `api_cache` (table entière) | **Divergence signalée : mixte, pas purement Spotify** (sert aussi le cache de portraits d'artiste noyau-agnostiques depuis le 28/07/2026) | **Reste table noyau**, `cache_key` préfixé (`spotify:*` pour le plugin, `core:*` pour le noyau) | `11 §5` |
| `merged_spotify_ids` (module 01) | Tombstone anti-réapparition au ré-import | Reste noyau — vide et silencieuse si aucun plugin catalogué par id externe n'est actif | `11 §6` |
| `artists.mbid` **(nouvelle colonne)** | N'existe pas | Ajoutée par cette bascule — identité noyau, indépendante de tout plugin | `12 §3` |
| `plugin_schema_versions` **(nouvelle table)** | N'existe pas | Ajoutée par cette bascule — compteur de version par plugin, propriété du noyau | `10 §6` |
| `play_history` **(nouvelle table)** | N'existe pas | Ajoutée par cette bascule ou en suivi — noyau, FK `tracks.id` uniquement | `15 §2` |

**Ce qui ne bouge pas du tout, à noter pour éviter un réflexe de "tout redéplacer par précaution" :**
`artists`/`albums`/`tracks` (colonnes de base : nom, titre, chemin, durée), `playlists`/
`playlist_tracks`/`liked_tracks`, `sources`/`dedup_dismissals` (module 03/01), tout ce qui touche à
la sauvegarde (`06`), aux profils (`profileStore.ts`) et au chiffrement (`encryptionKey.ts`) reste
strictement noyau, inchangé par cette bascule — aucun de ces éléments ne contient de référence
Spotify aujourd'hui.

## 3. `backupFormat.ts::SCHEMA_VERSION` — la réconciliation proposée en `10 §6`, à exécuter ici

Retirer la constante `SCHEMA_VERSION = 1` de `electron/backup/backupFormat.ts`. Au moment de
l'export, lire `PRAGMA user_version` directement (le noyau en est l'unique propriétaire, cf. `10
§6`) pour le schéma noyau, et une entrée par plugin actif depuis `plugin_schema_versions` pour le
reste. Le format de backup (`despote-backup-v1.json`) gagne donc un champ `core_schema_version`
(remplace l'actuel `schema_version`) et un objet `plugin_schema_versions: { [pluginId]: number }`.
**Rétrocompatibilité :** un backup Phase 2 (`schema_version: 1` à plat) reste lisible — la
restauration traite l'absence de `core_schema_version` comme équivalente à l'ancien `schema_version`
(même logique de tolérance que `PRAGMA user_version` à 0 traité comme version 1, déjà en place dans
`migrations.ts` depuis le 21/07/2026).

## 4. Ordre des étapes

1. **Sauvegarde complète du profil actif** (module 06, "Sauvegarder maintenant") — non négociable,
   avant toute autre étape. Vérifier le fichier produit (`despote-backup-v1.json`) avant de
   continuer, pas seulement lancer la commande.
2. **Migration de schéma unique**, dans l'ordre du tableau §2 : création des tables/colonnes noyau
   nouvelles d'abord (`artists.mbid`, `plugin_schema_versions`, `play_history`), puis déplacement
   des tables/colonnes plugin (recréation `CREATE ... AS SELECT` → `DROP` → `RENAME`, même motif
   que la migration v5 du module 04 — y compris le même piège déjà rencontré et corrigé : `PRAGMA
   foreign_keys` doit basculer AUTOUR de la transaction, jamais dedans, cf. `10 §6` et le Journal de
   `04_MODULE_PAGES_ARTISTE_ALBUM.md` du 27/07/2026). Une seule migration transactionnelle par étape
   logique, pas une bascule "petit à petit" sur une base vivante — SQLite ne permet pas de faire
   coexister proprement un schéma à moitié migré.
3. **Extraction du code** (`11_PLUGIN_SPOTIFY.md`) vers `plugins/spotify/`, une fois le schéma
   stable.
4. **Relocalisation de la chaîne de métadonnées** (`12_METADONNEES_NOYAU.md`) déjà écrite le
   28/07/2026, scindée de `artistAlbum.ts`.
5. **`audit.ps1` v3** (§6 ci-dessous) — dernière étape, elle vérifie que tout ce qui précède a été
   fait correctement, pas une étape de construction elle-même.

**Coexistence temporaire — non recommandée, à éviter.** Une bascule "un peu à la fois" (garder
l'ancien schéma plat pendant que le nouveau code plugin existe déjà) créerait deux sources de vérité
pour les mêmes données pendant une durée indéterminée — exactement le genre de dérive documentaire
que `CLAUDE.md §0bis`/`DESPOTE_PHASE1.md §0bis` ont déjà servi de leçon. Préférer une bascule en une
seule session de code, précédée de la sauvegarde de l'étape 1 comme filet de sécurité en cas
d'échec — pas une coexistence prolongée comme stratégie délibérée.

## 5. Garantie : une bibliothèque Phase 2 existante survit à la bascule

Le test qui compte : après la migration, une bibliothèque construite entièrement en Phase 2 (import
Spotify, sync incrémentale, discographie, backups) doit rester **intégralement fonctionnelle** avec
le plugin Spotify réinstallé — la bascule ne doit rien perdre, seulement réorganiser où les données
vivent. C'est la convergence de schéma déjà pratiquée pour chaque migration depuis le module 02
(`migrations.test.ts` : comparer une base créée à neuf vs une base migrée) — étendue ici à comparer
une base Phase 2 réelle migrée vs le résultat attendu documenté en §2.

## 6. `audit.ps1` v3 — nouveaux checks

Étend les 10 vérifications existantes du module 07 (`07_OUTILLAGE_AUDIT.md §2`), même règle d'or
absolue : **une cible de grep introuvable dégrade en `[!]` "vérifier manuellement", jamais un faux
`[OK]`** — c'est le piège que le module 07 a déjà nommé explicitement ("la pourriture du grep") et
la raison pour laquelle ce script reste digne de confiance.

**11. Zéro référence Spotify hors plugin.** `findstr /s /i "spotify" electron\ src\` **en excluant
le dossier `plugins\`** → toute occurrence hors de ce dossier = `[FAIL]`. C'est le test décisif du
principe directeur (`00_PHASE3_INDEX.md §E`, condition 1), automatisé et posé en hook `pre-push`
(même mécanisme que les checks existants) pour qu'il reste vérifié en continu, pas seulement à la
livraison de cette phase.

**12. Zéro code de téléchargement/scraping hors plugin.** Grep des motifs déjà connus comme
propriété du plugin de téléchargement (invocation `spotdl`, tout ce qui touche `youtube`/`yt-dlp`)
hors de `plugins\` → `[FAIL]`. Même resserrement que le check #6/#7 existant (module 07, motif
trouvé dans une chaîne littérale, pas n'importe quelle occurrence du mot, pour éviter un faux
positif sur un commentaire qui *documente* l'invariant plutôt que de l'enfreindre.

**13. Zéro scraping de pages de paroles hors plugin.** Grep de `genius.com`/`musixmatch.com` (accès
HTML direct, pas une API officielle) n'importe où dans `electron\`/`src\` → `[FAIL]` inconditionnel,
même à l'intérieur de `plugins\` — cette pratique reste exclue partout dans le projet (`14
_MODULE_PAROLES_LRC.md §6`), pas seulement hors noyau.

**14. `plugins\` absent ou vide n'empêche pas `npm run build`.** Vérification d'intégration plutôt
qu'un grep — lance un build avec `plugins\` temporairement renommé, `[FAIL]` si le build échoue.
Coûteux en temps (contrairement aux greps quasi instantanés des autres checks) — à réserver à la
séquence de clôture de cette phase, pas au hook `pre-push` courant (même logique de coût/bénéfice
qui a mené le module 07 à choisir `pre-push` plutôt que `pre-commit`).

## 7. 🔐 Pourquoi c'est sûr

- Aucune de ces étapes n'introduit de nouveau secret ni de nouvelle surface réseau — c'est un
  réarrangement de schéma et de code, pas une nouvelle fonctionnalité.
- La sauvegarde préalable (§1, étape 1) est elle-même sans secret par construction
  (`06_MODULE_SAUVEGARDE.md §2` : export JSON sans `oauth_tokens`) — la bascule ne dépend donc pas
  d'un filet de sécurité qui contiendrait lui-même un risque.
- `PRAGMA foreign_keys` autour de la transaction, jamais dedans (§4, étape 2) : leçon déjà tirée et
  vérifiée empiriquement le 27/07/2026, réappliquée ici plutôt que redécouverte.

## 8. ⚠️ Pièges

- **Oublier une table qui référence une colonne plugin par clé étrangère.** Avant de déplacer
  `tracks.spotify_id`/`artists.spotify_artist_id`, vérifier qu'aucune contrainte `FOREIGN KEY`
  noyau ne pointe dessus — le principe directeur l'interdit par construction (le noyau ne doit
  jamais avoir de colonne dont le sens dépend d'un plugin précis, `10 §8`), mais à vérifier
  empiriquement sur le schéma réel avant de coder, pas supposé.
- **`api_cache` préfixée à moitié.** Si la migration des `cache_key` Spotify existants
  (`artist-albums:*`, `album-tracks:*` → `spotify:artist-albums:*` etc.) n'est pas faite en même
  temps que l'extraction du code qui les lit, le plugin cherchera des clés qui n'existent plus sous
  ce nom — resynchronisera tout inutilement au premier lancement post-bascule. Pas grave (pas de
  perte de données, juste des appels réseau superflus) mais à anticiper plutôt qu'à découvrir.
- **Lancer `audit.ps1` v3 avant que l'extraction ne soit terminée.** Le check #11 remontera des
  `[FAIL]` légitimes pendant toute la durée du chantier — ne pas le brancher en hook `pre-push`
  bloquant avant la fin de la bascule, sous peine de bloquer tout push pour une raison déjà connue
  et en cours de traitement (même anti-pattern que le `brace-expansion` du module 07, résolu par un
  mécanisme de "risque accepté" — mais ici la bonne réponse est d'attendre la fin du chantier, pas
  d'ajouter une exception).

## 9. 🧪 Tests manuels

| # | Test | Attendu |
|---|---|---|
| 1 | Sauvegarde (module 06) puis bascule complète sur une base Phase 2 réelle | Bibliothèque intacte après migration, comparaison de schéma conforme au tableau §2 |
| 2 | Restaurer le backup pris à l'étape 1 sur un profil neuf post-bascule | Fonctionne, `core_schema_version`/`plugin_schema_versions` correctement interprétés |
| 3 | `audit.ps1` v3 checks #11/#12/#13 sur le repo une fois la bascule terminée | Tout `[OK]`, zéro `[FAIL]` |
| 4 | Injecter volontairement le mot "spotify" hors de `plugins\` | Check #11 passe en `[FAIL]`, exit ≠ 0 |
| 5 | `npm run build` avec `plugins\` renommé temporairement | Build réussit (check #14) |
| 6 | Backup Phase 2 (ancien format `schema_version` à plat) restauré après la bascule | Lu correctement malgré l'absence de `core_schema_version`/`plugin_schema_versions` |

## 10. 🤖 Prompt Sonnet

```
Contexte : Déspote Hi-Fi, lis CLAUDE.md, DESPOTE_PHASE1.md et
16_BASCULE_ET_AUDIT.md (la table de bascule §2 et l'ordre des étapes §4
font autorité). PRÉALABLE ABSOLU : vérifie qu'une sauvegarde réelle via le
module 06 a été prise et son fichier inspecté AVANT de commencer quoi que
ce soit — refuse de continuer sinon.
Tâche : exécute la bascule noyau/plugin en une seule migration
transactionnelle par étape logique (PRAGMA foreign_keys autour de la
transaction, jamais dedans), dans l'ordre exact du tableau §2 : nouvelles
tables/colonnes noyau d'abord (artists.mbid, plugin_schema_versions,
play_history), puis déplacement des tables/colonnes plugin. Réconcilie
backupFormat.ts::SCHEMA_VERSION avec PRAGMA user_version (§3), avec
rétrocompatibilité sur un backup Phase 2 existant. Étend scripts/audit.ps1
avec les checks #11/#12/#13/#14 (§6), même règle que les checks existants :
cible de grep introuvable = [!], jamais [OK].
Code complet et exécutable, chemins exacts, aucun placeholder.
Termine par le rituel des 5 failles (§8 de DESPOTE_PHASE1.md), appliqué
spécifiquement à la migration elle-même : comment peut-elle perdre des
données, pas seulement comment le résultat final peut-il être imparfait ?
```

## Journal des écarts

*(vide — aucun code écrit pour cette phase)*
