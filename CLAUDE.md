# Déspote Hi-Fi — App de bibliothèque musicale personnelle
 
## Contexte
App Windows desktop, usage personnel et cercle proche (pas de distribution publique ni de publication). Objectif : reprendre le contrôle de sa bibliothèque musicale sans dépendre d'un service de streaming, en combinant import cloud, téléchargement/organisation automatique, et lecture locale dans une UI moderne unique.
 
Passer une copie de l'app à un ami est acceptable (chacun fait tourner sa propre instance locale, avec son propre `despote.db` et son propre compte Spotify) — voir la note OAuth ci-dessous pour ce que ça implique côté Spotify Developer Dashboard. Ce qui reste exclu : publication publique/store, et toute fonctionnalité de partage entre bibliothèques (voir Contraintes).
 
## Stack
- Framework : Electron + React (Tauri + React envisageable si binaire plus léger souhaité — demander avant de trancher si ambigu)
- Backend local : Node.js ou Python (réutiliser/wrapper spotDL existant plutôt que réécrire)
- Base de données locale : SQLite (métadonnées, playlists, historique, dédoublonnage)
- Lecteur audio : Howler.js ou HTML5 Audio natif dans Electron
- Stockage fichiers : dossier local structuré `Artiste/Album/Titre.flac|.mp3` + fichiers `.lrc` pour paroles synchronisées
## Phase 1 — MVP (à livrer en premier, ne pas coder les phases suivantes en même temps)
1. Import Spotify via OAuth : lecture des playlists et titres likés
2. Téléchargement + métadonnées : wrapper autour de spotDL (audio, jaquette, paroles Genius/Musixmatch, tags ID3/FLAC complets)
3. Bibliothèque "Tous les titres" : tri (titre/artiste/album/date d'ajout, défaut = date d'ajout), barre de recherche
4. Lecteur intégré : lecture/pause, suivant/précédent, volume, progression, jaquette + paroles synchronisées
5. File d'attente : ajouter/réordonner/vider
6. Playlists : créer, ajouter/retirer, renommer, supprimer
7. UI : dark mode par défaut, layout sidebar + liste + lecteur en bas (type Spotify/Navidrome), animations légères, pas de surcharge visuelle
## Points bloquants connus (limites plateforme, pas des bugs à corriger)
- **Playlists suivies mais non possédées non importables.** Depuis le changement d'API Spotify de février 2026, `/v1/playlists/{id}/items` renvoie 403 pour toute playlist dont l'utilisateur n'est ni propriétaire ni collaborateur, même si elle apparaît dans `/me/playlists` (ex. playlists de marque/algorithmiques suivies comme "Lofi Girl"). Confirmé en conditions réelles : sur 32 playlists, 10 possédées se sont importées, 22 suivies ont été bloquées. Comportement actuel de l'app : ces playlists sont listées comme "ignorées" avec le nom, l'import continue pour le reste. Aucun contournement via l'API publique — pas la peine de rouvrir ce sujet sans un changement d'API annoncé par Spotify.
- **`GET /v1/tracks?ids=...` (plusieurs titres en un appel) inutilisable.** Confirmé le 16/07/2026 : renvoie 403 en pratique, et la doc officielle (developer.spotify.com/documentation/web-api/reference/get-several-tracks) le marque désormais "Deprecated" — contrairement à l'endpoint unitaire `GET /v1/tracks/{id}`, qui fonctionne toujours normalement. Symptôme si retenté : l'app avait un temps utilisé cet endpoint pour rattraper en masse les métadonnées complètes des titres importés avant l'ajout de `spotify_metadata_json` à l'import (`spotifyImport.ts`) — chaque appel de 50 ids échouait avec `Erreur API Spotify (HTTP 403)`, visible dans Réglages comme "Le téléchargement s'est arrêté à cause d'une erreur inattendue". Retiré (`fetchTracksBatch` supprimé de `spotify/api.ts`). Le rattrapage se fait maintenant via `upsertTrack` (spotifyImport.ts) : relancer "Importer playlists + titres likés" met à jour `spotify_metadata_json` pour tout titre qui ne l'a pas encore, gratuitement (mêmes appels réseau que l'import fait déjà). Pas la peine de réintroduire un appel batch sans un changement d'API annoncé par Spotify.
## Phase 2 — après MVP fonctionnel uniquement
- Connexion multi-plateformes (autre cloud, FTP/SFTP, dossier réseau, autre service de streaming)
- Fusion de bibliothèques avec dédoublonnage (empreinte audio ou fuzzy-match titre+artiste+durée) — jamais de nom de fichier seul
- Sync incrémentale (ne retélécharge que le nouveau depuis le dernier import)
## Sécurité — priorité haute dès le MVP, non négociable
- Aucune clé API (Spotify, Genius, Musixmatch...) dans le code front-end/renderer. Les clés vivent uniquement dans le main process Node ou un fichier de config chiffré.
- Secrets stockés via le trousseau natif Windows (Gestionnaire d'identifiants Windows), pas de `.env` en clair. Choisir la lib d'accès active/maintenue au moment de l'implémentation plutôt qu'un nom figé ici (ex. `keytar` est abandonné depuis 2022 et n'a plus de binaire précompilé pour les versions récentes d'Electron — `@napi-rs/keyring` est l'alternative maintenue utilisée depuis l'étape 1). Si fichier local malgré tout : chiffrement AES-256, clé dérivée localement (jamais codée en dur dans le binaire).
- Tous les appels API externes transitent par le main process via IPC (`contextBridge` + `ipcMain`), jamais direct depuis le renderer.
- `contextIsolation: true` et `nodeIntegration: false` obligatoires dans toute config `BrowserWindow`.
- SQLite : chiffrement au repos si possible (SQLCipher), au minimum les tokens OAuth chiffrés — jamais en clair.
- OAuth : ne stocker que le refresh token, chiffré. Jamais de mot de passe. Rotation/expiration automatique.
- L'app Spotify Developer (Client ID) reste en mode Development (pas de soumission à la review Spotify) : seuls les comptes explicitement ajoutés dans le dashboard (Settings → User Management, max 25) peuvent s'authentifier. C'est ce qui borne le "cercle proche" du Contexte — pas une app publique nécessitant l'Extended Quota Mode.
- À chaque étape sensible (auth, stockage, IPC), expliquer explicitement pourquoi le choix est sûr — ne pas juste livrer du code qui "marche" sans justifier le niveau de protection réel.
## Assistant premier lancement — "Bring Your Own Client ID" (BYOC)
Passer une copie de l'app à un ami (cf. Contexte) suppose que chacun crée sa propre app Spotify Developer — sinon tout le monde partage le même Client ID et se heurte à la limite de 25 comptes en mode Development (cf. Sécurité). Un ami non technique ne peut pas éditer un fichier `.env` à la main : ce wizard le guide dans le dashboard Spotify et récupère son Client ID depuis l'UI de l'app elle-même, sans jamais lui demander de toucher à un fichier.
 
**Pourquoi le Client ID n'est pas un secret.** Pour un client PKCE public (RFC 7636), Spotify part du principe qu'une app desktop ne peut garder aucun secret confidentiel — le Client ID est conçu pour être visible (il apparaît en clair dans l'URL d'autorisation envoyée au navigateur). Ce qui protège le flow, ce n'est pas la confidentialité du Client ID mais : (1) le `code_verifier` PKCE généré aléatoirement à chaque connexion, jamais transmis ailleurs qu'en HTTPS direct vers Spotify, (2) le serveur de callback qui n'écoute que sur `127.0.0.1` (jamais accessible depuis le réseau), (3) le contrôle du `state` anti-CSRF. Le Client ID peut donc être stocké en clair, sans `safeStorage`, sans affaiblir la sécurité du flow.
 
**Stockage.** Réutilise la table `app_state` existante (`electron/db/schema.ts`) plutôt que créer une nouvelle table — c'est exactement son rôle (état clé/valeur générique, cf. son commentaire dans le schéma). Clé : `spotify_client_id`. `electron/auth/config.ts::getSpotifyClientId()` doit lire cette valeur en priorité, avec repli sur `process.env.SPOTIFY_CLIENT_ID` (garde la config `.env` actuelle fonctionnelle en dev, sans régression).
 
**Déclenchement.** Au démarrage, si `app_state.spotify_client_id` est vide/absent : le wizard s'affiche plein écran, bloquant (pas d'accès au reste de l'app tant qu'il n'est pas complété — pas de "configurer plus tard", pour ne pas laisser un ami non technique dans un état intermédiaire confus). Accessible aussi à tout moment depuis Paramètres → "Modifier ma clé Spotify" (cas d'un Client ID révoqué, ou d'un ami qui change de compte Spotify).
 
**Écran 1 — Bienvenue**
<!-- SCREENSHOT: écran de bienvenue -->
- Titre : "Bienvenue dans Déspote Hi-Fi"
- Texte : "Avant de commencer, l'app a besoin de se connecter à votre compte Spotify. Pour des raisons de sécurité, chaque personne qui utilise Déspote Hi-Fi doit créer sa propre clé d'accès Spotify — ça ne prend que quelques minutes et vous ne le referez plus jamais."
- Bouton : "Commencer" (seule action de l'écran)
**Écran 2 — Créer l'app Spotify**
<!-- SCREENSHOT: dashboard Spotify Developer, bouton "Create app" -->
- Titre : "Créez votre clé d'accès"
- Texte : "1. Cliquez sur le bouton ci-dessous pour ouvrir le site des développeurs Spotify. 2. Connectez-vous avec votre compte Spotify habituel. 3. Cliquez sur 'Create app'. 4. Donnez-lui n'importe quel nom, par exemple 'Ma bibliothèque'. 5. Une description : n'importe laquelle convient. 6. Cochez la case 'Web API'. 7. Ne fermez pas cette fenêtre : l'adresse à coller est à l'écran suivant."
- Bouton principal : "Ouvrir le site Spotify" (ouvre `developer.spotify.com/dashboard` dans le navigateur système via `shell.openExternal`, IPC main process — jamais un fetch direct)
- Bouton secondaire : "Suivant"
**Écran 3 — Adresse de redirection**
<!-- SCREENSHOT: champ "Redirect URI" dans le formulaire Spotify -->
- Titre : "Collez cette adresse dans Spotify"
- Texte : "Dans le formulaire Spotify, trouvez le champ 'Redirect URI'. Copiez l'adresse ci-dessous, collez-la dans ce champ, cliquez sur 'Add', puis enregistrez (Save)."
- Champ lecture seule affichant la vraie valeur de `REDIRECT_URI` (`electron/auth/config.ts`, actuellement `http://127.0.0.1:42813/callback`) — jamais recopiée en dur dans le composant React, lue via IPC pour rester la source unique de vérité
- Bouton "Copier" (`navigator.clipboard.writeText`, donnée non sensible — pas besoin de passer par IPC)
- Bouton "Suivant"
**Écran 4 — Coller le Client ID**
<!-- SCREENSHOT: page Settings de l'app Spotify, Client ID visible en haut -->
- Titre : "Récupérez votre Client ID"
- Texte : "Une fois votre app créée et enregistrée, ouvrez ses paramètres (Settings). Le 'Client ID' s'affiche en haut de la page. Copiez-le et collez-le ici."
- Champ de saisie texte + bouton "Valider", qui appelle `auth:validateClientId` (vérification de format uniquement — longueur, caractères autorisés — aucun appel réseau Spotify à ce stade) avant d'activer le bouton de l'écran 5
- Message d'erreur si format invalide : "Ça ne ressemble pas à un Client ID Spotify valide — vérifiez que vous avez bien tout copié."
**Écran 5 — Connexion**
- Titre : "Tout est prêt"
- Texte : "Cliquez sur le bouton ci-dessous pour vous connecter à Spotify et commencer à importer votre bibliothèque."
- Bouton "Se connecter à Spotify" (désactivé tant que l'écran 4 n'a pas validé un Client ID) → sauvegarde le Client ID en base puis lance le flow OAuth existant (`login()` de `spotifyAuth.ts`), strictement inchangé
**Ce qui ne change pas.** Le flow PKCE lui-même (verifier/challenge/state, serveur loopback, gestion d'erreur, rotation du refresh token) reste identique — seule la source du Client ID change (lecture DB avec repli `.env`, au lieu d'une seule variable d'environnement).
 
**Un Client ID qui n'appartient pas à l'utilisateur, ou construit pour rediriger vers un faux serveur.** Scénario à couvrir explicitement :
- Le `redirect_uri` n'est jamais un champ éditable par la personne qui suit le wizard : c'est une constante du code (`REDIRECT_URI`), jamais une valeur saisie ou dérivée du Client ID collé.
- Spotify refuse côté serveur toute requête d'autorisation dont le `redirect_uri` ne correspond pas exactement à un URI enregistré pour CE Client ID précis dans le dashboard développeur. Si quelqu'un colle le Client ID d'une app qu'il ne possède pas (donc qui n'a jamais enregistré `127.0.0.1:42813/callback`), Spotify affiche une erreur ("INVALID_CLIENT: Invalid redirect URI") avant même l'écran de connexion — aucun code d'autorisation n'est émis, rien n'est compromis.
- Le serveur de callback n'écoute que sur `127.0.0.1` (jamais `0.0.0.0`) : inaccessible depuis le réseau, donc aucun risque qu'un tiers distant intercepte le code d'autorisation même en cas de Client ID partagé par erreur.
- Conséquence : coller un Client ID qui n'est pas le sien ne permet à personne d'usurper l'identité Spotify de l'utilisateur ni de lui voler quoi que ce soit — au pire ça casse la connexion avec un message d'erreur Spotify explicite. La validation de format de l'écran 4 sert à détecter les fautes de copier-coller, pas des attaques : rien à durcir côté validation pour ce cas précis.
## Hygiène des dépendances — à revérifier à chaque session
Les recommandations logicielles (libs, versions, patterns) évoluent vite ; ne jamais assumer qu'un choix cité dans ce fichier ou issu des connaissances d'entraînement est toujours d'actualité au moment de coder.
- Avant d'ajouter ou de garder une dépendance sensible (sécurité, crypto, auth, stockage, Electron lui-même) : vérifier `npm view <pkg> deprecated`, `npm view <pkg> time` (dernière publication) et `npm audit`. Une lib non maintenue depuis 2+ ans ou dépréciée doit être remplacée par une alternative active, même si son nom apparaît plus haut dans ce document.
- Lancer `npm run security-check` (audit + outdated) à chaque nouvelle étape/session, pas seulement à l'installation initiale — Electron en particulier publie des correctifs de sécurité fréquents (CVE ASAR, sandbox, IPC...). Pas de cron/tâche planifiée séparée : l'app ne tourne que pendant les sessions de dev, donc le risque n'existe qu'à ce moment-là.
- Si un choix technique de ce fichier se révèle dépassé, corriger le document directement (comme cette section le fait pour keytar) plutôt que de contourner silencieusement en code — la doc doit rester la source de vérité pour les sessions futures.
## Contraintes
- Usage personnel et cercle proche uniquement : pas de publication publique/store. Pas de fonctionnalité de partage *entre bibliothèques* (pas de seed, pas d'upload public, pas de streaming vers d'autres utilisateurs) — chaque instance de l'app reste indépendante, avec sa propre base locale et son propre compte Spotify.
- Le téléchargement audio via sources tierces (YouTube etc.) est une zone grise légale assumée pour usage privé — ne jamais construire de fonctionnalité de partage autour.
- Réutiliser les outils matures existants (spotDL, MusicBrainz Picard, mutagen) plutôt que réinventer le parsing de métadonnées.
- Dédoublonnage = validation manuelle obligatoire avant fusion définitive. Jamais d'auto-merge silencieux.
## Tests à exécuter à chaque phase (sans lire le code)
 
**Sécurité :**
1. `findstr /s "CLE_API" *.js *.json` dans les fichiers de build — aucune clé ne doit apparaître en clair
2. DevTools Electron (Ctrl+Shift+I) → Network pendant usage normal → aucune clé/token visible côté renderer
3. Ouvrir la base SQLite avec DB Browser for SQLite → tokens OAuth illisibles (chiffrés)
4. Couper le réseau et relancer l'app → pas de comportement suspect, pas de logs exposant des secrets
5. Vérifier les logs (%APPDATA%) → aucun token/clé en clair
**Fonctionnel :**
6. Import d'une playlist énorme (500+ titres) et d'une playlist vide
7. Couper le wifi en plein téléchargement, relancer → reprise propre, pas de doublon/corruption
8. Injecter doublons évidents et faux positifs → jamais de fusion automatique sans confirmation
9. Fermer brutalement (Alt+F4) pendant lecture, rouvrir → pas de crash, état récupérable
10. Renommer/déplacer un fichier audio dans l'explorateur pendant que l'app tourne → pas de crash au scan suivant
 
**Fin de chaque phase :** demander explicitement "liste-moi 5 façons de casser ou faire fuiter des données de ce que tu viens de coder, et comment je vérifie chacune manuellement" plutôt que d'accepter un "c'est bon" par défaut.
 
## Workflow outils d'audit (Claude Code) — quand lancer quoi
Couche d'orchestration au-dessus des sections Sécurité, Tests et Méthode de dev. Principe : **les audits sont des gates ponctuelles, jamais une routine sur chaque micro-changement** — relancer un audit repo-wide sur du code quasi inchangé est le principal gaspillage de tokens. Un seul outil ciblé par intention ; scope toujours réduit à un module, jamais "tout le repo" par défaut.
 
> Statut des outils : `/security-review` est natif Claude Code. `code-review`, `ponytail`, `ui-ux-pro-max`, `frontend-design`, `brutalism`, `webapp-testing` sont des plugins/skills communautaires — vérifier qu'ils sont bien installés et à jour avant de s'appuyer dessus.
 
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
**Articulation avec la méthode existante.** Ces skills ne remplacent pas le rituel des 5 failles (DESPOTE_PHASE1.md §8) ni les tests manuels §7 de ce fichier — ils les préparent. Ordre en fin d'étape : outil ciblé → correction → rituel des 5 failles → tests manuels concernés. La question "liste-moi 5 façons de casser ou faire fuiter des données" reste le gate humain final, non déléguable à un skill.
 
**Prompts prêts à coller**
 
Gate sécurité (le plus important pour cette app) :
```
/security-review
Contexte : app Electron Déspote Hi-Fi, usage perso/cercle proche. Cf. sections
Sécurité + BYOC de CLAUDE.md. Focalise sur :
- aucune clé API (Spotify/Genius/Musixmatch) dans le bundle renderer
- OAuth : refresh token uniquement, chiffré au repos ; jamais de mot de passe
- Client ID en clair = intentionnel (PKCE public, cf. BYOC) — ne pas le flaguer
- IPC : contextBridge + ipcMain, contextIsolation:true, nodeIntegration:false
- appels API externes only depuis le main process
- pas de secret en clair dans logs (%APPDATA%) ni dans despote.db
Pour chaque risque : gravité + vérif manuelle. Ne PAS ré-signaler les points
déjà documentés comme "résolus" ou "intentionnels" dans CLAUDE.md.
```
 
Gate qualité (feature terminée) :
```
code-review sur [dossier/feature X uniquement, pas tout le repo].
Cible : structure, robustesse, gestion d'erreur réseau, maintenabilité.
Pas d'audit repo-wide, pas de suggestion visuelle ici.
```
 
Gate tests E2E (Electron, pas web) :
```
webapp-testing en mode Electron via Playwright _electron.launch().
Parcours desktop réels (cf. tests fonctionnels #6-10 de CLAUDE.md) :
import 500+ / playlist vide, coupure wifi en download → reprise sans doublon,
Alt+F4 pendant lecture → réouverture sans crash, doublons + faux positifs →
jamais de merge auto. Couvre main process + IPC, pas seulement le renderer.
```
 
**Anti-patterns**
- Lancer security + code-review + ponytail + ui + tests sur un simple bouton.
- Relancer un audit repo-wide plusieurs fois par jour sans gros changement.
- Enchaîner `ponytail` puis `code-review` par défaut (ils se chevauchent sur code mort/structure).
- Laisser `webapp-testing` partir en logique "site web" : il raterait main process + IPC.
## Ce qui est attendu en retour
- Architecture technique (schéma des modules : UI / lecteur / import / base de données / téléchargement)
- Plan de développement séquencé par phase (MVP d'abord)
- Code du MVP, phase par phase, avec instructions d'installation Windows claires
- Identification explicite des points bloquants ou incertains (limites API Spotify, fiabilité du matching audio...) plutôt que de les esquiver
## Méthode de dev — voir DESPOTE_PHASE1.md
Le fichier DESPOTE_PHASE1.md (racine du repo) fait autorité pour la méthode :
rituel des 5 failles en fin d'étape (§8), séquencement des phases, protocole
de tests manuels (§7). CLAUDE.md documente l'état du code ; DESPOTE_PHASE1.md
documente la méthode et l'historique des décisions. En cas de divergence
constatée entre les deux, la signaler plutôt que trancher silencieusement.
 
Dette resolue : electron/db/encryptionKey.ts, getOrCreateEncryptionKey() —
try/catch (panne Credential Manager) codé, rituel des 5 failles passé
(voir DESPOTE_PHASE1.md §5bis, "RÉSOLUE"). Reste ouvert, sciemment reporté :
une clé récupérée avec succès mais fausse ne lève pas la même erreur dédiée
(item 6 du rituel), et le test §7 #12 en conditions réelles non exécuté
(tenté, abandonné — VaultSvc redémarre automatiquement sous Windows).