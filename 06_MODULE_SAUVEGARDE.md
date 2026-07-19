# Module 06 — Sauvegarde / restauration (proposition, recommandée tôt)

> **Statut : ⬜ acté le 18/07/2026** — s'insère entre 01 (dédoublonnage, en cours) et 02 (sync). **Prochain module à coder** dès que 01 est clos par son rituel des 5 failles.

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

*(vide)*
