# Module 06 — Sauvegarde / restauration (proposition, recommandée tôt)

> **Statut : ✅ Clôturé le 21/07/2026** — s'insère entre 01 (dédoublonnage, clôturé) et 02 (sync). Audits ciblés (`/security-gate` + `/code-review-gate`) + rituel des 5 failles faits, voir Journal des écarts. **Tests manuels §6 explicitement reportés en fin de projet (décision utilisateur du 21/07/2026)** — pas encore exécutés en conditions réelles, à faire avant toute distribution.

---

## 1. Le problème, sans enrobage

L'architecture actuelle est solide contre la lecture hors session (DPAPI via Credential Manager). Son revers exact : **la clé SQLCipher est prisonnière de la session Windows**. Réinstallation, profil Windows corrompu, changement de machine, entrée keyring effacée → la DB devient un fichier `SQLITE_NOTADB` définitif. Les fichiers audio survivent ; les playlists, likes, historique d'import, dismissals de dédup — tout ce qui fait la *bibliothèque* — meurent. Le message d'erreur honnête de §5bis item 6 mentionne la piste "fichier endommagé" ; il n'existe aujourd'hui **aucune sauvegarde vers laquelle se tourner**. Chaque module suivant (02, 03, 05) enrichit cette DB et alourdit la perte potentielle.

## 2. Décision de conception — export JSON sans secret, pas d'escrow de clé

Deux approches possibles, une seule retenue :

- ❌ **Sauvegarder la clé SQLCipher** (export protégé par passphrase, Argon2id + AES-GCM) : techniquement propre, mais introduit un second chemin d'accès à *tout*, une passphrase humaine à gérer, et une surface de fausse manip. Complexité disproportionnée pour un usage perso.
- ✅ **Export du contenu, sans aucun secret.** Un JSON versionné contenant : artistes, albums, pistes (métadonnées + `file_path` + `spotify_id`), playlists + ordres, likes, `dedup_dismissals`, `app_state` (le `spotify_client_id` est public par conception — il y va), **et rien de `oauth_tokens`, jamais**. La restauration = réimporter le JSON dans une DB neuve + re-relier les fichiers par chemin + se reconnecter à Spotify (2 minutes, PKCE). Le fichier ne contient aucun secret → stockable n'importe où (NAS, cloud perso) sans réflexion cryptographique.

C'est la version qui supprime le pire scénario avec le moins de code et zéro nouveau secret. L'escrow de clé reste au backlog si un jour le JSON devient insuffisant (il ne couvre pas, par exemple, une future table volumineuse — on n'en a pas).

## 3. Décisions techniques

- **Format** : `despote-backup-v1.json` — champ `schema_version` (aligné sur `PRAGMA user_version`), `exported_at`, puis les collections. La restauration refuse un `schema_version` supérieur au sien ("mets l'app à jour d'abord"). Un `schema_version` inférieur s'importe directement : les migrations prévues (02, 04) ne font qu'*ajouter* des colonnes, les champs absents du JSON prennent donc leurs valeurs par défaut (`snapshot_id` NULL, `removed_from_source` 0...). Correction au passage, rendue nécessaire par l'insertion de 06 avant 02 : à la construction de ce module, la chaîne de migrations n'existera pas encore — la compat avant repose sur cette règle de défauts, pas sur une migration du JSON. **Règle pour l'avenir :** le jour où une migration *transforme* des données au lieu d'en ajouter, le chemin de restauration doit gagner une étape d'upgrade du JSON — à noter dans la migration concernée au moment où elle s'écrit, pas à découvrir en restaurant.
- **Écriture atomique** : fichier temporaire + rename (pattern `atomicMove`), dans `%MUSIC%\Despote\.backups\` par défaut (à côté des fichiers audio → un backup du dossier Musique embarque tout), destination personnalisable.
- **Automatique** : au lancement, si le dernier backup date de > 7 jours → backup silencieux, rotation sur 8 fichiers (≈ 2 mois). Manuel : bouton "Sauvegarder maintenant" + "Restaurer depuis un fichier".
- **Restauration** : uniquement sur profil vierge ou après confirmation explicite d'écrasement ("ta bibliothèque actuelle sera remplacée — pas fusionnée"). La fusion backup+existant est un problème de dédup déguisé : hors périmètre v1, le dire dans l'UI plutôt que le bricoler.
- **Re-liaison des fichiers** : par `file_path` d'abord ; les absents passent en 👻 missing (mécanisme existant) — et le relink fuzzy proposé au module 01 §7 devient leur filet de rattrapage naturel.

## 4. 🔐 Pourquoi c'est sûr

- **Zéro secret exporté, par construction** : la requête d'export ne touche pas `oauth_tokens`. Testable en 10 secondes (test 1) et verrouillable dans `audit.ps1`.
- Le backup en clair est un choix éclairé : il ne contient que ce qu'un attaquant lisant ton écran verrait déjà (ta bibliothèque). Le seul actif sensible (token) reste exclusivement dans la DB chiffrée + Credential Manager.
- La restauration ne contourne rien : elle repasse par la création normale de profil (nouvelle clé keyring, nouvelle DB chiffrée) puis remplit — le chemin d'activation durci en §5bis sert tel quel.

## 5. ⚠️ Pièges

- **Un backup silencieux qui échoue en silence = pire que pas de backup** (fausse assurance). Échec → notification visible + statut dans les réglages ("dernière sauvegarde réussie : {date}").
- **Ne pas backuper en plein import/fusion** : prendre le snapshot dans une transaction de lecture, ou différer si une écriture lourde est en cours.
- **JSON de 20 Mo** : sérialiser en streaming si la bibliothèque grossit — mais ne pas optimiser avant d'avoir mesuré (10 000 pistes ≈ quelques Mo, ça tient en mémoire).
- **`spotify_metadata_json` imbriqué** : c'est déjà du JSON en string — l'embarquer tel quel (string), pas le re-parser, sinon double échappement garanti.

## 6. 🧪 Tests manuels

| # | Test | Attendu |
|---|---|---|
| 1 | `findstr /i "refresh_token" despote-backup-v1.json` | **Zéro résultat** — le test le plus important du module |
| 2 | Backup → créer un profil neuf (simule la machine morte) → restaurer | Playlists, likes, dismissals identiques ; pistes reliées ; Spotify demande une reconnexion — c'est tout |
| 3 | Restaurer sur un profil non vide | Avertissement d'écrasement explicite, rien sans confirmation |
| 4 | Backup avec `schema_version` supérieur (éditer le JSON à la main) | Refus propre "mets l'app à jour", zéro crash |
| 5 | Corrompre le JSON (tronquer le fichier) → restaurer | Erreur propre, DB existante intacte |
| 6 | Alt+F4 pendant l'écriture du backup | Le fichier précédent est intact (écriture atomique), pas de backup à moitié écrit dans la rotation |
| 7 | Laisser tourner 8 semaines (ou tricher sur les dates) | Rotation à 8 fichiers, les plus vieux partent |

## 7. 🤖 Prompt Sonnet

```
Contexte : Déspote Hi-Fi, lis CLAUDE.md et 06_MODULE_SAUVEGARDE.md.
Tâche : sauvegarde/restauration par export JSON sans secret.
- electron/backup/export.ts : despote-backup-v1.json (schema_version =
  PRAGMA user_version, exported_at, artistes/albums/pistes/playlists/likes/
  dedup_dismissals/app_state). INTERDIT : toute lecture de oauth_tokens
  dans ce chemin de code. spotify_metadata_json embarqué en string tel quel.
- Écriture atomique (temp + rename) dans %MUSIC%\Despote\.backups,
  rotation 8 fichiers, auto si dernier > 7 jours, échec = notification
  visible + statut en réglages.
- electron/backup/restore.ts : refus si schema_version > courant ; inférieur
  ou égal = import direct, champs absents du JSON → valeurs par défaut du
  schéma courant ; restauration sur profil vierge ou après confirmation
  d'écrasement ; re-liaison par file_path, absents → statut missing existant.
- UI réglages : sauvegarder maintenant, restaurer, dernière date, destination.
Code complet, chemins exacts, aucun placeholder.
Termine par le rituel des 5 failles (§8 de DESPOTE_PHASE1.md).
```

## Journal des écarts

- **21/07/2026 — Implémentation initiale** (`electron/backup/{export,restore,backupErrors}.ts`, canaux IPC `backup:*`, section 07 des Réglages). Écarts constatés par rapport à ce doc au moment d'écrire le code :
  - **Chemin de destination** : §3 disait `%MUSIC%\Despote\.backups\` — ce dossier n'existe pas, le vrai dossier racine (déjà utilisé par le module téléchargement, `downloadManager.ts::getMusicRoot()`) est `%MUSIC%\Despote Hi-Fi[\<profil>]`. Implémenté : `getMusicRoot() + '.backups'`. L'intention du doc (à côté des fichiers audio) est préservée, seul le nom littéral était obsolète.
  - **`schema_version`** : §3 l'alignait sur `PRAGMA user_version`, qui n'existe nulle part dans le code (confirmé par grep) — c'est une introduction prévue par le module 02, pas encore construit. Implémenté à la place : une constante `SCHEMA_VERSION = 1` dans `export.ts`, sans toucher au pragma. Le jour où 02 introduit `PRAGMA user_version`, réconcilier les deux.
  - **"👻 missing (mécanisme existant)"** (§3, re-liaison des fichiers) : ce mécanisme n'existe PAS aujourd'hui — confirmé par grep (`missing`/`existsSync`) sur `src/` et `electron/`, et contredit par `00_PHASE2_INDEX.md §E` ("aucune vérif d'existence de `file_path` n'existe aujourd'hui"). La restauration écrit donc `file_path` tel quel sans statut dédié ; un fichier absent après restauration se comporte comme un fichier absent aujourd'hui (pas de régression, mais pas le filet de rattrapage que §3 laissait supposer). Le vrai filet reste le backlog "Relink des fichiers fantômes" (`00_PHASE2_INDEX.md §E`).
  - **`app_state` exporté en allowlist, pas en vrac** : §3 ne détaillait que `spotify_client_id` comme raison d'inclure `app_state`. En pratique cette table mélange aussi des réglages purement locaux à la machine (`youtubeCookiesBrowser`, `spotdl_ffmpeg_ready`) qui casseraient une restauration sur un autre poste (cf. l'incident Opera GX du 19/07/2026 — un réglage qui ne correspond à rien sur la machine cible tue 100% des téléchargements). Exportés : `spotify_client_id`, `theme`, `playback` seulement.
  - **Échec silencieux → notification** (§5) : implémenté via `Notification` d'Electron (native OS, zéro dépendance ajoutée), déclenchée uniquement pour l'échec du backup AUTOMATIQUE (silencieux par nature). Le statut en Réglages (§05 exigé par le même paragraphe) est la source de vérité affichée à l'écran.
  - **`electron/backup/backupFormat.ts`** (non prévu par le prompt Sonnet §7, qui ne listait que `export.ts`/`restore.ts`) : `SCHEMA_VERSION`, le type `BackupData`, `isBackupData()` et **`applyRestore()`/`isProfileEmpty()`** (la transaction de restauration elle-même) en ont été extraits pour rester un module PUR, sans dépendance `getDb()`/Electron — sinon aucun self-check ne peut s'exécuter (tout ce qui importe `../db/connection` ou `getMusicRoot()` traîne la résolution du module `electron`, absente hors runtime Electron). Même contrainte que `dedupEngine.ts`/`downloadErrors.ts`.
  - **Self-checks** (`backupErrors.test.ts` : classification d'erreurs pur ; `backupFormat.test.ts` : forme + une vraie transaction `applyRestore` sur DB SQLite en mémoire). Piège rencontré : `better-sqlite3-multiple-ciphers` est reconstruit pour l'ABI d'Electron (`electron-rebuild`), pas celui du Node système — `node electron/backup/backupFormat.test.ts` échoue avec `NODE_MODULE_VERSION mismatch`. Lancer via `ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron electron/backup/backupFormat.test.ts` à la place (détail dans l'en-tête du fichier).

### Rituel des 5 failles (21/07/2026) — décisions

1. **Confirmation d'écrasement = `window.confirm()` côté renderer, pas un verrou main process.** Un renderer compromis pourrait passer `confirmOverwrite=true` sans jamais afficher le dialogue. **Décision : accepté tel quel.** Cohérent avec le modèle de menace du projet (accès physique par une personne de confiance relative partageant la session Windows, pas un renderer compromis — même raisonnement que l'anti-brute-force PIN de `profiles:activate`). Le needs-confirmation côté main reste un vrai garde-fou contre le clic accidentel, pas contre un attaquant qui contrôlerait déjà le renderer.
2. **Le backup est en clair par construction.** **Décision : accepté, c'est le design du doc** (§2 — export sans secret, zéro escrow de clé). Pas une fuite nouvelle (les noms de fichiers audio le sont déjà dans le dossier Musique), juste un dump plus commode à exfiltrer qu'un dossier éparpillé — compromis assumé pour éviter une seconde passphrase à gérer.
3. **Aucun identifiant de profil dans le backup, restauration silencieuse sur le mauvais profil actif.** **Décision : corrigé.** `profile_name` ajouté à `BackupData` ; le message de confirmation d'écrasement nomme désormais le profil d'origine s'il diffère du profil actif ("Cette sauvegarde vient du profil « X » — le profil actif est « Y »").
4. **Rotation des sauvegardes best-effort, échecs de suppression avalés en silence.** **Décision : corrigé a minima.** Le comportement (ne jamais faire échouer un backup réussi à cause d'une rotation ratée) est conservé, mais les échecs sont désormais journalisés (`logError`) au lieu de disparaître silencieusement.
5. **Aucun test automatisé de la transaction de restauration (wipe + reinsert).** **Décision : corrigé.** `applyRestore`/`isProfileEmpty` déplacées dans `backupFormat.ts` (module pur) et couvertes par un self-check sur une vraie DB SQLite en mémoire (`backupFormat.test.ts`) : ancienne bibliothèque effacée en cascade, nouvelle bibliothèque correctement liée, clés `app_state` hors export non touchées.

Reste à faire avant clôture : tests manuels §6 (exécution réelle, pas juste la couverture par self-check).

- **21/07/2026 — Clôture.** Décision utilisateur explicite : les tests manuels §6 sont reportés en fin de projet plutôt qu'exécutés module par module, pour ne pas ralentir l'enchaînement des modules Phase 2. Le module est donc clôturé sur la base de : audits ciblés (`/security-gate` + `/code-review-gate`) + rituel des 5 failles + self-checks automatisés, **sans** exécution réelle des tests manuels. Point de vigilance pour la suite : les tests #1 (zéro `refresh_token` dans un vrai export), #2 (cycle complet backup → profil neuf → restore) et #6 (Alt+F4 en plein backup) n'ont jamais tourné en conditions réelles — à faire avant toute distribution à un tiers, pas seulement avant la toute fin du projet si une sauvegarde réelle doit être faite confiance entre-temps.
- **21/07/2026 — Vérification post-clôture.** Re-contrôle du code pour chaque décision "corrigé" du rituel des 5 failles : `profile_name` bien exporté/importé (finding #3), échecs de rotation bien journalisés via `logError` (finding #4), `applyRestore`/`isProfileEmpty` bien couverts par `backupFormat.test.ts` (finding #5) — tous confirmés par lecture de code. Self-checks relancés (`backupErrors.test.ts` via `node`, `backupFormat.test.ts` via `ELECTRON_RUN_AS_NODE=1 electron`) : verts.
  - **Bug trouvé et corrigé** : le message "profil différent" du finding #3 (`restore.ts::runRestore`, code `needs-confirmation`) était du code mort — `App.tsx::handleRestoreBackup` décidait `confirmOverwrite` à partir de `backup:isLibraryEmpty` et affichait un texte générique AVANT même d'appeler `backup:restore`, donc `runRestore` recevait toujours `confirmOverwrite=true` et ne renvoyait jamais son message spécifique. Corrigé : `backup:restore` (main.ts) accepte maintenant un `filePath` optionnel et se rappelle en deux temps (1er appel sans confirmation → message éventuel de `runRestore` → 2e appel confirmé avec le même fichier, sélecteur ouvert une seule fois) ; `backup:isLibraryEmpty` supprimé (devenu inutile, le check vit déjà dans `runRestore`). `typecheck` vert après coup.
