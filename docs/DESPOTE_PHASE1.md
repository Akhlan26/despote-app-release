# 🎧 PROJET DÉSPOTE HI-FI — Bible de la Phase 1 (MVP)

> **Document maître.** À importer dans les *Connaissances* du projet Claude, ET à garder dans le repo (`/DESPOTE_PHASE1.md`, à côté de `CLAUDE.md`).
> Ton prof : moi. Ton exécutant : Sonnet / Claude Code. Ton boulot : comprendre, vérifier, casser.
> Version 2.2 — succède à `BOOMBOX_PHASE1.md` (archivé, obsolète — voir §0bis). App Windows desktop de bibliothèque musicale personnelle et cercle proche. Usage strictement privé, zéro fonctionnalité de partage/seed/upload entre bibliothèques — et ça reste comme ça.

---

## §0 — Mode d'emploi (lis ça ou souffre)

**Le workflow :**
1. Une étape = une conversation avec Sonnet (ou presque). Chaque étape se termine par un bloc `🤖 Prompt Sonnet` prêt à coller.
2. Sonnet code, **toi tu exécutes les tests** du bloc `🧪`. À la main. Sans lire le code si tu ne veux pas — mais les tests, eux, sont non négociables.
3. Chaque étape se conclut par le **rituel des 5 failles** (§8). Si Sonnet répond « tout est sécurisé 😊 » sans en trouver, méfie-toi doublement.
4. **Règle d'or : on ne passe PAS à l'étape N+1 tant que les tests de N ne passent pas.**

**Instructions projet suggérées** (à coller dans les paramètres du projet Claude) :

```
Tu es le binôme dev du projet Déspote Hi-Fi. Réfère-toi à DESPOTE_PHASE1.md dans
les connaissances : il fait autorité sur l'architecture et la sécurité, en
cohérence avec CLAUDE.md du repo qui documente l'état de code réel. Si les deux
divergent, CLAUDE.md gagne pour l'état du code, DESPOTE_PHASE1.md gagne pour la
méthode (tests, rituel des 5 failles, séquencement). Signale toute divergence
constatée au lieu de trancher silencieusement. Code complet et exécutable,
chemins de fichiers exacts, aucun placeholder "à compléter". Termine CHAQUE
étape par le rituel des 5 failles (§8).
```

**Conventions du doc :** `🔐 Pourquoi c'est sûr` · `⚠️ Pièges` · `🧪 Tests` · `🤖 Prompt Sonnet`.

---

## §0bis — Ce qui a changé depuis BOOMBOX_PHASE1.md (v1.0)

Le projet a divergé du document original en cours de route. Voici les écarts confirmés, pour que tu saches pourquoi ce doc ne dit plus la même chose que le v1.0 archivé :

| Sujet | v1.0 (BOOMBOX) | v2.0 (ce doc) | Statut |
|---|---|---|---|
| Nom | BOOMBOX | Déspote Hi-Fi | Cosmétique |
| Stockage du refresh token | `safeStorage` (DPAPI, blob en table `secrets` SQLite) | `oauth_tokens.refresh_token` en clair dans la table, mais la **DB entière** est chiffrée via SQLCipher (`better-sqlite3-multiple-ciphers`) ; la clé de chiffrement de la DB vit dans `@napi-rs/keyring` (Credential Manager Windows) | **✅ Confirmé codé et audité** (17/07/2026, Claude Code) — architecture différente des deux hypothèses précédentes : ni blob applicatif ni secret nu, chiffrement fichier entier |
| Client ID | Codé en dur, `TON_CLIENT_ID` | Stocké en clair dans `app_state` (pas un secret — PKCE public), avec wizard BYOC si absent | **✅ Confirmé codé** |
| Portée | Toi seul | Toi + cercle proche, chacun avec son propre Client ID Spotify | **✅ Confirmé codé** — wizard BYOC 5 écrans, `src/components/OnboardingWizard.tsx` |
| Format audio | m4a / mp3 320k (FLAC = placebo, argumenté §1.3 du v1.0) | **mp3 fixe, codé en dur** (`AUDIO_FORMAT = 'mp3'`, `electron/download/spotdlRunner.ts:80`), justifié en commentaire (source YouTube déjà avec pertes) | **✅ Confirmé codé.** CLAUDE.md mentionne encore `.flac` en Stack — résidu de rédaction à corriger dans CLAUDE.md, pas un vrai comportement |
| Table `secrets` (schéma §4 v1.0) | Utilisée pour le refresh token chiffré | **N'a jamais existé dans ce schéma.** Le v1.0 et la v2.0 initiale spéculaient tous les deux à tort sur cette table | **✅ Tranché — absent, confirmé par recherche exhaustive `secrets` dans `electron/` et `src/`, 0 résultat** |
| Lecteur audio | Howler.js ou HTML5 natif (choix ouvert) | HTML5 `<audio>` natif uniquement, `src/hooks/usePlayback.ts` | **✅ Confirmé codé.** CLAUDE.md laisse le choix ouvert — résidu, Howler jamais installé (absent de `package.json`) |
| Virtualisation liste bibliothèque | Non spécifié dans CLAUDE.md ; BOOMBOX v1.0 prévoyait react-window | `@tanstack/react-virtual`, `src/components/TrackTable.tsx` | **✅ Confirmé codé** — lib différente de celle prévue au v1.0, sans impact fonctionnel |

**Pourquoi ça compte :** un doc de référence qui décrit une architecture de sécurité différente de celle réellement codée n'est pas juste imprécis, il est dangereux — il va faire écrire à Sonnet du code qui contredit ce qui existe déjà, ou faire exécuter des tests (`DB Browser → table secrets`) qui ne vérifient plus rien. C'est exactement ce qui est arrivé à BOOMBOX_PHASE1.md. Ce doc-ci essaie de coller à la réalité du code au moment de sa rédaction (juillet 2026) — mais il **se périmera aussi** si tu ne le mets pas à jour à chaque écart constaté. Traite §0bis comme un journal vivant, pas une note historique une fois pour toutes.

**Statut de fraîcheur :** le tableau ci-dessus a été audité contre le code réel par Claude Code le 17/07/2026 (lecture directe de `electron/db/schema.ts`, `electron/download/spotdlRunner.ts`, `electron/profiles/profileStore.ts`, `electron/db/encryptionKey.ts`, `package.json`, recherche exhaustive de motifs). Ce n'est plus une reconstruction depuis CLAUDE.md seul — c'est vérifié. Si tu relis cette section dans plusieurs semaines et que du code a bougé depuis, refais un audit plutôt que de faire confiance à ce tableau par défaut.

---

## §1 — Décisions tranchées

**1. Electron + React.** spotDL est en Python → sidecar Python de toute façon, l'argument "binaire léger" de Tauri perd son intérêt principal. Toujours valable.

**2. `@napi-rs/keyring` + SQLCipher, pas `safeStorage`.**
`keytar` est mort depuis 2022, sans binaire précompilé pour les Electron récents. L'architecture réelle (confirmée §2/§4) : la base SQLite entière est chiffrée via `better-sqlite3-multiple-ciphers` (SQLCipher) ; `@napi-rs/keyring` (Credential Manager Windows) stocke la clé de déchiffrement de ce fichier, pas le refresh token directement. Le refresh token est donc en clair *dans la table* `oauth_tokens`, mais illisible sans la clé — protection au niveau fichier, pas au niveau colonne. C'est plus fort que l'hypothèse du v1.0 (un seul secret chiffré) : ici, toute la DB (playlists, historique, tokens) est protégée, pas juste le token.

**1.3bis. FLAC — confirmé retranché.** L'argument du v1.0 tient et a été appliqué : `AUDIO_FORMAT = 'mp3'` est codé en dur dans `electron/download/spotdlRunner.ts:80`, justifié en commentaire (source YouTube déjà avec pertes, FLAC = gain nul pour un espace disque bien plus important). Aucun réglage utilisateur pour changer ce format. La mention `.flac` encore présente dans le "Stack" de CLAUDE.md est un résidu de rédaction — CLAUDE.md à corriger, pas le code.

**4. Howler.js : toujours inutile.** `<audio>` HTML5 natif suffit pour un flux stéréo unique.

**5. Pas de chiffrement full-DB.** Seul le refresh token est sensible ; il ne transite même plus par SQLite (voir décision 2). Le Client ID, lui, est en clair dans `app_state` — volontairement, ce n'est pas un secret (voir §1.6).

**6. Zéro clé API secrète, confirmé et étendu.**
- Spotify en OAuth PKCE = pas de `client_secret`.
- Le **Client ID** n'est pas un secret non plus — RFC 7636 : un client PKCE public ne peut garder aucun secret confidentiel, Spotify part de ce principe. Ce qui protège le flow : le `code_verifier` généré à chaque connexion, le serveur de callback qui n'écoute que sur `127.0.0.1`, le contrôle du `state` anti-CSRF. Voir §5.3bis pour le détail du wizard BYOC qui découle de ce raisonnement.
- Les paroles (Musixmatch/Genius) : aucune clé fournie par toi, spotDL gère sa propre mécanique.
- L'unique bijou de famille : **le refresh token**, désormais dans le Credential Manager Windows.

**7. Redirect URI :** `http://127.0.0.1:42813/callback` (port confirmé dans CLAUDE.md — différent du `8888` du v1.0, vérifie que c'est bien le port réellement utilisé et pas un résidu de rédaction).

---

## §1bis — Points bloquants confirmés en conditions réelles (pas des bugs à corriger)

Ces deux points viennent de CLAUDE.md et sont **vérifiés en usage réel**, pas des suppositions — je les remonte ici pour qu'ils restent visibles dans le doc de référence et ne se reperdent pas dans un fichier que seul Claude Code lit :

1. **Playlists suivies mais non possédées = non importables.** Depuis le changement d'API Spotify de février 2026, `/v1/playlists/{id}/items` renvoie 403 pour toute playlist dont l'utilisateur n'est ni propriétaire ni collaborateur — même si elle apparaît dans `/me/playlists`. Confirmé : sur 32 playlists, 10 possédées importées, 22 suivies bloquées. Comportement de l'app : listées comme "ignorées", import continue pour le reste. Aucun contournement via l'API publique.

2. **`GET /v1/tracks?ids=...` (batch) mort.** Renvoie 403, endpoint marqué "Deprecated" par Spotify. L'endpoint unitaire `GET /v1/tracks/{id}` fonctionne toujours. `fetchTracksBatch` a été retiré de `spotify/api.ts`. Le rattrapage de métadonnées se fait via `upsertTrack` en relançant l'import normal — gratuit en appels réseau.

**Règle dérivée :** avant de rouvrir l'un de ces deux sujets dans une session future, vérifier qu'un changement d'API Spotify a été *annoncé*, pas juste supposé.

---

## §2 — Architecture générale (état cible)

```
┌─────────────────────────────── ELECTRON ─────────────────────────────────┐
│                                                                          │
│  RENDERER (React — sandboxé, zéro Node, zéro secret, aveugle et content) │
│  ┌───────────┬───────────────────┬──────────────┬─────────────────────┐  │
│  │  Sidebar  │  TrackTable       │ QueuePanel   │ OnboardingWizard    │  │
│  │           │  (@tanstack/      │              │ (BYOC, 5 écrans)    │  │
│  │           │   react-virtual)  │              │                     │  │
│  ├───────────┴───────────────────┴──────────────┴─────────────────────┤  │
│  │  PlayerBar (<audio> natif, usePlayback.ts) + Paroles (.lrc)        │  │
│  └───────────────────────────▲────────────────────────────────────────┘  │
│                   contextBridge → window.api.* (liste blanche)           │
│  ═══════════════════ IPC (canaux allowlistés) ═══════════════════════    │
│                              ▼                                           │
│  MAIN (Node — le coffre-fort, seul à toucher réseau/disque/secrets)      │
│  ┌────────────┐ ┌──────────────────┐ ┌────────────────┐ ┌─────────────┐  │
│  │ auth/      │ │ db/               │ │ download/      │ │ despote-    │  │
│  │ pkce.ts    │ │ schema.ts (9      │ │ downloadManager│ │ media://    │  │
│  │ spotifyAuth│ │ tables, SQLCipher)│ │ spotdlRunner   │ │ protocol    │  │
│  │ .ts (PKCE) │ │ connection.ts     │ │ atomicMove.ts  │ │ (anti-      │  │
│  └─────┬──────┘ │ encryptionKey.ts  │ └──────┬─────────┘ │ traversal)  │  │
│        │        └────────┬──────────┘        │           └─────────────┘  │
│  ┌─────▼────────────────────▼─┐        ┌──────▼──────────┐               │
│  │ profiles/profileStore.ts   │        │ spotdl (Python) │──► YouTube    │
│  │ @napi-rs/keyring           │        │ + ffmpeg        │──► Paroles    │
│  │ (Credential Manager)       │        │ format: mp3 fixe│    → .lrc     │
│  │ → clé de chiffrement DB    │        └─────────────────┘               │
│  └─────────────────────────────┘                                        │
│  library/tracks.ts, playlists.ts, import/spotifyImport.ts               │
└──────────────────────────────────────────────────────────────────────────┘
          │                                    │
   API Spotify (HTTPS)          %MUSIC%\Despote\Artiste\Album\Titre.mp3
                                             + Titre.lrc
```

**Architecture réelle du chiffrement, confirmée (différente des deux hypothèses précédentes du doc) :** ce n'est ni "refresh token chiffré en blob SQLite" (v1.0) ni "refresh token dans keyring, DB en clair" (hypothèse v2.0 initiale). En réalité : la base SQLite **entière** est chiffrée via SQLCipher (`better-sqlite3-multiple-ciphers`) ; `oauth_tokens.refresh_token` est donc en clair *dans la table*, mais illisible sans la clé de déchiffrement du fichier. Cette clé de chiffrement de la DB, elle, est générée et stockée dans `@napi-rs/keyring` (Credential Manager). `electron/db/encryptionKey.ts::getOrCreateEncryptionKey()` est donc la fonction la plus sensible de toute l'app — elle protège indirectement tout le contenu de la DB, pas juste le token.

**Schéma confirmé (9 tables, `electron/db/schema.ts`) :** `artists`, `albums`, `tracks`, `playlists`, `playlist_tracks`, `liked_tracks`, `oauth_tokens`, `download_queue`, `app_state`. Détail complet en §4.

---

## §3 — Modèle de menace

**Ce qu'on protège :** le refresh token Spotify (accès lecture au compte) ; l'intégrité de la bibliothèque.

**Contre quoi on se protège réellement :**
1. **Lecture du disque hors session** — DPAPI (via Credential Manager, donc via keyring) rend le token illisible hors de la session Windows du propriétaire.
2. **Contenu injecté dans le renderer** — isolation (contextIsolation + sandbox + CSP + protocole media) : rien à voler dans ce monde-là.
3. **Fuites bêtes** — token dans un log, dans le bundle JS → règles + script d'audit (à mettre à jour, voir §9).
4. **Client ID volé/partagé par erreur** — ne permet à personne d'usurper l'identité Spotify de quiconque (voir §5.3bis) : au pire, une erreur `INVALID_CLIENT` côté Spotify.

**Contre quoi on ne PEUT pas se protéger :** un malware sous la session Windows de l'utilisateur peut interroger le Credential Manager exactement comme n'importe quelle app légitime le ferait — plafond de verre inchangé par rapport au v1.0, juste porté par un mécanisme différent.

---

## §4 — Schéma de base de données (confirmé, audité 17/07/2026)

9 tables dans `electron/db/schema.ts`. Pas de table `secrets` — elle n'a jamais existé, contrairement à ce que le v1.0 et la version précédente de ce doc supposaient tous les deux.

```sql
artists(id PK AUTOINCREMENT, name UNIQUE NOT NULL)

albums(id PK AUTOINCREMENT, artist_id NOT NULL FK→artists ON DELETE CASCADE,
       title NOT NULL, cover_path, UNIQUE(artist_id, title))

tracks(id PK AUTOINCREMENT, album_id FK→albums ON DELETE SET NULL,
       artist_id NOT NULL FK→artists ON DELETE CASCADE, title NOT NULL,
       duration_seconds, file_path UNIQUE, lyrics_path, spotify_id UNIQUE,
       added_at NOT NULL DEFAULT now, spotify_metadata_json)

playlists(id PK AUTOINCREMENT, name NOT NULL, spotify_id UNIQUE,
          created_at NOT NULL DEFAULT now, cover_path)

playlist_tracks(playlist_id FK→playlists CASCADE, track_id FK→tracks CASCADE,
                 position NOT NULL, PK(playlist_id, track_id))

liked_tracks(track_id PK FK→tracks CASCADE, added_at NOT NULL)

oauth_tokens(provider PK, refresh_token NOT NULL, updated_at NOT NULL DEFAULT now)
-- refresh_token en clair dans la colonne, protégé par le chiffrement SQLCipher
-- du fichier DB entier, pas par un chiffrement applicatif séparé (cf. §2, §5.3)

download_queue(id PK AUTOINCREMENT, spotify_track_id UNIQUE NOT NULL,
                status DEFAULT 'pending', attempts DEFAULT 0, last_error,
                created_at DEFAULT now)

app_state(key PK, value NOT NULL)
-- table clé/valeur générique, sert notamment à spotify_client_id (en clair, volontaire)
```

**Différence structurelle par rapport au v1.0 (BOOMBOX) à noter :** le v1.0 séparait `spotify_id` dans `tracks` avec `artist`/`album` en colonnes texte plates. Le schéma réel normalise en tables `artists`/`albums` séparées avec clés étrangères — plus robuste (pas de duplication de nom d'artiste par ligne), mais implique que toute requête de recherche/tri doit faire les jointures, contrairement au pattern `library:list` du v1.0 qui supposait des colonnes plates. **Si tu réutilises un jour un prompt Sonnet du v1.0 §5.2 tel quel, il ne collera pas à ce schéma — à adapter, pas à copier.**

---

## §5 — État d'avancement réel (confirmé, audité 17/07/2026)

Toutes les briques listées ci-dessous sont **codées**, confirmées par lecture directe du repo par Claude Code — plus une checklist à deviner, un état vérifié :

| Item | État | Fichier(s) |
|---|---|---|
| Squelette Electron sécurisé (contextIsolation, sandbox, CSP) | ✅ codé | `electron/main.ts:177,180,184` ; CSP `electron/main.ts:667-679,734-752` |
| Schéma DB (9 tables, SQLCipher) | ✅ codé | `electron/db/schema.ts`, `connection.ts`, `encryptionKey.ts` — détail §4 |
| OAuth PKCE + `profileStore.ts` (keyring) | ✅ codé | `electron/auth/pkce.ts`, `spotifyAuth.ts`, `electron/profiles/profileStore.ts` |
| Wizard BYOC 5 écrans | ✅ codé | `src/components/OnboardingWizard.tsx` |
| Import titres likés + playlists | ✅ codé | `electron/import/spotifyImport.ts` |
| Downloader spotDL (queue, staging, rename atomique) | ✅ codé | `electron/download/downloadManager.ts`, `spotdlRunner.ts`, `atomicMove.ts` (repli copie sur `EXDEV`) |
| Vue Bibliothèque (liste, tri, recherche, virtualisation) | ✅ codé | `src/components/TrackTable.tsx` (`@tanstack/react-virtual`, pas react-window) ; `electron/library/tracks.ts::getTracks` |
| Lecteur (protocole media, PlayerBar, paroles .lrc, queue) | ✅ codé | protocole `despote-media://` `electron/main.ts:701+` ; `src/components/PlayerBar.tsx` ; `src/lib/lrc.ts` ; `src/components/QueuePanel.tsx` |
| Playlists locales (CRUD) | ✅ codé | `electron/library/playlists.ts` + handlers IPC `library:createPlaylist` etc. |
| `npm run security-check` | ✅ en place | `scripts/security-check.mjs` — dernier run (17/07) : 0 vulnérabilité npm audit, 1 dépendance mineure en retard (`lucide-react` 1.24.0 → 1.25.0) |
| `scripts/audit.ps1` (issu du v1.0) | ❌ absent | jamais créé dans ce repo — le v1.0 le prévoyait, jamais implémenté sous ce nom |

**Conclusion pour le séquencement :** le projet a dépassé l'intégralité des 8 étapes du plan BOOMBOX v1.0 en usage — reste un artefact de tooling (`audit.ps1`) jamais matérialisé. Le "MVP" décrit par le v1.0 est fonctionnellement livré (v0.1.0 taguée et publiée en pre-release privée sur GitHub, 17/07/2026).

## §5bis — Dette technique — RÉSOLUE (18/07/2026)

**`getOrCreateEncryptionKey()` sans gestion d'erreur — `electron/db/encryptionKey.ts:17-27`.** *(État original, avant correctif — conservé pour l'historique.)*

Cette fonction ne protège pas qu'un token — elle génère/récupère la **clé de chiffrement de toute la base SQLCipher**. À l'origine : aucun `try/catch` autour de `getPassword()`/`setPassword()`.

**Correctif appliqué (18/07/2026) :**
- `EncryptionKeyUnavailableError` (nouvelle classe) construite depuis l'erreur native, message français normalisé, `.cause` conservé pour debug.
- `electron/lib/errorLog.ts::logError` accepte désormais `'handled'` en plus de `'uncaughtException' | 'unhandledRejection'`.
- `electron/main.ts` — `profiles:activate` catch spécifiquement `EncryptionKeyUnavailableError`, renvoie `{ ok: false, reason: 'encryption-key-unavailable' }` plutôt que de laisser la promesse rejeter.
- `src/components/ProfilePicker.tsx` — nouvel écran `ActivationErrorScreen` (message dédié + bouton "Réessayer"), branché sur les 3 chemins concernés (`handleSelect`, `PinScreen`, `CreateScreen.onCreated`).

**Rituel des 5 failles — résultat final :**

| # | Faille | Statut | Méthode |
|---|---|---|---|
| 1 | Message natif du trousseau en clair dans `error-log.json` | ✅ **Corrigée et vérifiée** | Lecture de code (test live abandonné — `VaultSvc` résiste à l'arrêt, Windows le relance automatiquement). `logError('handled', err)` → `logError('handled', wrapped)` : le log reçoit désormais le message français normalisé, jamais `err.message`/`err.stack` natifs. Vérifié que `wrapped.stack` ne fuit pas non plus le message natif (comportement V8 standard : `.stack` dérive de `.name`+`.message` du wrapper, pas de la cause). |
| 2 | Erreur native vivante en mémoire via `.cause`, accessible à un débogueur attaché | Non traitée — mineure, reportée sciemment | — |
| 3 | Code PIN perdu au retry après création de profil | ✅ **Vérifiée déjà correcte, rien à corriger** | Lecture de code : le PIN est extrait par valeur (`finalPin`) avant tout risque de démontage de `CreateScreen`, capturé dans le state de `ProfilePicker` (`Screen['activation-error'].pin`), relu identique à chaque clic "Réessayer". Strings JS passées par valeur — pas de dépendance au cycle de vie React, certitude totale sans test live. |
| 4 | Pas de limite/message de renoncement sur "Réessayer" | Non traitée — mineure, reportée sciemment (UX polish) | — |
| 5 | `onEncryptionKeyError` câblé sur un chemin (`intent='manage'`) jamais atteint aujourd'hui | Non traitée — mineure, reportée sciemment (test de non-régression pour un cas qui n'existe pas encore) | — |
| 6 | **(Ajout 17/07/2026, découvert par une session Claude Code concurrente)** Une clé récupérée AVEC SUCCÈS mais fausse (entrée corrompue/résiduelle qui passe quand même `assertValidKey`, regex hex 64 caractères) ne levait jamais `EncryptionKeyUnavailableError` — seul `getPassword()`/`setPassword()` qui lève était couvert. SQLCipher échouait plus loin, dans `instance.exec(...)` (`connection.ts`), avec une `SqliteError` générique que `profiles:activate` ne reconnaissait pas : pour ce cas précis, on retombait dans le bug d'origine (promesse rejetée générique, pas d'écran "Réessayer"). | ✅ **Corrigée et vérifiée** | **Point décisif tranché empiriquement (test réel, pas lecture de code) : clé fausse et fichier réellement corrompu produisent une erreur IDENTIQUE** — `SqliteError { code: 'SQLITE_NOTADB', message: 'file is not a database' }`, byte-pour-byte, indistinguable au niveau better-sqlite3 (c'est inhérent à SQLCipher : déchiffrer avec la mauvaise clé donne des octets qui échouent le contrôle d'en-tête exactement comme un non-SQLite). On ne code donc PAS une distinction qui n'existe pas : `connection.ts` wrappe le `SQLITE_NOTADB` (et lui seul — toute autre erreur remonte inchangée) en `DatabaseKeyOrCorruptionError`, `profiles:activate` le mappe sur `reason: 'database-key-or-corruption'`, et `ProfilePicker.tsx::ActivationErrorScreen` affiche un message **honnête sur l'ambiguïté** ("la clé ne correspond pas à cette base, OU le fichier est endommagé") plutôt qu'un message de corruption qui pousserait à tort vers une restauration de sauvegarde. `instance.close()` ajouté avant le throw pour ne pas fuiter un handle/verrou fichier au "Réessayer". |

**Méthode notable pour les prochaines dettes similaires :** quand un test live échoue à cause d'une résistance de plateforme (ici un service Windows protégé qui se relance automatiquement), la vérification par lecture de code rigoureuse — en traçant explicitement la construction des objets, leur sérialisation, et le cycle de vie des composants — peut atteindre une certitude totale sans reproduction, à condition de le documenter comme tel plutôt que de le confondre avec une simple relecture superficielle. Inversement, pour l'item 6, seul un test empirique réel a pu trancher (l'indistinguabilité SQLCipher n'était pas déductible par simple lecture) — les deux méthodes se complètent, aucune n'est universellement suffisante.

---

## §5.3bis — Wizard BYOC (Bring Your Own Client ID)

Détail complet ci-dessous — **déplacé depuis CLAUDE.md le 19/07/2026** pour que ce doc reste la référence unique (CLAUDE.md n'en garde qu'un pointeur conditionnel).

Passer une copie de l'app à un ami suppose que chacun crée sa propre app Spotify Developer — sinon tout le monde partage le même Client ID et se heurte à la limite de 25 comptes en mode Development (cf. §1.6, §6.9). Un ami non technique ne peut pas éditer un `.env` à la main : ce wizard le guide dans le dashboard Spotify et récupère son Client ID depuis l'UI de l'app, sans jamais lui demander de toucher à un fichier.

**Pourquoi le Client ID n'est pas un secret.** Pour un client PKCE public (RFC 7636), Spotify part du principe qu'une app desktop ne peut garder aucun secret confidentiel — le Client ID est conçu pour être visible (il apparaît en clair dans l'URL d'autorisation envoyée au navigateur). Ce qui protège le flow : (1) le `code_verifier` PKCE généré aléatoirement à chaque connexion, jamais transmis ailleurs qu'en HTTPS direct vers Spotify, (2) le serveur de callback qui n'écoute que sur `127.0.0.1` (jamais accessible depuis le réseau), (3) le contrôle du `state` anti-CSRF. Le Client ID peut donc être stocké en clair, sans `safeStorage`, sans affaiblir la sécurité du flow.

**Stockage.** Réutilise la table `app_state` (`electron/db/schema.ts`) plutôt que créer une table — c'est son rôle (état clé/valeur générique). Clé : `spotify_client_id`. `electron/auth/config.ts::getSpotifyClientId()` lit cette valeur en priorité, avec repli sur `process.env.SPOTIFY_CLIENT_ID` (garde la config `.env` de dev fonctionnelle, sans régression).

**Déclenchement.** Au démarrage, si `app_state.spotify_client_id` est vide/absent : wizard plein écran, bloquant (pas de "configurer plus tard", pour ne pas laisser un ami non technique dans un état intermédiaire confus). Accessible aussi à tout moment depuis Paramètres → "Modifier ma clé Spotify" (Client ID révoqué, ou ami qui change de compte Spotify).

**Écran 1 — Bienvenue.** Titre "Bienvenue dans Déspote Hi-Fi". Texte : chaque personne qui utilise l'app doit créer sa propre clé d'accès Spotify (quelques minutes, une seule fois). Bouton "Commencer" (seule action de l'écran).

**Écran 2 — Créer l'app Spotify.** Titre "Créez votre clé d'accès". Instructions pas-à-pas : ouvrir le site des développeurs Spotify, se connecter avec son compte habituel, "Create app", nom et description quelconques, cocher "Web API", ne pas fermer la fenêtre (l'adresse à coller est à l'écran suivant). Bouton principal "Ouvrir le site Spotify" → ouvre `developer.spotify.com/dashboard` dans le navigateur système via `shell.openExternal` (IPC main process — **jamais un fetch direct**). Bouton secondaire "Suivant".

**Écran 3 — Adresse de redirection.** Titre "Collez cette adresse dans Spotify". L'utilisateur copie la valeur affichée, la colle dans le champ "Redirect URI" du formulaire Spotify, "Add", puis "Save". Champ **lecture seule** affichant la vraie valeur de `REDIRECT_URI` (`electron/auth/config.ts`, actuellement `http://127.0.0.1:42813/callback`) — **jamais recopiée en dur dans le composant React**, lue via IPC pour rester la source unique de vérité. Bouton "Copier" (`navigator.clipboard.writeText`, donnée non sensible — pas besoin d'IPC). Bouton "Suivant".

**Écran 4 — Coller le Client ID.** Titre "Récupérez votre Client ID". Une fois l'app créée et enregistrée, ouvrir ses Settings, copier le "Client ID" affiché en haut, le coller ici. Champ texte + bouton "Valider" → appelle `auth:validateClientId` (**vérification de format uniquement** — longueur, caractères autorisés — aucun appel réseau Spotify à ce stade) avant d'activer le bouton de l'écran 5. Message d'erreur si format invalide : "Ça ne ressemble pas à un Client ID Spotify valide — vérifiez que vous avez bien tout copié."

**Écran 5 — Connexion.** Titre "Tout est prêt". Bouton "Se connecter à Spotify" (désactivé tant que l'écran 4 n'a pas validé un Client ID) → sauvegarde le Client ID en base puis lance le flow OAuth existant (`login()` de `spotifyAuth.ts`), strictement inchangé.

**Ce qui ne change pas.** Le flow PKCE lui-même (verifier/challenge/state, serveur loopback, gestion d'erreur, rotation du refresh token) reste identique — seule la source du Client ID change (lecture DB avec repli `.env`).

**Un Client ID qui n'appartient pas à l'utilisateur, ou construit pour rediriger vers un faux serveur — scénario couvert explicitement :**
- Le `redirect_uri` n'est **jamais** un champ éditable par la personne qui suit le wizard : c'est une constante du code (`REDIRECT_URI`), jamais une valeur saisie ou dérivée du Client ID collé.
- Spotify refuse côté serveur toute requête d'autorisation dont le `redirect_uri` ne correspond pas exactement à un URI enregistré pour CE Client ID précis. Si quelqu'un colle le Client ID d'une app qu'il ne possède pas (qui n'a jamais enregistré `127.0.0.1:42813/callback`), Spotify affiche "INVALID_CLIENT: Invalid redirect URI" avant même l'écran de connexion — aucun code d'autorisation émis, rien de compromis.
- Le serveur de callback n'écoute que sur `127.0.0.1` (jamais `0.0.0.0`) : inaccessible depuis le réseau, donc aucun risque qu'un tiers distant intercepte le code d'autorisation même en cas de Client ID partagé par erreur.
- Conséquence : coller un Client ID qui n'est pas le sien ne permet à personne d'usurper l'identité Spotify de l'utilisateur ni de lui voler quoi que ce soit — au pire ça casse la connexion avec un message d'erreur Spotify explicite. La validation de format de l'écran 4 sert à détecter les fautes de copier-coller, pas des attaques : rien à durcir côté validation pour ce cas précis.

---

## §6 — Points bloquants & incertitudes actualisés

Reprend le v1.0, ajuste ce qui a changé :

1. **Matching spotDL rate ~2-5 % des titres** — toujours vrai, mitigation par écart de durée toujours à considérer si pas encore fait.
2. **yt-dlp casse quand YouTube éternue** — routine `pipx upgrade spotdl` toujours valable.
3. **Paroles synchro : loterie** — inchangé.
4. **Playlists suivies non importables + batch tracks mort** — voir §1bis, ce sont maintenant des faits confirmés, plus des hypothèses.
5. **`@napi-rs/keyring` indisponible — RÉSOLU, voir §5bis.** Traité intégralement le 18/07/2026 (items 1, 3 et 6 du rituel).
6. **Electron ~250 Mo et RAM** — assumé, inchangé.
7. **SmartScreen sur exe non signé** — inchangé, usage perso = `npm run dev` ou build portable.
8. **Zone grise légale** — inchangée, assumée, aucune fonctionnalité de partage entre bibliothèques.
9. **Multi-Client ID (nouveau, propre à v2.0)** — chaque ami en mode Development limite chaque app à 25 comptes *par Client ID*, donc par ami — ce n'est pas une limite partagée. Mais ça veut dire que si un ami veut lui-même repartager à ses amis, il doit relire ce même wizard de son côté. Pas un problème, juste une conséquence à ne pas oublier si la question revient.

---

## §7 — Protocole de test global (révisé pour keyring)

| # | Test | Manipulation | Attendu |
|---|------|--------------|---------|
| 1 | Pas de clé en clair dans le build | `findstr /s /i "client_secret api_key refresh_token" out\*.js dist\*.js` | Zéro résultat |
| 2 | Rien côté renderer | DevTools → Network pendant auth + import + lecture | Aucune requête contenant token/clé ; trafic Spotify invisible ici |
| 3 | **DB entière illisible sans clé — test révisé et confirmé** | Tenter d'ouvrir le fichier `.db` avec DB Browser for SQLite **sans passer par l'app** | Échec d'ouverture ou contenu illisible (fichier chiffré SQLCipher entier — pas juste le refresh token). *(Le test v1.0 "table secrets → BLOB v10" ne s'applique plus : cette table n'existe pas, tout le fichier est chiffré, pas une colonne isolée.)* |
| 3a | Clé de chiffrement DB — Credential Manager | Ouvrir le **Gestionnaire d'identifiants Windows** (Panneau de configuration → Comptes → Gestionnaire d'identifiants → Identifiants génériques) → chercher l'entrée liée au profil de l'app | Une entrée existe, valeur non lisible en clair depuis l'UI standard |
| 3bis | Client ID en clair, volontaire | Ouvrir la DB déchiffrée (via l'app ou un outil qui a la clé) → table `app_state` → clé `spotify_client_id` | Valeur lisible en clair — **normal et attendu**, ce n'est pas un secret |
| 4 | Réseau coupé | Couper wifi → relancer l'app | Démarre, bibliothèque lisible, erreurs réseau propres |
| 5 | Logs muets | `findstr /s /i "token" "%APPDATA%\despote-app\logs\*"` (vérifier le nom réel du dossier APPDATA) | Zéro résultat |
| 6 | Import massif + vide | Playlist 500+ et playlist vide, en excluant les playlists suivies non possédées (§1bis) | Progression fluide ; ré-import = 0 doublon ; vide = 0 crash |
| 7 | Coupure en plein download | Wifi off pendant téléchargement, relancer | Reprise propre, zéro fichier partiel, zéro doublon |
| 8 | Doublons | Ré-importer les mêmes playlists | `spotify_id UNIQUE` : aucun doublon possible |
| 9 | Alt+F4 en lecture | Tuer l'app pendant lecture, rouvrir | Zéro crash, titre + position restaurés en pause |
| 10 | Fichier déplacé | Renommer un .m4a, app ouverte, puis play | Statut 👻 missing + skip, zéro crash |
| 11 | **Nouveau — wizard BYOC, mauvais Client ID** | Coller un Client ID valide en format mais n'appartenant pas à l'utilisateur (n'a pas enregistré le bon redirect_uri) | Erreur Spotify explicite (`INVALID_CLIENT` ou équivalent) avant tout écran de connexion, app reste stable |
| 12 | **Credential Manager indisponible — RÉSOLU, voir §5bis** | ~~Si simulable...~~ | ✅ Traité (18/07/2026) : items 1 et 3 par lecture de code, item 6 par test empirique. Message natif normalisé avant journalisation, PIN de création préservé au retry, clé invalide/corruption détectée et signalée honnêtement. Détail complet en §5bis. |

---

## §8 — Le rituel de fin d'étape

```
Liste-moi 5 façons de casser ou de faire fuiter des données dans ce que tu
viens de coder, classées par gravité. Pour chacune : comment je la vérifie
manuellement en moins de 2 minutes, sans lire le code. Si tu n'en trouves pas
5, cherche mieux — "y'en a pas" n'est pas une réponse.
```

Inchangé par rapport au v1.0 — c'était la partie qui fonctionnait bien, aucune raison d'y toucher.

---

## §9 — Annexes

### A. `scripts/audit.ps1` — à mettre à jour, pas juste à recopier

Le script du v1.0 grep `nodeIntegration`, `contextIsolation`, `sandbox`, `dangerouslySetInnerHTML`, et des motifs de clés en dur dans `out`/`dist`. **Ce qui manque pour coller à v2.0 :**

```powershell
# Ajout : vérifier qu'on n'a pas de résidu safeStorage à côté de keyring
# (les deux mécanismes coexistant = signe de migration incomplète, pas forcément grave,
# mais à repérer plutôt qu'à découvrir 6 mois plus tard)
if (Get-ChildItem electron -Recurse -Include *.ts | Select-String 'safeStorage\.(encryptString|decryptString)' -Quiet) {
  Write-Host '[!] safeStorage encore utilisé pour du chiffrement actif — vérifier si voulu' -f Yellow
}

# Vérifier que la table secrets (v1.0) n'est pas gonflée de vieilles données jamais migrées
# (à adapter selon l'outil de requête SQLite disponible en CLI, sinon vérif manuelle via DB Browser)
```

**Action :** demander à Claude Code de mettre à jour `scripts/audit.ps1` avec ces vérifs plutôt que de le laisser périmé comme BOOMBOX_PHASE1.md l'était.

### B. Glossaire (ajouts v2.0)

- **`@napi-rs/keyring`** : binding Node natif vers le trousseau OS (Credential Manager sur Windows, Keychain sur macOS, Secret Service sur Linux). Remplaçant maintenu de `keytar`.
- **BYOC** : "Bring Your Own Client ID" — chaque utilisateur de l'app crée sa propre app Spotify Developer pour rester sous la limite de 25 comptes en mode Development.
- Le reste du glossaire v1.0 (PKCE, DPAPI, IPC/contextBridge, WAL, LRC, Staging) reste valable tel quel.

### C. Commandes de survie

```powershell
pipx upgrade spotdl                          # quand YouTube a éternué
npx electron-rebuild -f -w better-sqlite3    # NODE_MODULE_VERSION mismatch (si better-sqlite3 encore utilisé)
spotdl download --help                       # vérifier les flags avant d'accuser le code
npm view @napi-rs/keyring deprecated         # hygiène dépendances, cf. CLAUDE.md
npm run security-check                       # audit + outdated, à chaque session
```

---

## §10 — Workflow outils d'audit (Claude Code) — quand lancer quoi

Couche d'orchestration au-dessus de §3 (modèle de menace), §7 (tests manuels) et §8 (rituel des 5 failles). Principe : **les audits sont des gates ponctuelles, jamais une routine sur chaque micro-changement** — relancer un audit repo-wide sur du code quasi inchangé est le principal gaspillage de tokens. Un seul outil ciblé par intention ; scope toujours réduit à un module, jamais "tout le repo" par défaut.

Les prompts prêts-à-coller de chaque gate sont externalisés en **slash commands** (`.claude/commands/`) : `/security-gate`, `/code-review-gate`, `/e2e-electron`, `/cloture-module`. Ce §10 ne garde que la logique d'orchestration (quand lancer quoi), pas les prompts eux-mêmes.

> Statut des outils : `/security-review` est natif Claude Code. `code-review`, `ponytail`, `ui-ux-pro-max`, `frontend-design`, `brutalism`, `webapp-testing` sont des plugins/skills communautaires — vérifier qu'ils sont installés et à jour avant de s'appuyer dessus.

**Rôle et déclencheur**

| Outil | Rôle | Déclencheur |
|---|---|---|
| `/security-review` | Pass sécurité ciblé : secrets, auth, IPC, validation input, surfaces renderer/main, deps, config | sécurité, OAuth, token, SQLCipher, contextIsolation, preload, IPC, BYOC/Client ID, storage |
| `code-review` | Audit qualité global : structure, robustesse, perf, maintenabilité, tests | qualité, bonnes pratiques, avant merge |
| `ponytail` | Anti over-engineering : code mort, wrappers/abstractions inutiles, deps remplaçables | simplifier, bloat, trop compliqué |
| `ui-ux-pro-max` | Audit UI/UX : accessibilité, contrastes, palettes, typo, hiérarchie, états composants | audit design, accessibilité |
| `frontend-design` | Amélioration / refonte visuelle | refonte, redesign, améliorer l'UI |
| `brutalism` | Direction brutaliste stricte (optionnel) | brutalism explicite |
| `webapp-testing` | Tests E2E **mode Electron obligatoire** : `_electron.launch()`, main process, fenêtres, IPC. Jamais logique URL navigateur | tester les flows, E2E, avant release |

**Décision par type de changement**

| Changement | À lancer |
|---|---|
| Petit fix (1 bouton, 1 typo) | Rien, ou test ciblé du flow touché |
| Feature moyenne (multi-fichiers) | `code-review` ciblé + `webapp-testing` sur le flow |
| Touche auth / OAuth / tokens / IPC / preload / storage / BYOC | **`/security-review` d'abord**, puis `code-review` si besoin |
| L'UI a bougé (plusieurs écrans, flow critique) | `ui-ux-pro-max` → `frontend-design` si refonte demandée |
| Le code "gonfle" après plusieurs itérations | `ponytail` seul |
| Avant un build envoyé aux testeurs | Séquence release (ci-dessous) |

**Cadence (anti-gaspillage tokens)**
- `/security-review` : à chaque gros changement sécurité + avant chaque build partagé à un ami
- `code-review` : 1× par feature majeure / avant merge
- `ponytail` : toutes les 2–4 grosses features, à la demande
- `webapp-testing` : à chaque lot de changements fonctionnels réels
- `ui-ux-pro-max` : à chaque vrai batch UI, ou avant bêta
- `frontend-design` / `brutalism` : à la demande uniquement

**Séquences**
- Point sensible qui bouge : `/security-review` → fix → `webapp-testing` sur le flow touché
- Feature terminée : `code-review` (si multi-fichiers) → `webapp-testing` (flow modifié)
- Design : `ui-ux-pro-max` (audit) → `frontend-design` (si refonte)
- Avant release / build testeurs : `/security-review` → `code-review` → `webapp-testing` complet → `ui-ux-pro-max` (si l'UI a bougé)
- **Clôture de module Phase 2** : `/cloture-module` (audit ciblé → rituel des 5 failles §8 → tests manuels 🧪 du doc du module)

**Articulation avec la méthode.** Ces skills ne remplacent pas le rituel des 5 failles (§8) ni les tests manuels (§7) — ils les *préparent*. Ordre en fin d'étape / de module : outil ciblé → correction → rituel des 5 failles → tests manuels concernés. La question "liste-moi 5 façons de casser ou faire fuiter des données" reste le **gate humain final, non délégable** à un skill.

**Anti-patterns**
- Lancer security + code-review + ponytail + ui + tests sur un simple bouton.
- Relancer un audit repo-wide plusieurs fois par jour sans gros changement.
- Enchaîner `ponytail` puis `code-review` par défaut (ils se chevauchent sur code mort/structure).
- Laisser `webapp-testing` partir en logique "site web" : il raterait main process + IPC.

---

*Fin de la bible v2.2. Ce document remplace `BOOMBOX_PHASE1.md`, à archiver dans les connaissances du projet (ne pas supprimer — utile comme historique de décisions) mais à ne plus utiliser comme référence active.*

*Historique des versions : v2.0 (reconstruction depuis CLAUDE.md seul) → v2.1 (17/07/2026, audité contre le repo réel) → v2.2 (18/07/2026, dette §5bis résolue en deux temps : items 1 et 3 corrigés et vérifiés d'abord ; item 6 découvert ensuite par une session Claude Code concurrente travaillant sur le même fichier, testé empiriquement comme indistinguable d'une corruption de fichier, corrigé et vérifié à son tour — §5bis intégralement clos). v0.1.0 taguée et publiée en pre-release privée sur GitHub le 17/07/2026. Phase 2 démarrée le 18/07/2026 (dédoublonnage fuzzy-match en premier).*

*Ne considère jamais ce doc comme figé — la seule chose qui a changé depuis BOOMBOX_PHASE1.md, c'est qu'il colle à la réalité aujourd'hui. Il divergera à nouveau si personne ne le remet à jour après la prochaine session de code.* 🎛️