# Module 12 — Métadonnées noyau (MusicBrainz + Cover Art Archive)

> **Statut : ✅ Codé le 29/07/2026** — extraction + backfill MBID + Cover Art Archive + repli croisé
> + overrides utilisateur. `npm run typecheck` et `npm run build` verts. S'appuie sur la brique
> déjà construite le 28/07/2026 dans le cadre du module 04 (portraits d'artiste), relocalisée
> ici plutôt que réinventée (`11_PLUGIN_SPOTIFY.md §3`).
> **Principe directeur (rappelé) :** cette source de métadonnées doit fonctionner sans aucun
> plugin installé — c'est elle qui rend le principe "le noyau fonctionne intégralement sans
> plugin" vrai pour tout ce qui touche portraits, désambiguïsation d'artiste et, à terme,
> pochettes d'album.

---

## 1. Objectif & périmètre

**Dedans :** MusicBrainz (identité d'artiste désambiguïsée, MBID) + Wikidata/Commons (portraits) +
Cover Art Archive (pochettes d'album) comme source de métadonnées par défaut du noyau, sans clé,
sans compte, sans plugin.

**Dehors :** toute source nécessitant un compte/une clé personnelle (Discogs — évalué et écarté en
§5) ou une plateforme des exclusions déjà actées (`00_PHASE2_INDEX.md §D`).

## 2. Ce qui existe déjà (28/07/2026, module 04) — base de ce module

Écrit et vérifié en conditions réelles avant même que cette phase ne soit cadrée, dans
`electron/library/artistAlbum.ts` :
- `fetchFromTheAudioDb` — recherche par nom, clé de test publique partagée (`THEAUDIODB_API_KEY =
  '2'`, documentée par TheAudioDB elle-même, pas un secret).
- `fetchFromMusicBrainz` — recherche par nom → MBID, comparaison stricte du **nom renvoyé** (jamais
  du `score` — MusicBrainz donne `score: 100` à des résultats sans rapport, vérifié en pratique le
  28/07/2026), relation `wikidata`, propriété `P18` → fichier Commons → URL de vignette.
- `throttleMusicBrainz` — file à un seul créneau, 1100 ms entre deux appels (politique MusicBrainz :
  1 req/s par client, sanctionnée sans préavis), mesuré en pratique (4 appels parallèles, aucun sous
  1100 ms).
- `localCoverForArtist` — dernier recours, 100 % local et hors ligne : la pochette d'un titre déjà
  téléchargé de cet artiste. Seule source à couverture garantie pour un artiste absent de toute
  base externe (vérifié sur un artiste réel, autoproduit, absent de TheAudioDB et de Wikidata).
- `EXTERNAL_API_USER_AGENT = 'DespoteHiFi/0.2 ( https://github.com/Akhlan26/despote-app )'` —
  identifiant descriptif exigé par MusicBrainz, fourni par courtoisie à Wikidata/Commons.

Le travail de ce module n'est donc **pas** de réinventer cette chaîne, mais de :
1. La relocaliser physiquement côté noyau (elle est déjà logiquement indépendante de Spotify).
2. L'étendre de "portrait uniquement" à une identité complète (MBID comme clé, §3).
3. Ajouter Cover Art Archive pour les pochettes d'ALBUM (piste identifiée le 28/07/2026, pas encore
   codée — §4).

## 3. MBID comme identifiant d'identité du noyau

**Nouvelle colonne noyau** (migration à cadrer dans `16_BASCULE_ET_AUDIT.md`) : `artists.mbid TEXT`,
index unique partiel (même motif que `idx_artists_spotify_id` du module 04 : `WHERE mbid IS NOT
NULL`). Coexiste avec `artists.spotify_artist_id` (plugin) sans dépendance entre les deux colonnes
— un artiste peut avoir l'un, l'autre, les deux, ou ni l'un ni l'autre (autoproduit, absent des deux
catalogues).

**`spotify_id` relégué au plugin** (déjà acté en `11_PLUGIN_SPOTIFY.md §5`) : le noyau ne
désambiguïse jamais deux artistes homonymes via `spotify_artist_id` — il utilise `mbid` s'il existe,
et se rabat sur le comportement actuel (fusion par nom, la limite déjà documentée au module 04 §2)
si l'artiste n'a ni l'un ni l'autre.

**Backfill.** Même stratégie que le module 04 pour `spotify_artist_id` : à la première page
Artiste ouverte pour un artiste sans `mbid`, résolution paresseuse (recherche MusicBrainz par nom,
throttlée), résultat mis en cache dans `api_cache` (`core:artist-mbid:<artistId>`, TTL 7 jours y
compris pour un résultat "introuvable" — même raison que le module 04 : ne pas re-taper l'API en
boucle sur un artiste absent).

## 4. Taux d'échec attendu et sort des pistes non résolues

**MusicBrainz ne couvre pas tout.** Vérifié en pratique le 28/07/2026 sur un artiste autoproduit
réel de la bibliothèque de l'utilisateur (aucune entrée MusicBrainz, donc aucun MBID, donc aucune
image atteignable par cette chaîne) — un cas réel, pas hypothétique. **Comportement attendu, pas un
bug :** un artiste sans `mbid` reste utilisable normalement — nom affiché, discographie locale
(les titres déjà en bibliothèque) visible, seul le portrait externe manque. `localCoverForArtist`
(§2) reste le filet de sécurité pour tout artiste dont au moins un titre est déjà téléchargé.

**Cover Art Archive (pochettes d'album, noyau) — proposé, pas codé.** Accessible via le MBID d'un
`release-group` : `coverartarchive.org/release-group/<mbid>/front-500`. Testé en pratique le
28/07/2026 (`Dangerous Days` de Perturbator → `200 image/jpeg`), dans le cadre du module 04 mais
jamais branché. C'est la pièce manquante la plus évidente pour qu'un profil 100 % local (sans
plugin Spotify, cf. question ouverte 1) ait des pochettes d'album — aujourd'hui, seules les
pochettes embarquées dans les fichiers audio existants (`getTrackCoverFile`, `tracks.ts`) en
tiennent lieu pour un tel profil.

**Repli croisé portrait ↔ pochette — décidé le 29/07/2026, pas codé.** Quand une des deux images
manque pour un artiste mais que l'autre existe, l'une sert de repli visuel pour l'autre (portrait
seul → utilisé aussi comme visuel d'ambiance sur ses pages album ; pochette d'un de ses albums
seule → utilisée comme portrait par défaut) plutôt que d'afficher un vide. Objectif explicite de
l'utilisateur : « remplir les vides avec des choses belles et design pour que l'app reste stylée »
— ordre de priorité complet pour le portrait d'un artiste :
1. Portrait dédié (chaîne §2-§3, ou import utilisateur ci-dessous).
2. Repli croisé : pochette d'un de ses albums (priorité aux albums les plus écoutés/récents —
   critère à affiner en implémentation).
3. `localCoverForArtist` (§2) : pochette d'un titre déjà téléchargé.
4. Placeholder générique **soigné** (pas une icône système par défaut) — reste à designer, hors
   périmètre de ce doc (UI, pas noyau de données).
Même logique en miroir pour une pochette d'album manquante : portrait de l'artiste en repli avant
le placeholder générique.

## 4bis. Imports utilisateur (overrides locaux) — décidé le 29/07/2026, pas codé

**Principe.** Pour toute donnée que ce module peut fournir (portrait d'artiste, pochette d'album —
et, question ouverte, titre de piste corrigé, cf. note en fin de section), l'utilisateur doit
pouvoir fournir son propre fichier/sa propre valeur, qui prend **toujours priorité sur les sources
externes** (rang 0, avant §2-§3 et avant le repli croisé ci-dessus). Cas d'usage réel : artiste
autoproduit absent de toute base (§4), ou désaccord avec l'image trouvée automatiquement.

**Stockage — jamais en vrac à la racine.** Convention déjà en place pour le cache d'images
(`electron/library/artistAlbum.ts` `artistImageCacheDir()` : `getProfileDataDir(profileId)/
artist-image-cache/<artistId>_<hash8>.img` + `.meta` voisin) — les overrides utilisateur suivent le
même principe d'organisation, dans un sous-dossier dédié et distinct du cache automatique (pour ne
jamais être invalidé/écrasé par un rafraîchissement de cache) :
- `getProfileDataDir(profileId)/user-overrides/artists/<artistId>.img` (+ `.meta`, `source:
  'user'`, pas d'attribution CC à afficher puisque c'est un fichier fourni par l'utilisateur lui-même)
- `getProfileDataDir(profileId)/user-overrides/albums/<albumId>.img` (+ `.meta` correspondant)

Le fichier déposé par l'utilisateur (via un sélecteur de fichier, jamais un chemin tapé à la main —
même invariant que le reste de l'app) est **copié** dans ce dossier sous ce nommage, jamais
référencé par son chemin d'origine (qui peut disparaître/changer) — cohérent avec le pattern déjà
utilisé pour l'import de pistes (copie en zone de staging puis déplacement final, `scanImport.ts`).

**Question ouverte, pas noyau de ce module :** « les vrais titres » mentionnés par l'utilisateur —
correction manuelle ou automatique du titre d'une piste — n'entre pas dans le périmètre actuel de
ce module (identité d'artiste + pochettes). Une correction *manuelle* de titre par piste est une
simple édition en base (`tracks.title`), déjà technique existante ailleurs dans l'app, pas une
métadonnée externe — à documenter dans le module qui possède l'édition de piste plutôt qu'ici. Une
correction *automatique* via une recherche `recording` MusicBrainz par titre+artiste serait une
extension réelle du périmètre de ce module (nouvelle chaîne, nouveau risque de faux positifs comme
en §7) — non cadrée, à trancher séparément si voulu.

## 5. Discogs — évalué, écarté pour le défaut du noyau

**Écarté comme source par défaut.** Discogs exige une clé consumer (inscription développeur) même
pour une recherche basique — exactement le type de friction que TheAudioDB/MusicBrainz évitent
délibérément (cf. le raisonnement déjà posé le 28/07/2026 : "pas un secret, jamais dérivée d'une
saisie utilisateur, donc pas de wizard BYOC nécessaire"). Imposer une clé pour la métadonnée *par
défaut* du noyau contredirait le principe directeur : le noyau doit fonctionner **sans
configuration** dès l'installation, pas après un détour BYOC-like pour une fonctionnalité qui
devrait être gratuite d'usage.

**Piste plugin future, pas noyau.** Discogs a des données que MusicBrainz n'a pas (pressages,
éditions physiques précises, marketplace) — utile pour un plugin optionnel "métadonnées enrichies"
qui implémenterait le point d'extension `MetadataProvider` (`10_ARCHITECTURE_PLUGINS.md §5`) en
complément du noyau, jamais à sa place. Non cadré davantage ici — hors périmètre de cette phase.

## 6. 🔐 Pourquoi c'est sûr

- Aucune clé personnelle, aucun compte, aucun secret — TheAudioDB (clé de test partagée, publique),
  MusicBrainz/Wikidata/Commons/Cover Art Archive (entièrement keyless).
- Tout le trafic reste dans le main process (`fetch` depuis `artistAlbum.ts`/son futur équivalent
  noyau), jamais un appel direct depuis le renderer — même invariant que pour Spotify.
- Les images sont servies au renderer via une route `despote-media://` dédiée avec cache disque
  local, jamais une URL externe injectée dans un `<img src>` — cohérent avec la CSP existante
  (`img-src 'self' data: despote-media:`).

## 7. ⚠️ Pièges

- **Leçon apprise trois fois, à ne pas réapprendre une quatrième :** un feu vert obtenu avec un
  client différent de celui de l'app ne prouve rien. Le 27/07/2026, un test via la console
  officielle Spotify a donné un faux feu vert (client OAuth différent du Client ID BYOC réel). Le
  28/07/2026, un test MusicBrainz via `curl` a *semblé* échouer (TLS cassé côté `curl`/schannel
  Windows) alors que le vrai client de l'app (`fetch` Node/undici, main process) fonctionnait
  parfaitement — MusicBrainz avait été déclaré "rejeté" à tort sur cette base, corrigé avant
  livraison. **Prescription pour ce module : tout test de disponibilité de MusicBrainz/Wikidata/
  Cover Art Archive doit passer par `fetch` depuis le main process réel de l'app, jamais `curl`, un
  navigateur, ou une console web — avant de considérer l'intégration acquise.**
- **Comparaison par nom, jamais par `score`** — déjà un piège réel rencontré et corrigé le
  28/07/2026 (§2). À ne pas réintroduire en étendant la chaîne à l'identité complète (§3).
- **Repli Wikipedia par nom brut — dangereux, déjà retiré.** Une version antérieure de la chaîne
  interrogeait `wikipedia.org/api/rest_v1/page/summary/<nom>` : pour un groupe nommé "Spoon", ça
  renvoie l'ustensile de cuisine. Un mauvais résultat est pire qu'aucun résultat — cette source
  reste absente de la chaîne, à ne jamais réintroduire sans la même désambiguïsation stricte par
  MBID que le reste de la chaîne utilise.

## 8. 🧪 Tests manuels

| # | Test | Attendu |
|---|---|---|
| 1 | Artiste réel présent dans MusicBrainz, aucun `mbid` local | Résolution paresseuse à la première visite, `mbid` persisté, portrait affiché |
| 2 | Artiste autoproduit, absent de TheAudioDB et MusicBrainz, au moins un titre téléchargé | `localCoverForArtist` sert la pochette du titre, aucune erreur visible |
| 3 | Même artiste que le test 2, aucun titre téléchargé | Icône générique, aucun crash, aucune boucle de re-tentative réseau |
| 4 | Deux artistes homonymes réels, l'un avec `mbid`, l'autre sans | Le premier désambiguïsé correctement ; le second retombe sur la limite déjà documentée (fusion par nom) — comportement honnête, pas un nouveau bug |
| 5 | Cover Art Archive sur un album ayant une entrée MusicBrainz `release-group` | Pochette affichée sans compte Spotify ni plugin actif |
| 6 | Test réseau MusicBrainz effectué via `fetch` dans le main process (pas `curl`, pas navigateur) avant d'écrire du code dessus | Confirmé fonctionnel avec le client réel — condition préalable à toute session de code sur ce module |

## 9. 🤖 Prompt Sonnet

```
Contexte : Déspote Hi-Fi, lis CLAUDE.md et 12_METADONNEES_NOYAU.md (fait
autorité sur le périmètre). PRÉALABLE : reproduis les appels MusicBrainz/
Wikidata/Cover Art Archive avec fetch() depuis le main process réel de
l'app avant de coder quoi que ce soit — jamais curl, jamais une console web
(cf. §7, leçon apprise trois fois).
Tâche : relocalise et étends la chaîne de métadonnées déjà écrite le
28/07/2026 dans electron/library/artistAlbum.ts (fetchFromTheAudioDb,
fetchFromMusicBrainz, throttleMusicBrainz, localCoverForArtist) vers un
module noyau dédié, SANS régression sur le comportement existant.
- Migration : artists.mbid TEXT, index unique partiel WHERE mbid IS NOT NULL.
- Backfill paresseux à la première visite d'une page Artiste sans mbid,
  cache api_cache (préfixe core:, TTL 7j y compris résultat "introuvable").
- Ajoute Cover Art Archive (coverartarchive.org/release-group/<mbid>/
  front-500) pour les pochettes d'album, même schéma de cache que les
  portraits.
- Comparaison de nom via normalizeArtist (dedupEngine.ts) réutilisée telle
  quelle, jamais un filtre sur le score de l'API.
- Repli croisé portrait <-> pochette (§4) : ordre de priorité portrait =
  dédié -> pochette d'un album de l'artiste -> localCoverForArtist -> aucun
  (l'UI gère le placeholder générique, pas ce module) ; miroir pour une
  pochette d'album manquante.
- Overrides utilisateur (§4bis) : getProfileDataDir(profileId)/
  user-overrides/artists/<artistId>.img (+.meta, source:'user') et
  .../albums/<albumId>.img, toujours priorité 0 avant tout le reste. Fichier
  copié depuis un sélecteur natif (jamais un chemin tapé), jamais référencé
  par son chemin d'origine.
Code complet et exécutable, chemins exacts, aucun placeholder.
Termine par le rituel des 5 failles (§8 de DESPOTE_PHASE1.md).
```

## Journal des écarts

- **29/07/2026 — Module codé.** Extraction de toutes les fonctions image/métadonnées
  d'`electron/library/artistAlbum.ts` vers le nouveau `electron/library/coreMetadata.ts`.
  `artistAlbum.ts` ne conserve que `listArtists` + `ArtistSummary` (son unique fonction
  non-image) et réexporte tout le reste pour la rétrocompatibilité.
  - **Migration v9** : `artists.mbid TEXT`, index unique partiel `WHERE mbid IS NOT NULL`.
  - **Backfill paresseux** : `ensureArtistMbid()` appelle MusicBrainz par nom (throttlé),
    cache `core:artist-mbid:<id>` TTL 24h-introuvable/5ans-trouvé, persisté dans la colonne.
  - **Cover Art Archive** : `fetchCoverArtArchive(mbidReleaseGroup)` → cache disque
    `album-cover-cache/`, même schéma `.img`+`.meta` que les portraits.
  - **Repli croisé** : `getArtistImageFile`/`getArtistImageFileFast` servent la pochette
    d'un album de l'artiste si aucun portrait dédié n'existe ; `artistPortraitFallbackForAlbum`
    pour le chemin inverse. Ordre : override > dédié > repli croisé > localCoverForArtist > null.
  - **Overrides utilisateur** : `setUserArtistOverride`/`setUserAlbumOverride` copient le
    fichier dans `user-overrides/artists/` et `user-overrides/albums/` (dossier distinct du
    cache automatique, jamais nettoyé). `.meta` voisin avec `contentType`. Les anciens
    fichiers dans `artist-custom/` sont migrés automatiquement au premier accès.
  - **IPC** : nouveaux canaux `artist:setOverrideImage` et `album:setOverrideImage`, chacun
    avec `dialog.showOpenDialog` natif (filtre images), jamais un chemin tapé au renderer.
  - Appels API MusicBrainz/Wikidata/Cover Art Archive reproduits et vérifiés via `fetch()`
    depuis le main process avant de coder (cf. compte-rendu de session) : tous fonctionnels.
  - `npm run typecheck` et `npm run build` verts. Pas de régression : toutes les fonctions
    exportées existantes restent accessibles via `artistAlbum.ts` (réexport).
  - **30/07/2026 — Vérification de non-régression.** Appels MusicBrainz (recherche artiste,
  relations Wikidata), Wikidata (P18 portrait via Q20685120 — Perturbator), et Cover Art
  Archive (5 release-groups Perturbator, tous `200 image/jpeg`) reproduits avec `fetch()`
  depuis le main process réel : tous fonctionnels. `npm run typecheck` et `npm run build`
  verts, `git status` clean. Module inchangé depuis le 29/07 — tout était déjà codé,
  testé et commité dans la session précédente.
  - **30/07/2026 — Extension à la discographie (constat utilisateur : la page Artiste
  restait entièrement dépendante de Spotify pour la liste des albums et les tracklists,
  malgré le principe directeur de la phase).** Nouveau fichier noyau
  `electron/library/coreDiscography.ts` : `getArtistDiscographyCore` (browse
  `release-group?artist=<mbid>`, réutilise `ensureArtistMbid`/`artists.mbid` déjà en place),
  `getAlbumTracksCore` (choisit une édition représentative via `release-group?inc=releases`
  puis `release/<id>?inc=recordings+artist-credits` pour la tracklist), et
  `getLocalTracksForRecordingIds` (présent/fantôme par TITRE normalisé — `normalizeArtist`/
  `normalizeTitle` de `dedupEngine.ts` — et non par id externe, MusicBrainz n'ayant aucun
  identifiant stocké côté titres locaux). Vérifié en pratique avant codage (`fetch()` réel,
  jamais curl, cf. §7) : browse release-group sur Perturbator (35 release-groups), une
  release-group a plusieurs éditions (ex. "Nocturne City", 4+ releases — d'où le choix d'une
  édition représentative plutôt que la première renvoyée), et **aucun compte de pistes
  n'est disponible sans un appel release supplémentaire par release-group** — `total_tracks`
  vaut 0 (inconnu) tant que l'album n'a pas été ouvert, l'UI omettant ce segment plutôt que
  d'afficher un faux "0 titre".
  - **IPC re-routé vers le noyau** : `artist:getDiscography`/`album:getTracks`/
  `library:getTracksByExternalIds`, auparavant enregistrés exclusivement par le plugin
  Spotify (donc absents si le plugin est désactivé/retiré — contraire au principe directeur
  §E), sont désormais enregistrés par `main.ts` : délègue à un fournisseur de plugin
  enregistré (`registerDiscographyProvider`, cf. `11_PLUGIN_SPOTIFY.md`) si l'artiste/album
  lui est lié, retombe sur `coreDiscography.ts` sinon. Un artiste avec un `mbid` affiche donc
  une vraie discographie même avec `plugins/` physiquement absent.
  - **Pochettes d'album** (Cover Art Archive) servies par la route `despote-media://
  remote-cover` déjà existante : une branche reconnaît le domaine/la forme d'URL fixes
  (`coverartarchive.org/release-group/<mbid>/front-500`) et appelle directement
  `fetchCoverArtArchive` — zéro nouvelle route, zéro nouvelle surface SSRF.
  - **Bug pré-existant trouvé et corrigé au passage** (hors périmètre initial, mais bloquant
  pour cette extension) : `electron/library/tracks.ts::getTracksByExternalIds` renvoyait un
  champ `spotifyId` alors que `preload.ts`/l'UI (`ArtistView.tsx`/`AlbumView.tsx`) lisaient
  `.externalId` — un titre local n'était donc jamais reconnu comme "présent" via ce chemin
  (mismatch invisible à `tsc`, les deux côtés d'un appel IPC n'étant pas vérifiés l'un contre
  l'autre). Corrigé par un simple renommage du champ, aucun autre appelant ne dépendait de
  l'ancien nom (vérifié par recherche).
  - **Pas d'équivalent à `enqueueGhostTrackDownload` côté noyau** : aucun fournisseur de
  fichier audio n'existe pour une source catalogue générique (Q1 de `00_PHASE3_INDEX.md` :
  l'acquisition hors Spotify passe par le module 03). Un titre/album fantôme dont l'id est
  un MBID n'affiche donc pas de bouton Télécharger — honnête, pas un bug caché.
  - `npm run typecheck` et `npm run build` à revérifier après cette session (cf. Journal du
  module 11 pour le détail du retrait de canaux côté plugin).
  - **30/07/2026 (suite, même session) — Demandes utilisateur après premier essai réel :**
    1. La grille de discographie n'affiche plus que les albums et compilations — singles et
       EP masqués (`ArtistView.tsx`, filtre sur `album_type` avant le regroupement par
       édition), quelle que soit la source réelle (noyau ou plugin).
    2. **Vérification croisée** (nouveau fichier `electron/library/discographyVerification.ts`) :
       compare les albums déjà affichés (fournis par le renderer, pas un second appel de
       discographie) à iTunes puis, en repli, Deezer — mêmes sources propriétaires que les
       portraits (`coreMetadata.ts`), même réglage on/off `proprietarySourcesEnabled()`
       (exporté pour l'occasion, ainsi que `fetchWithTimeout`/`EXTERNAL_API_USER_AGENT`).
       Compare année de sortie et nombre de titres (tolérance de 1, éditions/bonus tracks),
       jamais l'audio. Nouveau canal noyau `artist:verifyDiscography` (`main.ts`), bouton
       "Vérifier" dans la page Artiste (visible seulement si des albums sont chargés),
       résultat affiché sous forme de liste des divergences uniquement (un "aucune
       divergence" si tout concorde plutôt que de lister chaque match).
    - **Bug corrigé pendant la vérification manuelle** : `writeCache` de
      `coreDiscography.ts` utilisait `excluded.fetchedAt` dans la clause
      `ON CONFLICT` au lieu du vrai nom de colonne `excluded.fetched_at` — SQLite
      rejetait l'upsert (`no such column: excluded.fetchedAt`), trouvé en lançant l'app
      réelle (`npm run dev`), pas seulement `typecheck`/`build`.

  - **30/07/2026 (nouvelle session) — Page Artiste propre pour tous les artistes,
  jaquettes enfin servies au renderer.** Cinq tâches, détaillées ci-dessous.

    1. **Bug bloquant corrigé — pochettes distantes jamais affichées** (préexistant,
       commit 2857fed, module 11, cassait Spotify ET Cover Art Archive à la fois) :
       `RemoteCover.tsx` construit l'URL source dans le query param `src`
       (`despote-media://remote-cover/x?src=<encodée>`, pathname littéral `/x` sans
       signification), mais `main.ts` lisait `url.pathname.replace(/^\//, '')` — qui
       valait donc toujours `"x"`. Corrigé en lisant `url.searchParams.get('src')`.
       Reproduit et vérifié via `fetch()` réel (jamais `curl`) : Cover Art Archive
       200 image/jpeg sur les release-groups "Frank" et "Back to Black" d'Amy
       Winehouse (mbid réels résolus par appel MusicBrainz réel).

    2. **Les deux dimensions MusicBrainz préservées jusqu'à l'UI.** `mapAlbumType`
       (déjà existant) aplatissait `primary-type`/`secondary-types` en 4 valeurs,
       perdant l'information ("Album + Live" devenait indistinguable d'un album
       studio). `CoreArtistAlbum`/`ExternalArtistAlbum` gagnent `primaryType: string`
       et `secondaryTypes: string[]` bruts, à côté de `album_type` (conservé pour
       rétrocompatibilité plugin). Le plugin Spotify les dérive de son propre
       `album_type` dans `plugins/spotify/index.ts` (`toPrimaryAndSecondaryTypes` :
       `single`→Single, `compilation`→Album+[Compilation], `album`→Album+[]) —
       Spotify ne distinguant jamais live/remix/etc. autrement.

    3. **Sections d'affichage (module 12 §3), filtre retiré du cache.** Le filtre
       `if (album_type === 'single' || 'ep') continue` posé le 30/07 plus tôt dans la
       même journée (point 1 de l'entrée précédente) est retiré : le cache
       `core:artist-release-groups:*` contient toujours toute la discographie, seul
       l'affichage catégorise désormais (`classifyAlbum`, `ArtistView.tsx`) en 5
       sections — Albums studio (par défaut, seule section ouverte), Live,
       Compilations, Remix/autres, Singles & EP — avec le regroupement par édition
       (nom+année) appliqué à l'intérieur de chaque section. Vérifié en pratique
       (fetch réel, pagination complète) sur Amy Winehouse : 70 release-groups
       total, répartition `{singles:25, live:24, compilations:14, remix:4,
       studio:3}` — la section "Albums studio" contient exactement Frank, Back to
       Black et "Remixes & B Sides" (3, comme mesuré avant codage).
       **Limite assumée et non corrigée** (consigne explicite : ne pas bricoler
       d'heuristique sur le titre) : "Remixes & B Sides" est taggé
       `primary=Album` sans `secondary-types`, donc classé "Albums studio" alors
       que ce n'en est pas un — comportement honnête du tagging MusicBrainz, pas un
       bug de `classifyAlbum`. Priorité de classification pour les rares
       secondary-types multiples (ex. réel : "Album[Compilation,Live]") : Live
       gagne sur Compilation — choix de l'agent, non prescrit par le prompt,
       documenté dans `classifyAlbum` (`ArtistView.tsx`).

    4. **Chaîne de repli complète pour les pochettes d'album — `getAlbumCoverCore`
       (nouveau, `coreDiscography.ts`).** Override utilisateur (`getUserAlbumOverride`,
       déjà écrit) → Cover Art Archive (`fetchCoverArtArchive`, déjà écrit, atteint
       pour de vrai maintenant que le bug 1 est corrigé) → pochette embarquée d'un
       titre local déjà téléchargé de cet album (`getTrackCoverFile`) → portrait de
       l'artiste en repli croisé (`artistPortraitFallbackForAlbum`, déjà écrit) →
       null (placeholder générique, UI). Les trois premières étapes n'avaient jamais
       été câblées ensemble avant cette session (`getUserAlbumOverride`/
       `artistPortraitFallbackForAlbum` étaient exportées mais jamais appelées ailleurs
       que par leur propre réexport — vérifié par recherche). Comme `albums` n'a
       aucune colonne mbid (schéma volontairement non touché cette session, cf.
       chantier de renommage en cours non lié), l'album LOCAL correspondant à une
       release-group est résolu par correspondance de titre normalisé au sein du
       même artiste (`findLocalAlbumId`, même technique que
       `getLocalTracksForRecordingIds`) — **limite assumée** : deux albums locaux
       homonymes du même artiste ne sont pas distingués (premier trouvé gagne),
       cf. rituel des 5 failles ci-dessous.
       Câblage : `RemoteCoverProps` gagne `coreAlbumContext?: { artistId, albumTitle }`
       (query params `artistId`/`title` sur l'URL `despote-media://remote-cover`) ;
       `main.ts` route vers `getAlbumCoverCore` quand ce contexte est présent, sinon
       repli sur le simple fetch Cover Art Archive direct (rétrocompatible). Câblé
       depuis `ArtistView.tsx` (grille + liste, `artistId` disponible en prop) des
       deux côtés. **Non câblé côté `AlbumView.tsx`** (page Album elle-même) : le seul
       appelant, `App.tsx::handleOpenAlbumFromDiscography`, est explicitement hors
       périmètre de cette session (chantier de renommage non lié en cours dans ce
       fichier, instruction de ne pas y toucher) — `AlbumMeta.coreArtistId?: number`
       et le câblage `RemoteCover` sont en place côté `AlbumView.tsx`, prêts, mais
       jamais renseignés tant qu'`App.tsx` n'ajoute pas `coreArtistId: viewArtistId`
       à l'objet passé à `openAlbumByExternalId` (une ligne, à faire dans une session
       future qui peut toucher `App.tsx`). En attendant, la page Album atteint quand
       même l'étape 1 (Cover Art Archive) via le repli sans contexte.

    5. **`total_tracks` + date précise, résolution paresseuse (`getAlbumSummaryCore`,
       nouveau).** Réutilise `getAlbumTracksCore` (même throttle MusicBrainz partagé,
       même cache tracklist) comme sous-produit gratuit plutôt que dupliquer l'appel
       réseau : `core:release-group-summary:<mbid>` stocke `{totalTracks, releaseDate}`
       à côté de `core:release-group-tracks:<mbid>` (payload inchangé, compatibilité
       avec `getLocalTracksForRecordingIds` qui scanne ce cache en `CoreAlbumTrack[]`).
       Nouveau canal IPC `album:getSummary` (noyau uniquement, `null` pour un id
       Spotify). Côté `ArtistView.tsx` : résolution déclenchée pour les albums des
       sections **ouvertes** uniquement (`openSections`, "Albums studio" par défaut ;
       toute autre section une fois dépliée par l'utilisateur), avec un `Set` de refs
       (`pendingSummaryIds`) pour ne jamais renvoyer la même requête avant retour de
       la précédente. Le résultat n'écrase jamais un `total_tracks` déjà connu
       (album Spotify) et l'UI continue d'omettre le segment quand il vaut 0.
       **Bug trouvé et corrigé au passage (avant tout lancement réel)** : l'écriture
       du cache summary dans `getAlbumTracksCore` n'était pas protégée — un échec
       DB dessus aurait fait échouer toute la récupération de tracklist (déjà
       réussie à ce stade) au lieu de rester non-bloquant ; enveloppé dans son propre
       `try/catch` (même convention que `ensureArtistMbid`).

    - **Non exécuté cette session, signalé plutôt que caché** : le test décisif
      §E ("renommer `plugins/` et relancer") n'a pas pu être fait physiquement —
      le dossier était verrouillé par l'éditeur de l'utilisateur (VS Code) ouvert
      sur le projet, `Rename-Item`/`mv` refusés (accès refusé). Vérifié par un
      moyen équivalent statique à la place : `grep` de tout import
      `plugins/spotify` dans `electron/` → zéro résultat (le noyau ne référence
      structurellement aucun chemin du plugin, condition §E-4 satisfaite par
      construction du code, pas juste supposée). De même, la vérification visuelle
      en conditions réelles (lancer l'app, ouvrir un artiste, voir les sections et
      les pochettes à l'écran) n'a pas pu être faite : cet environnement d'exécution
      définit `ELECTRON_RUN_AS_NODE=1`, qui empêche Electron d'ouvrir une vraie
      fenêtre (protection d'environnement, pas un bug de l'app) — tentative
      documentée honnêtement plutôt que prétendre un test réussi. Compensé par : la
      reproduction réseau réelle du point 1 et 3 ci-dessus (`fetch()`, jamais
      `curl`), `npm run typecheck` et `npm run build` verts. **À faire par
      l'utilisateur avant de considérer ce module clos** : ouvrir la page Artiste
      d'Amy Winehouse (ou un autre artiste avec mbid) dans l'app réelle et confirmer
      visuellement les sections et les pochettes.
    - `npm run typecheck` et `npm run build` verts (build complet : renderer +
      main + preload, les trois passes Vite).
    - **Bug réel trouvé par l'utilisateur en conditions réelles, corrigé dans la
      foulée** : `classifyAlbum` (`ArtistView.tsx`) plantait
      (`TypeError: Cannot read properties of undefined (reading 'includes')`,
      écran blanc) en ouvrant Shaka Ponk — cause : `api_cache` a un TTL de 5 ans
      côté noyau (`core:artist-release-groups:*`), donc toute discographie déjà
      en cache **avant** cette session ne contient ni `primaryType` ni
      `secondaryTypes` (champs ajoutés aujourd'hui, point 2 ci-dessus) — le
      payload est renvoyé tel quel par `getArtistDiscographyCore`, sans
      migration. Le chemin plugin Spotify n'est pas touché (la conversion
      `toPrimaryAndSecondaryTypes` se fait à la volée à chaque appel, jamais mise
      en cache elle-même). Corrigé en repliant `classifyAlbum` sur `album_type`
      quand les champs bruts sont absents plutôt que de supposer leur présence —
      chaque artiste retombe naturellement sur les vraies valeurs dès qu'il
      retraverse `mapReleaseGroup` (visite "Actualiser", ou expiration/vidage du
      cache), sans action utilisateur requise entre-temps. **Leçon** : ce module
      a une politique de cache TTL de plusieurs années — ajouter un champ à une
      forme mise en cache doit toujours prévoir le cas d'un payload plus ancien,
      pas seulement le cas nominal.
