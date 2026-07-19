# Module 01 — Dédoublonnage fuzzy-match

> **Statut : 🟢 implémentation terminée** (18/07/2026) — moteur, migration, fusion transactionnelle, IPC, UI de revue livrés et build/typecheck verts. **Reste les gates de clôture** : audits opti + sécu, rituel des 5 failles (§8 de `DESPOTE_PHASE1.md`), tests manuels §5. Ce doc cadre la cible ; si du code diverge, `CLAUDE.md` gagne sur l'état, ce doc gagne sur la cible, et l'écart est noté au Journal en bas.
> Principe non négociable (déjà posé dans `CLAUDE.md`/`DESPOTE_PHASE1.md`) : **jamais de fusion automatique, toujours validation manuelle.**

---

## 1. Objectif & périmètre

**Dedans :** détecter les paires de titres probablement identiques dans la bibliothèque locale via signal texte (titre + artiste + durée), les présenter en file de revue, fusionner sur validation explicite, mémoriser les refus pour ne jamais re-proposer la même paire.

**Dehors (non-buts) :**
- Empreinte audio (Chromaprint/AcoustID) — écartée au départ : inutilisable sur les morceaux Spotify pas encore téléchargés. Reste une option future si le fuzzy-match déçoit en usage réel.
- Auto-merge, même à score 1.0. Deux `spotify_id` distincts peuvent être le même enregistrement (single vs album) — c'est à l'humain de trancher.
- Dédup inter-profils. Chaque profil a sa DB, ça reste comme ça.

## 2. Décisions techniques

**Moteur de score — zéro dépendance.** Implémentation maison (~60 lignes, `electron/library/dedupEngine.ts`), testable unitairement :
- Normalisation : Unicode NFKC → minuscules → retrait des diacritiques *pour le matching seulement* (jamais pour l'affichage) → retrait des suffixes parenthésés/crochetés courants (`(Remastered.*)`, `(feat. .*)`, `[Live.*]`, `- Radio Edit`, etc.) via une liste de motifs explicite et versionnée dans le code, pas une regex magique.
- Similarité : Jaro-Winkler sur titre normalisé et artiste normalisé + comparaison de durée.
- Score pondéré : `0.5 × sim(titre) + 0.3 × sim(artiste) + 0.2 × simDurée` où `simDurée = max(0, 1 − |Δs| / 6)` (au-delà de 6 s d'écart, la durée ne plaide plus).
- Seuils : `≥ 0.92` → "doublon très probable" ; `0.80–0.92` → "à vérifier" ; `< 0.80` → ignoré. Seuils constantes nommées, ajustables après usage réel.

**Anti-O(n²) — blocking.** On ne compare pas tout contre tout : bucket par durée arrondie à 5 s (`floor(duration/5)`), chaque piste comparée à son bucket ± 1 voisin. À 10 000 pistes ça reste instantané en main process ; pas de worker thread tant que ce n'est pas mesuré nécessaire.

**Nouvelle table (la seule) :**

```sql
dedup_dismissals(
  track_a INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  track_b INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  dismissed_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (track_a, track_b),
  CHECK (track_a < track_b)   -- paire ordonnée, une seule ligne par paire
)
```

**Sémantique de fusion (transaction unique) :**
1. L'utilisateur choisit le survivant (A) et l'absorbé (B).
2. `playlist_tracks` : réassigner B→A ; si conflit `UNIQUE(playlist_id, track_id)` (les deux dans la même playlist), garder la position la plus basse, supprimer l'autre ligne.
3. `liked_tracks` : réassigner si B liké et pas A ; sinon supprimer la ligne de B.
4. Champs de A enrichis depuis B seulement s'ils sont NULL chez A (`lyrics_path`, `spotify_metadata_json`).
5. Fichier de B : proposition à l'utilisateur — **corbeille via `shell.trashItem()`** (récupérable) ou conserver orphelin. Jamais `fs.unlink` direct.
6. `DELETE` de la ligne B. Tout dans `db.transaction(...)` — un crash au milieu ne laisse rien de bancal.

**UI :** file de revue paire par paire, titres *bruts* affichés côte à côte (pas les versions normalisées — sinon les faux positifs Live/Remaster deviennent invisibles), pré-écoute 30 s de chaque fichier via le protocole `despote-media://` existant, trois boutons : *Fusionner A←B*, *Fusionner B←A*, *Pas un doublon* (→ `dedup_dismissals`).

## 3. 🔐 Pourquoi c'est sûr

- Aucune surface réseau : tout est local, aucun nouveau canal IPC exposant autre chose que des `id` numériques et des choix énumérés (`keep: 'a' | 'b'`, `file: 'trash' | 'keep'`). Pas de chemin de fichier accepté depuis le renderer.
- Suppression = corbeille système, réversible. La seule opération destructrice irréversible (DELETE de ligne) est transactionnelle et précédée d'une validation humaine.
- La table `dedup_dismissals` vit dans la DB SQLCipher comme le reste — rien de nouveau à protéger.

## 4. ⚠️ Pièges

- **Le retrait des parenthèses crée des faux positifs** (Live vs studio ont le même titre normalisé). C'est voulu — ils atterrissent en zone "à vérifier" et l'UI montre les titres bruts. Ne pas "corriger" en gardant les parenthèses : on raterait les vrais doublons Remastered.
- **Artistes multiples / ordre des feat.** : normaliser en découpant sur `,`, `&`, `feat.`, trier les tokens avant comparaison.
- **Même titre, même artiste, même durée, albums différents** = souvent le même enregistrement (single + album). Score haut, c'est correct — mais l'UI doit afficher l'album de chaque côté pour que l'humain décide.
- **Ne pas re-proposer une paire fusionnée** : après fusion, B n'existe plus, le problème disparaît tout seul. Les *dismissals*, eux, doivent survivre — d'où la table, pas un state React.

## 5. 🧪 Tests manuels

| # | Test | Attendu |
|---|---|---|
| 1 | Injecter 3 vrais doublons connus (retag manuel d'un fichier) + 2 faux amis (Live vs studio) | Les 3 vrais ≥ 0.92 ; les 2 faux en zone 0.80–0.92, jamais fusionnés seuls |
| 2 | "Pas un doublon" puis relancer l'analyse | La paire ne réapparaît pas (vérifier `dedup_dismissals` peuplée via l'app) |
| 3 | Fusionner une paire présente dans une même playlist | Une seule occurrence dans la playlist, position conservée, zéro doublon |
| 4 | Alt+F4 pendant une fusion (breakpoint ou gros lot) | Au redémarrage : soit fusion complète, soit rien — jamais un état intermédiaire |
| 5 | Fusion avec "mettre le fichier à la corbeille" | Fichier dans la corbeille Windows, restaurable, pas supprimé définitivement |
| 6 | Bibliothèque 5 000+ pistes | Analyse < 2 s, UI fluide |
| 7 | Fusionner un doublon, puis relancer "Importer playlists + titres likés" | Le titre absorbé ne réapparaît PAS (pierre tombale `merged_spotify_ids`) |
| 8 | Fusionner un doublon qui était en file de téléchargement | Compteur "En attente" (Réglages) décrémenté, job retiré de `download_queue` |

## 6. 🤖 Prompt Sonnet

```
Contexte : projet Déspote Hi-Fi, lis CLAUDE.md et 01_MODULE_DEDOUBLONNAGE.md
(section Décisions techniques — elle fait autorité sur le périmètre).
Tâche : implémente le moteur de dédoublonnage fuzzy-match.
- electron/library/dedupEngine.ts : normalisation NFKC + retrait diacritiques +
  motifs parenthésés versionnés, Jaro-Winkler maison (zéro dépendance),
  score pondéré 0.5/0.3/0.2, blocking par bucket de durée 5s ±1.
- Migration : table dedup_dismissals exactement comme spécifiée dans le doc.
- Fusion transactionnelle dans electron/library/tracks.ts (réassignation
  playlist_tracks avec gestion du conflit UNIQUE, liked_tracks, enrichissement
  NULL-only, shell.trashItem optionnel, DELETE final).
- IPC : canaux allowlistés n'acceptant que des id numériques et des enums.
- UI : file de revue avec titres bruts, albums visibles, pré-écoute via
  despote-media://, trois actions.
Code complet et exécutable, chemins exacts, aucun placeholder.
Termine par le rituel des 5 failles (§8 de DESPOTE_PHASE1.md).
```

## 7. Extension relink des fichiers 👻 — ❌ SORTIE DU PÉRIMÈTRE (18/07/2026)

Idée : réutiliser le moteur de score pour réparer les pistes dont le fichier a été renommé/déplacé hors de l'app (test #10 de `CLAUDE.md`) — re-scanner `%MUSIC%\Despote`, matcher les fichiers orphelins contre les métadonnées des pistes fantômes, proposer le re-lien (validation manuelle).

**Retirée du module 01.** Le doc supposait un « coût marginal une fois le moteur écrit » : vrai pour le *scoring* (déjà là, gratuit), **faux pour le reste**. Il n'existe aujourd'hui **aucune détection de fichier manquant** (vérifié : aucun `existsSync`/`fs.access` sur `tracks.file_path`, aucun scan local). L'extension = scoring gratuit **+ une mini-feature entière** : scan du dossier, détection des fantômes, lecture des tags des orphelins, IPC de re-lien, UI dédiée. Ça mérite son propre cadrage, pas un bâclage en fin de session sous prétexte du moteur partagé.

→ Déplacée au **backlog de l'index** (`00_PHASE2_INDEX.md` §E) pour planification propre.

## Journal des écarts

**18/07/2026 — session d'implémentation (moteur → UI)**

- **Blocking « +1 en avant » au lieu de « ±1 voisin ».** `findDuplicateCandidates` (dedupEngine.ts) ne compare chaque bucket qu'à `[k, k+1]`, pas `[k-1, k, k+1]` : couverture identique (la paire k-1↔k est vue en traitant k-1), moins de comparaisons redondantes. Plafond réel marqué d'un commentaire `ponytail:` dans le code (deux doublons dont les durées straddlent >5 s peuvent être ratés — à cet écart le terme de durée vaut déjà ~0).
- **Fichier `electron/library/dedup.ts` créé** (non prévu par §6, qui ne nommait que `tracks.ts`). La fusion transactionnelle est bien dans `tracks.ts` comme prescrit (voisine de `deleteTrack`, mêmes gardes) ; mais `findDuplicates`/`dismissPair` n'avaient pas de maison → nouveau module dédié plutôt que gonfler `tracks.ts`.
- **`filePath` ajouté à `DedupSide`.** Nécessaire à la pré-écoute 30 s. C'est un chemin *renvoyé* pour lecture (comme `LibraryTrack.filePath` de `getTracks`), **jamais accepté** du renderer (ce que §3 interdit), et re-validé `isWithinRoot` par le protocole `despote-media` à chaque requête. §3 reste respecté.
- **Couverture de test.** Le moteur *pur* a son self-check runnable (`electron/library/dedupEngine.test.ts`, `node` natif TS ≥ 23, zéro framework). La fusion `mergeTracks` n'a **pas** de test node (elle importe `electron`, non atteignable hors Electron) → couverte par les tests manuels §5 (#3/#4/#5) + le webapp-testing de fin de module.
- **Extension §7 (relink) sortie du périmètre** → backlog index §E (cf. §7 ci-dessus).

**18/07/2026 — 2e session (retours d'usage réel)**

- **Pierre tombale `merged_spotify_ids`** (nouvelle table, schema.ts). Sans elle, un doublon fusionné réapparaissait au ré-import Spotify (`upsertTrack` réinsère par `spotify_id`). Alimentée par `mergeTracks` (le `spotify_id` du titre absorbé), consultée par `upsertTrack` qui renvoie désormais `null` pour un id tombstoné — l'import saute alors le titre (likés ET playlists). Ajoute le test §5 #7.
- **download_queue à la fusion.** Le retrait du job était déjà fait en base (`mergeTracks`) ; ajout du rafraîchissement du compteur "En attente" côté UI (`handleMerged` → `refreshDownloadStatus`). Test §5 #8.
- **UI passée de la file paire-par-paire à une LISTE** (toutes les paires empilées, gestion rapide). Statut de téléchargement rendu très explicite : badge accent « ✓ Téléchargé » vs grisé « Non téléchargé », + liseré d'accent sur le côté déjà téléchargé (repère visuel pour choisir lequel garder). `ponytail:` pas de virtualisation (listes de doublons petites en pratique) — à ajouter si mesuré nécessaire.
- **Menu Doublons déplacé de la sidebar vers Réglages** (bouton « Gérer les doublons »). Reste un `viewMode` à part entière ; l'item Réglages de la sidebar s'allume aussi en vue Doublons.
- **Rendu vérifié** en Chromium headless (le sandbox agent ne peut pas lancer Electron GUI — `ELECTRON_RUN_AS_NODE=1` forcé) : parcours profil → Réglages → liste → dismiss, 0 erreur. Schéma validé via `node:sqlite`.

**18/07/2026 — 3e session (interaction)**

- **La tuile ELLE-MÊME déclenche la fusion** (garder cette version) sur **double-clic**, plus de boutons « Garder A/B ». `role=button` + aria-label + clavier (Entrée/Espace) ; le bouton de pré-écoute interne fait `stopPropagation` sur simple ET double clic. Boutons retour ajoutés (Doublons → Réglages ; playlist → grille des playlists, sauf Titres likés).
- **Garde-fou anti-fusion accidentelle : double-clic** (choisi par l'utilisateur). La fusion étant destructrice ET permanente (pierre tombale : le titre absorbé ne revient pas au ré-import), le simple clic ne fait rien — il faut un double-clic délibéré. Le fichier part de toute façon à la corbeille (récupérable) ; la ligne DB + le tombstone, non.
