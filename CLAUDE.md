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

## Ce qui est attendu en retour
- Architecture technique (schéma des modules : UI / lecteur / import / base de données / téléchargement)
- Plan de développement séquencé par phase (MVP d'abord)
- Code du MVP, phase par phase, avec instructions d'installation Windows claires
- Identification explicite des points bloquants ou incertains (limites API Spotify, fiabilité du matching audio...) plutôt que de les esquiver
