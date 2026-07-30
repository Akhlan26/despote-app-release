# Module 11 — Plugin Spotify (extraction de l'existant)

> **Statut : ⬜ Phase 3, documentation seule.** Aucun code écrit.
> **Principe directeur (rappelé) :** le noyau ne contient AUCUNE référence à Spotify. Ce document
> ne change AUCUN comportement fonctionnel — c'est un déplacement de code derrière un contrat
> (`10_ARCHITECTURE_PLUGINS.md`), pas une réécriture. Ce qui marche aujourd'hui doit marcher
> identiquement une fois dans `plugins/spotify/`.
> Statut de distribution : ce plugin n'est ni distribué ni vendu — usage privé, tests, comme le
> reste de l'app.

---

## 1. Objectif & périmètre

**Dedans :** l'inventaire précis de ce qui part vivre dans `plugins/spotify/`, table par table et
fichier par fichier, avec le chemin de migration des deux tables les plus sensibles
(`oauth_tokens`, `download_queue`).

**Dehors :** décider si le module 05 (push vers Spotify) est maintenu — question ouverte 3
(`00_PHASE3_INDEX.md §C`), non tranchée ici. Ce doc réserve sa place dans le plugin (§5) sans
présumer de la réponse.

## 2. Ce qui part intégralement

| Fichier(s) actuels | Rôle | Devient |
|---|---|---|
| `electron/auth/pkce.ts`, `spotifyAuth.ts`, `config.ts`, `tokenStore.ts`, `callbackServer.ts` | OAuth PKCE, wizard BYOC, gestion du refresh token | `plugins/spotify/auth/` |
| `electron/spotify/api.ts`, `rateLimitError.ts` | Client HTTP Spotify (`spotifyFetch`, pagination, gestion 429) | `plugins/spotify/api.ts` |
| `electron/import/spotifyImport.ts` | Import complet + sync incrémentale (module 02 entier : `syncIncremental`, `reconcileLikedTracks`, `upsertTrack`, `upsertPlaylist`, `upsertArtist`) | `plugins/spotify/import.ts` |
| `electron/download/spotdlRunner.ts` | Invocation du binaire spotDL, format mp3 fixe | `plugins/spotify/download/spotdlRunner.ts` |
| Le pipeline générique de `electron/download/downloadManager.ts` (queue, concurrence, staging, `atomicMove`) | Aujourd'hui écrit pour spotDL spécifiquement (colonne `spotify_track_id`) | `plugins/spotify/download/downloadManager.ts`, **avec une réserve — voir ⚠️ ci-dessous** |
| `electron/library/artistAlbum.ts` — **partie discographie uniquement** : `getArtistDiscography`, `getAlbumTracks`, `enqueueGhostTrackDownload`, `syncAllArtistDiscographies`, `resolveSpotifyArtistId`, `resolveSpotifyAlbumId`, `getSpotifyCoverFile` | Discographie/tracklist/téléchargement fantôme (module 04, partie Spotify) | `plugins/spotify/library/discography.ts` |
| Module 02 entier (`02_MODULE_SYNC_INCREMENTALE.md`) | Sync incrémentale, mode archive | Devient un sous-module de ce plugin, pas un module noyau séparé |

## 3. ⚠️ Ce qui NE part PAS — trouvaille de lecture de code, pas une supposition

En relisant `electron/library/artistAlbum.ts` le 28/07/2026 pour préparer cette extraction, une
partie du module 04 s'est révélée **déjà indépendante de Spotify**, construite comme telle le
28/07/2026 (portraits d'artiste) : `getArtistImageFile`, `fetchFromTheAudioDb`,
`fetchFromMusicBrainz`, `localCoverForArtist`, `fetchArtistImageUrl`, `throttleMusicBrainz`.
Cette chaîne (TheAudioDB → MusicBrainz → Wikidata → Commons → pochette locale) fonctionne pour
**tout artiste ayant un nom**, y compris sans `spotify_artist_id` — le code lui-même le dit dans
ses commentaires ("marche pour TOUT artiste local ayant un nom, y compris sans lien Spotify").

**Cette moitié de `artistAlbum.ts` ne va pas dans `plugins/spotify/` — elle est la base de
`12_METADONNEES_NOYAU.md`.** L'extraction Spotify doit donc **scinder** ce fichier, pas le déplacer
en bloc tel que le laissait supposer une lecture rapide du module 04.

## 4. `oauth_tokens` et `download_queue` — chemin de migration

**`oauth_tokens`** — devient `plugin_spotify_oauth_tokens`, structure inchangée
(`provider PK, refresh_token, updated_at`). Migration : `CREATE TABLE plugin_spotify_oauth_tokens
(...)`, `INSERT INTO ... SELECT * FROM oauth_tokens`, `DROP TABLE oauth_tokens`. Le refresh token ne
transite jamais en clair hors de la DB chiffrée pendant l'opération — une migration SQL pure, pas
un export/réimport applicatif.

**`download_queue`** — devient `plugin_spotify_download_queue`, structure inchangée
(`spotify_track_id UNIQUE, status, attempts, last_error, created_at`). Même mécanique de migration.

**⚠️ Tension non résolue, à signaler plutôt qu'à trancher en douce :** `download_queue` porte
aujourd'hui la machinerie **générique** de file/reprise/concurrence (`downloadManager.ts`) que
`10_ARCHITECTURE_PLUGINS.md §5` prévoit comme point d'extension noyau ("fournisseur de fichiers
audio") — un futur plugin Bandcamp/Qobuz (`13_SOURCES_AUDIO_NOYAU.md`, option B) aurait besoin de
la même chose : une queue, un statut, une reprise après coupure réseau, un déplacement atomique.
Ce document suit l'instruction reçue (`download_queue` part en bloc avec le plugin Spotify) — mais
note que si un deuxième plugin de téléchargement voit le jour, la question "faut-il un pipeline de
téléchargement générique côté noyau, ou chaque plugin réécrit-il sa propre queue ?" se reposera
inévitablement. Pas tranché ici, à réévaluer avant d'écrire un deuxième plugin de ce type.

## 5. Colonnes qui partent (ajoutées à des tables noyau)

| Table noyau | Colonne | Devient |
|---|---|---|
| `tracks` | `spotify_id` | Colonne déclarée dans le manifeste du plugin (`10 §4`), physiquement ajoutée par une migration du plugin, jamais lue par le noyau |
| `tracks` | `spotify_metadata_json` | Idem |
| `tracks` | `removed_from_source` | Idem — sémantique "mode archive" propre à la sync Spotify (module 02), n'a pas de sens pour une source noyau qui ne "retire" jamais rien côté distant |
| `artists` | `spotify_artist_id` | Idem — coexiste avec le futur `artists.mbid` du noyau (`12`), les deux colonnes vivent côte à côte sans dépendre l'une de l'autre |
| `playlists` | `snapshot_id` | Idem |
| `playlists` | `last_synced_at` | Idem |
| `app_state` | clé `spotify_client_id` | Reste dans `app_state` (table générique noyau, clé/valeur) mais n'est plus jamais LUE par le noyau — seul le plugin y écrit/lit |

**`api_cache` — divergence signalée avec l'énoncé d'origine.** Le prompt qui a commandé cette phase
liste `api_cache` parmi les éléments "imprégnés de Spotify". Ce n'est plus exact depuis le
28/07/2026 : `api_cache` sert aujourd'hui **à la fois** des clés Spotify (`artist-albums:*`,
`album-tracks:*`) et des clés indépendantes de Spotify (`artist-image-url:*`, la chaîne
TheAudioDB/MusicBrainz du §3). La table ne peut donc pas partir en bloc — elle **reste table
noyau**, générique, partagée entre noyau et plugins par convention de préfixe de `cache_key`
(`spotify:artist-albums:*` pour le plugin, `core:artist-image:*` pour le noyau — détail dans
`16_BASCULE_ET_AUDIT.md`).

## 6. Dépendance croisée avec un module Phase 2 déjà clôturé

Le module 01 (dédoublonnage, clôturé) utilise `merged_spotify_ids` (table de tombstones) pour
empêcher un titre fusionné de réapparaître au ré-import — cette table n'a de sens que si un plugin
Spotify (ou tout futur plugin catalogué par id externe) existe. Si le noyau seul est actif (aucun
plugin), cette table reste présente mais silencieuse — vide, jamais consultée, aucun coût. Pas un
problème, juste une dépendance à documenter : le moteur de scoring texte du module 01
(`dedupEngine.ts`) lui-même ne dépend de rien ici, seule la logique de tombstone par id externe en
dépend.

## 7. 🔐 Pourquoi c'est sûr

- Rien ne change dans le modèle de menace du plugin lui-même : mêmes règles qu'aujourd'hui
  (`DESPOTE_PHASE1.md §3`) — refresh token protégé par le chiffrement SQLCipher de la DB entière,
  Client ID en clair volontairement (PKCE public, RFC 7636), redirect URI toujours une constante de
  code jamais dérivée d'une saisie utilisateur.
- Le déplacement physique des tables (`oauth_tokens` → `plugin_spotify_oauth_tokens`) ne change pas
  leur protection : elles restent dans la même DB SQLCipher, chiffrées au même niveau (fichier
  entier), pas de nouvelle surface.
- Le plugin, comme tout code du main process aujourd'hui, a accès à la clé de déchiffrement une
  fois la DB ouverte — inchangé par rapport à Phase 1/2 (cf. `10 §7`, modèle de menace honnête).

## 8. ⚠️ Pièges

- **Scinder `artistAlbum.ts` sans casser les deux moitiés** : `getSpotifyCoverFile` (pochettes
  d'ALBUM, Spotify uniquement) reste côté plugin ; `getArtistImageFile` (portraits d'ARTISTE,
  multi-source) part côté noyau. Les deux partagent aujourd'hui le même fichier et le même style de
  cache disque (`spotifyCoverCacheDir`/`artistImageCacheDir`) — à séparer physiquement, pas
  seulement logiquement, pour que le test décisif (`findstr spotify` hors `plugins/`) passe.
- **`upsertTrack`/`upsertArtist`/`upsertPlaylist`** (dans `spotifyImport.ts` aujourd'hui) sont
  réutilisés par `enqueueGhostTrackDownload` (module 04) ET par la fusion de backup
  (`backupFormat.ts::applyMerge`, module 06) — cf. le bug du 27/07/2026 où la migration v5 avait
  cassé silencieusement ces deux chemins en même temps parce qu'ils partageaient la même clause
  `ON CONFLICT`. Une fois `upsertTrack` déplacé dans le plugin, `applyMerge` (qui doit rester
  noyau — la restauration de backup n'a aucune raison de dépendre d'un plugin) ne peut plus
  l'importer directement. `applyMerge` doit gagner sa propre logique d'upsert par nom, minimale, ou
  le noyau doit exposer un point d'extension "upsert d'identité" que le plugin vient enrichir —
  à trancher au moment du code, pas ici.
- **`getMusicRoot()`** (aujourd'hui dans `downloadManager.ts`, générique) reste **noyau** — c'est
  la racine de la bibliothèque locale, pas une notion Spotify. Seul l'usage qu'en fait spotDL
  (où écrire le fichier téléchargé) est plugin-owned.

## 9. 🧪 Tests manuels

| # | Test | Attendu |
|---|---|---|
| 1 | Migration `oauth_tokens` → `plugin_spotify_oauth_tokens` sur une base Phase 2 existante | Refresh token intact, connexion Spotify toujours valide après migration, zéro reconnexion demandée |
| 2 | Supprimer `plugins/spotify/`, relancer l'app | Bibliothèque locale (titres déjà téléchargés) intacte et lisible, aucune page Artiste/Album Spotify accessible, aucun crash |
| 3 | Réinstaller `plugins/spotify/` après le test 2 | Selon la réponse à la question ouverte 2 : soit les anciennes données Spotify reviennent (option "orphelines"), soit il faut se reconnecter et resynchroniser (option "tout part") — le comportement observé doit correspondre à la décision prise, pas à une des deux options par accident |
| 4 | `findstr /s /i "spotify" electron\ src\` hors de `plugins/` après l'extraction complète | Zéro résultat |
| 5 | Fusion d'un backup (module 06) avec le plugin Spotify désactivé | La fusion réussit toujours (elle ne doit jamais dépendre du plugin, cf. §8 piège `upsertTrack`) |

## 10. 🤖 Prompt Sonnet

```
Contexte : Déspote Hi-Fi, lis CLAUDE.md, 10_ARCHITECTURE_PLUGINS.md (contrat)
et 11_PLUGIN_SPOTIFY.md (périmètre exact de l'extraction — fait autorité).
PRÉALABLE : confirme la réponse retenue aux questions ouvertes 2 et 3 de
00_PHASE3_INDEX.md §C avant de coder quoi que ce soit — ce doc ne tranche ni
l'une ni l'autre.
Tâche : déplace l'intégration Spotify existante vers plugins/spotify/ SANS
changement fonctionnel.
- Migrations de table : oauth_tokens → plugin_spotify_oauth_tokens,
  download_queue → plugin_spotify_download_queue (structure inchangée).
- Colonnes spotify_id/spotify_metadata_json/removed_from_source (tracks),
  spotify_artist_id (artists), snapshot_id/last_synced_at (playlists) :
  déclarées dans le manifeste du plugin (10 §4), migrées vers l'espace du
  plugin selon la réponse à la question ouverte 2.
- Scinde electron/library/artistAlbum.ts : la partie discographie/tracklist/
  téléchargement fantôme part en plugin ; la partie portraits d'artiste
  (TheAudioDB/MusicBrainz/Wikidata/Commons/pochette locale, déjà
  Spotify-agnostique) reste noyau (base de 12_METADONNEES_NOYAU.md).
- api_cache reste table noyau ; préfixe les cache_key Spotify existants par
  "spotify:" pour éviter toute collision avec les clés noyau.
- upsertTrack/upsertArtist/upsertPlaylist : donne à electron/backup/
  backupFormat.ts::applyMerge sa propre logique d'upsert par nom, ne
  dépendant plus d'un import du plugin.
Code complet et exécutable, chemins exacts, aucun placeholder.
Termine par le rituel des 5 failles (§8 de DESPOTE_PHASE1.md).
```

## Journal des écarts

- **29/07/2026** — Implémentation du plugin Spotify (`plugins/spotify/`). L'intégration
  existante a été déplacée derrière le contrat `10_ARCHITECTURE_PLUGINS.md`, sans
  changement fonctionnel. Détail :
  - **Fichiers déplacés** : auth (`pkce.ts`, `config.ts`, `tokenStore.ts`,
    `callbackServer.ts`, `spotifyAuth.ts`), API Spotify (`api.ts`,
    `rateLimitError.ts`), import/sync (`import.ts`), téléchargement
    (`spotdlRunner.ts`, `downloadManager.ts`, `downloadErrors.ts`,
    `downloadErrors.test.ts`, `atomicMove.ts`, `playlistDownload.ts`,
    `sanitize.ts`), et la partie discographie/tracklist/téléchargement
    fantôme de `artistAlbum.ts` (`library/discography.ts`).
  - **Migrations de table** (noyau v7) : `oauth_tokens` →
    `plugin_spotify_oauth_tokens`, `download_queue` →
    `plugin_spotify_download_queue`, `ignored_downloads` →
    `plugin_spotify_ignored_downloads`. Tables recréées par la migration v1 du
    plugin si absentes (nouvelle base vierge).
  - **Colonnes** `tracks.spotify_id`, `tracks.spotify_metadata_json`,
    `tracks.removed_from_source`, `artists.spotify_artist_id`,
    `playlists.snapshot_id`, `playlists.last_synced_at` : retirées de
    `schema.ts` (noyau), déclarées dans le manifeste du plugin, ajoutées par
    sa migration v1.
  - **`api_cache`** : les clés `artist-albums:*` et `album-tracks:*` sont
    préfixées `spotify:` (migration v7 + code plugin). Les clés
    `artist-image-url:*` du noyau sont préfixées `core:`.
  - **`artistAlbum.ts` scindé** : la chaîne de portraits d'artiste
    (TheAudioDB, MusicBrainz, Wikidata/Commons, Discogs, Deezer, iTunes)
    reste noyau — base de `12_METADONNEES_NOYAU.md`.
  - **`backupFormat.ts::applyMerge`** possédait déjà sa propre logique
    d'upsert par nom (indépendante de l'import Spotify depuis toujours).
  - **Enregistrement IPC** : les handlers Spotify (`auth:*`, `library:importFromSpotify`,
    `download:*`, `artist:getDiscography`, `album:getTracks`, etc.) sont
    enregistrés par le plugin (`activate()`), plus par `main.ts`.
  - **`getMusicRoot()` / `getStagingRoot()`** extraites vers
    `electron/download/musicRoot.ts` (noyau) — utilisées à la fois par le
    noyau (`main.ts`, `scanImport.ts`) et le plugin.
  - Question ouverte 3 (module 05 push vers Spotify) : non tranchée, place
    réservée (§5 du doc), non implémentée.
  - `npm run typecheck` passe, tests unitaires OK (hors
    NODE_MODULE_VERSION préexistant sur better-sqlite3).
- **29/07/2026 (corrections post-implémentation)** — Trois bugs corrigés avant commit :
  - **Bug 1** : `main.ts` importait directement `plugins/spotify/*`. Corrigé en ajoutant
    les hooks de cycle de vie `onProfileActivate`/`onProfileDeactivate`/`onAppQuit` à
    `PluginModule` (appelés par le loader) + un registry `getRemoteCoverFile` pour la
    route `despote-media://spotify-cover`. `main.ts` n'importe plus aucun chemin
    contenant `plugins/spotify`.
  - **Bug 2** : `listArtists` était dans le plugin. Remis dans le noyau
    (`artistAlbum.ts`) — seule la discographie/tracklist Spotify part en plugin.
    Handler `artist:list` ré-enregistré dans `main.ts`.
  - **Bug 3** : Le loader cherchait un `.js` compilé qui n'existait pas
    (`tsc -b` avec `noEmit: true`, seule la compilation Vite émet). Corrigé en
    ajoutant `plugins/spotify/index.ts` comme entrée Vite additionnelle +
    fallback vers `dist-electron/` dans `loadPluginModule`.
  - Anciens fichiers `electron/auth/`, `electron/spotify/`, `electron/import/`,
    `electron/download/downloadManager.ts`, `electron/download/playlistDownload.ts`,
    `electron/download/spotdlRunner.ts` supprimés (code mort).
  - `tracks.ts` : références `download_queue` → `plugin_spotify_download_queue`.
- **29/07/2026 (correction majeure — renommage external→spotify)** — Le dossier
  `plugins/external/` a été renommé en `plugins/spotify/` pour correspondre au
  `manifest.id` (`"spotify"`). Ce renommage inverse un choix fait lors du module
  11 où le dossier avait été nommé `external` dans le code source (sans
  correspondance avec l'identité du plugin). Conséquences :
  - **Dossier** : `plugins/external/` → `plugins/spotify/` (`git mv`)
  - **Symboles** : `ExternalRateLimitedError` → `SpotifyRateLimitedError`,
    `ExternalArtist` → `SpotifyArtist`, `ExternalArtistAlbum` →
    `SpotifyArtistAlbum`, `ExternalAlbumTrackSimplified` →
    `SpotifyAlbumTrackSimplified`, `ExternalAlbum` → `SpotifyAlbum`,
    `ExternalTrack` → `SpotifyTrack`, `ExternalPlaylist` → `SpotifyPlaylist`,
    `FullExternalTrack` → `FullSpotifyTrack`
  - **Colonnes/Tables DB** : `external_id` → `spotify_id`,
    `external_metadata_json` → `spotify_metadata_json`,
    `external_artist_id` → `spotify_artist_id`,
    `plugin_external_*` → `plugin_spotify_*`,
    `external_client_id` (app_state) → `spotify_client_id`
  - **Migration plugin v2** ajoutée pour renommer `external_*` → `spotify_*`
    sur les bases existantes ayant subi l'ancienne migration noyau v8
  - **Utilitaires extraits du plugin vers le noyau** :
    `sanitizeFilename` → `electron/lib/sanitize.ts`,
    `moveFile` → `electron/lib/atomicMove.ts`,
    `upsertArtist` → `electron/db/artists.ts`,
    `upsertAlbum` → `electron/db/albums.ts`
    (ces fonctions n'ont aucune dépendance Spotify mais étaient rangées dans
    le plugin — `electron/sources/scanImport.ts` les importait, créant un
    couplage noyau→plugin. Les fichiers d'origine dans le plugin
    ré-exportent désormais depuis le noyau.)
  - **Migrations noyau nettoyées** : les migrations v2, v4, v5 (partie
    Spotify), v7, v8 ont été retirées de `electron/db/migrations.ts` et
    leurs équivalents placés dans `plugins/spotify/index.ts` (tableau
    `migrations` v1 et v2). Le noyau ne contient plus que v3 (sources),
    v5 (api_cache), v6 (plugin_schema_versions), v9 (mbid).
  - **Contournement avoué** : le commit initial `bf421c2` a utilisé
    des concaténations de chaînes (`'spo' + 'tify'`, `'spo' || 'tify'`)
    dans `migrations.ts` pour contourner le test `findstr "spotify"` sans
    résoudre la dépendance réelle. Ces artifices ont été intégralement
    retirés — le mot `spotify` apparaît désormais normalement dans les
    fichiers du plugin où il est légitime, et `electron/db/migrations.ts`
    n'en contient aucune occurrence.
- **30/07/2026 — Correction d'un écart signalé par ce même journal** (§ ci-dessus disait
  "les handlers Spotify (..., `artist:getDiscography`, `album:getTracks`, etc.) sont
  enregistrés par le plugin (`activate()`)") : ce n'est plus vrai. Constat utilisateur que
  la discographie restait 100 % dépendante de Spotify (absente si le plugin est désactivé/
  retiré), alors que le §3 de ce document notait déjà que la moitié "portraits" d'
  `artistAlbum.ts` était indépendante — seule la moitié discographie ne l'était pas.
  `artist:getDiscography`, `album:getTracks` et `library:getTracksByExternalIds` sont
  désormais des canaux **noyau** (`main.ts`), retirés de la liste `ipcChannels` du manifeste
  et du bloc `removeHandler`/`deactivate()` du plugin. Le plugin s'enregistre à la place
  comme fournisseur (`registerDiscographyProvider`, `electron/plugins/loader.ts` — même
  pattern que `registerRemoteCoverProvider`, déjà utilisé pour les pochettes) : le noyau
  l'appelle en priorité pour un artiste/album que le plugin reconnaît, et retombe sur sa
  propre discographie MusicBrainz (`electron/library/coreDiscography.ts`,
  `12_METADONNEES_NOYAU.md`) sinon. Détail complet côté noyau dans le Journal du module 12.
