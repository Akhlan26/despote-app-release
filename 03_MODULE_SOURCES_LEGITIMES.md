# Module 03 — Sources légitimes (SFTP, dossier réseau, second compte)

> **Statut : ⬜ à faire — quatrième dans l'ordre d'exécution** (après 01, 06, 02 — cf. index §C).
> **Cadre acté (index §D) :** "autre compte cloud" = un second compte Spotify de la *même personne* — le système de profils existant couvre déjà ce cas. Fusionner les bibliothèques de deux humains distincts = exclusion actée, hors sujet ici. Les sources de téléchargement type Deezer/Apple Music/etc. = exclusion actée aussi.

---

## 1. Objectif & périmètre

**Dedans :** importer dans la bibliothèque des fichiers audio que tu possèdes déjà ailleurs — serveur SFTP perso, NAS/dossier réseau monté, disque externe. Lecture des tags, copie locale dans l'arborescence `%MUSIC%\Despote\Artiste\Album\`, insertion en DB.

**Dehors :** FTP en clair (voir décision ci-dessous), streaming distant sans copie (lecture directe depuis le NAS — plus tard peut-être, pas maintenant), toute source qui est un service de streaming tiers.

## 2. Décisions techniques

**Deux connecteurs, pas dix :**
1. **Dossier local/réseau monté** (lettre de lecteur, chemin UNC) — le plus simple, couvre le NAS SMB déjà monté par Windows. Zéro credential à gérer côté app : Windows s'en occupe.
2. **SFTP** via `ssh2-sftp-client` (lib mature, maintenue). **Pas de FTP en clair** : credentials et fichiers transitant sans chiffrement sur le réseau, en 2026, non. Si un jour un vieux NAS ne parle que FTP, la réponse est "monte-le en lecteur réseau", pas "ajoutons du FTP".

**Lecture des tags :** `music-metadata` (Node, mature — cohérent avec ta contrainte de réutiliser l'existant plutôt que réécrire du parsing). Extraction : titre, artiste, album, durée, et **ISRC si présent** (stocké dans `spotify_metadata_json` ou champ dédié — il resservira au module 05).

**Copie locale, pas référence in-place :** un fichier importé est *copié* dans l'arborescence Déspote via le pattern `atomicMove.ts` existant (staging + rename, repli copie sur `EXDEV` — exactement le cas d'un transfert inter-volumes). Référencer des fichiers restés sur le NAS = pistes 👻 dès que le NAS dort ; on garde ça pour une éventuelle itération "streaming distant", pas pour le MVP du module.

**Dédoublonnage à l'entrée :** chaque fichier candidat passe par le moteur du module 01 contre la bibliothèque existante *avant* insertion. Match fort → proposé en file de revue (jamais d'écrasement silencieux) ; pas de match → import direct.

**Nouvelle table (migration v3) :**

```sql
sources(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL CHECK (type IN ('folder','sftp')),
  label TEXT NOT NULL,
  config_json TEXT NOT NULL,        -- chemin, host, port, username, remote_path
                                    -- JAMAIS de mot de passe/clé ici
  host_key_fingerprint TEXT,        -- SFTP : empreinte épinglée (TOFU)
  last_scan_at TEXT
)
```

## 3. 🔐 Pourquoi c'est sûr — le chapitre qui compte

**Nouveaux secrets = mêmes règles que le refresh token.** Le mot de passe SFTP (ou la passphrase de clé privée) va dans `@napi-rs/keyring` (Credential Manager), une entrée par source (`despote-source-{id}`), **jamais** dans `sources.config_json`, jamais dans un log, jamais transmis au renderer. Le renderer envoie le mot de passe une fois à la création de la source via IPC, le main le range au trousseau et ne le ressort que pour ouvrir la connexion.

**Vérification de la clé d'hôte SFTP — TOFU épinglé.** Première connexion : empreinte affichée à l'utilisateur, validée, stockée dans `host_key_fingerprint`. Connexions suivantes : empreinte différente → **refus dur + alerte explicite** ("la clé du serveur a changé — soit tu as réinstallé ton NAS, soit quelqu'un se fait passer pour lui"), jamais de reconnexion silencieuse. C'est la seule vraie protection MITM du module ; sans elle, le chiffrement SSH protège contre personne d'intéressant.

**Chemins :** les chemins distants viennent de `config_json` (créé par l'utilisateur), les chemins locaux d'écriture sont *construits* par le main (sanitisation des noms artiste/album/titre déjà en place pour spotDL — réutiliser la même fonction, un seul endroit qui neutralise `..`, caractères réservés Windows, etc.). Le renderer ne fournit jamais un chemin d'écriture.

## 4. ⚠️ Pièges

- **`ssh2-sftp-client` accepte par défaut n'importe quelle clé d'hôte.** Le TOFU doit être codé explicitement (`algorithms`/callback de vérification) — c'est le genre de défaut permissif qu'un "ça marche" masque parfaitement. Point de vigilance n°1 du rituel des 5 failles.
- **Tags pourris ou absents** : fichiers sans tag → import dans `Artiste inconnu/Album inconnu` + drapeau UI "à corriger", pas de crash, pas de skip silencieux.
- **Gros volumes** : scan de 10 000 fichiers sur NAS = long. Scan asynchrone avec progression (le pattern queue/statut de `download_queue` existe déjà — s'en inspirer, pas le dupliquer).
- **Interruption en plein transfert** : staging + rename atomique garantit zéro fichier partiel dans la bibliothèque (test 7 de Phase 1, même logique).
- **Collision de chemin local** : deux fichiers différents produisant `Artiste/Album/Titre.mp3` identique → suffixe ` (2)` déterministe, jamais d'écrasement.

## 5. 🧪 Tests manuels

| # | Test | Attendu |
|---|---|---|
| 1 | Créer une source SFTP, mauvais mot de passe | Erreur propre, zéro credential dans les logs (`findstr /s /i "password" %APPDATA%\...\logs\*` → rien) |
| 2 | Changer la clé d'hôte du serveur (régénérer les host keys), reconnecter | Refus dur + message explicite, aucune connexion établie |
| 3 | `sources.config_json` inspecté via l'app (DB déchiffrée) | Host/port/user visibles, **aucun** mot de passe |
| 4 | Credential Manager Windows | Une entrée `despote-source-{id}` par source SFTP, illisible en clair |
| 5 | Import 500 fichiers dont 20 sans tags | 480 rangés, 20 en "Artiste inconnu" flaggés, zéro crash |
| 6 | Couper le réseau en plein transfert SFTP, relancer | Zéro fichier partiel dans la bibliothèque, reprise propre |
| 7 | Importer un fichier déjà présent (même titre/artiste/durée) | Passe par la file de revue du module 01, pas d'insertion silencieuse |
| 8 | Fichier nommé `..\..\evil.mp3` dans les tags/nom distant | Chemin local neutralisé, fichier rangé dans l'arborescence, jamais au-dessus |

## 6. 🤖 Prompt Sonnet

```
Contexte : Déspote Hi-Fi, lis CLAUDE.md et 03_MODULE_SOURCES_LEGITIMES.md
(autorité sur le périmètre). Implémente les sources d'import légitimes :
- Migration v3 : table sources (schéma exact du doc, jamais de secret dedans).
- Connecteur dossier local/réseau + connecteur SFTP (ssh2-sftp-client) avec
  vérification de clé d'hôte TOFU épinglée dans host_key_fingerprint,
  refus dur si changement. Le mode par défaut de la lib accepte tout :
  code la vérification explicitement.
- Credentials SFTP dans @napi-rs/keyring (entrée despote-source-{id}),
  jamais en DB, jamais en log, jamais vers le renderer.
- Lecture des tags via music-metadata (ISRC conservé si présent), copie
  locale via le pattern atomicMove existant, sanitisation de chemin par la
  fonction existante (un seul point de vérité), suffixe (2) si collision.
- Chaque candidat passe par le moteur dedupEngine du module 01 avant
  insertion ; match fort → file de revue, jamais d'auto-merge.
- Scan asynchrone avec progression, pas de FTP en clair.
Code complet, chemins exacts, aucun placeholder.
Termine par le rituel des 5 failles (§8 de DESPOTE_PHASE1.md).
```

## Journal des écarts

*(vide)*
