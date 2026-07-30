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
