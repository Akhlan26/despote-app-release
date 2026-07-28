# Module 01 — Dédoublonnage fuzzy-match

> **Statut : ✅ clôturé** (20/07/2026) — moteur, migration, fusion transactionnelle, IPC, UI de revue livrés, build/typecheck verts. Gates de clôture passées cette session : `/security-gate` (RAS), `/code-review-gate` (RAS), `/e2e-electron` (4/4, tests §5 #2/#3/#5/#8), rituel des 5 failles (§8 de `DESPOTE_PHASE1.md`, fait). Tests manuels §5 #1/#4/#7 non ré-exécutés explicitement (nécessitent un vrai compte Spotify ou un Alt+F4 minuté, cf. Journal du 26/07/2026) — clôturé sur décision explicite de l'utilisateur plutôt que bloqué en attente. **#6 automatisé et exécuté le 26/07/2026** (`tests/dedupPerf.spec.ts`) — a révélé et corrigé un vrai bug de perf, voir Journal. Ce doc cadre la cible ; si du code diverge, `CLAUDE.md` gagne sur l'état, ce doc gagne sur la cible, et l'écart est noté au Journal en bas.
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

**26/07/2026 — Test manuel #6 automatisé, bug de perf trouvé et corrigé**

- `tests/dedupPerf.spec.ts` (nouveau) : seed de 5000 titres via un nouveau canal de test bulk (`__e2eSeedManyTracks`/`testSeed.ts::seedManyTracks`, une seule transaction — une boucle de `__e2eSeedTrack` aurait été plus lente que la mesure elle-même), puis mesure du temps réel de `findDuplicates()` (aller-retour IPC complet).
- **Premier essai avec des données synthétiques peu réalistes (durées cycliques sur 180 valeurs, titres à suffixe numérique partagé) : 98,6 s.** Corrigé côté données de test (durées aléatoires étalées 60-480 s, titres composés de mots variés) pour représenter une vraie bibliothèque plutôt qu'un cas pathologique — nouveau temps : 4,7 s. Encore au-dessus des 2 s visés : un vrai problème, pas un artefact de test.
- **Bug trouvé et corrigé** : `scorePair()` (dedupEngine.ts) renormalisait titre/artiste de CHAQUE piste à CHAQUE comparaison de paire, au lieu d'une fois par piste — une piste comparée à k voisines de bucket refaisait le même travail k fois. Extrait la formule de score pondéré dans `weightedScore()` (partagée par `scorePair`, toujours testée telle quelle par `dedupEngine.test.ts`, et par `findDuplicateCandidates`, qui précalcule désormais les formes normalisées une seule fois par piste). Comportement identique (`dedupEngine.test.ts` toujours vert, 2 paires détectées), seul le travail redondant a disparu.
- **Résultat final : 1,1 s pour 5000 titres**, sous le seuil de 2 s du doc. Écran Doublons vérifié réactif à l'ouverture (pas de timeout Playwright).

**20/07/2026 — Clôture**

- **Gates passées** : `/security-gate` ciblé (dedupEngine.ts, dedup.ts, tracks.ts::mergeTracks, canaux IPC `dedup:*`, DuplicatesView.tsx) → RAS, ids validés en entier (`assertId`), `fileAction` réduit à un enum sûr par défaut, aucun chemin accepté du renderer. `/code-review-gate` → RAS, self-check `dedupEngine.test.ts` toujours vert, `typecheck` vert. `/e2e-electron` (`tests/dedup.spec.ts`) → 4/4 (tests manuels §5 #2/#3/#5/#8 automatisés). Rituel des 5 failles fait (voir échanges de la session).
- **Fix UI** : `.dedup-keep-hint` (index.css) chevauchait le bouton "Écouter" sur un titre déjà téléchargé (`display: inline-block` sans passage à la ligne). Passé en `display: block; width: fit-content` — retombe proprement sous le bouton, plus de collision visuelle.
- **Retour d'usage réel, PAS un bug dédoublonnage** : un titre signalé comme "disparu" d'une playlist (Night Fever, M83 — *Raconte-moi une histoire*) a été vérifié en base (lecture seule) : correctement lié (position 42/48), aucun tombstone, aucun refus. Cause réelle : le fichier `.mp3` n'existe plus sur disque alors que `tracks.file_path` reste renseigné — un **fichier fantôme** (cf. §7 ci-dessous, extension déjà sortie du périmètre). Confirme que ce backlog reste pertinent.
- **Extension proposée, envoyée au backlog** (pas construite) : regroupement des paires candidates par couple d'albums (cas des remasters où tout un album duplique l'original), avec pochette+détail des deux albums et 3 actions en lot (garder Album A / garder Album B / pas des doublons — garder les deux). Cf. `00_PHASE2_INDEX.md` §E.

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

**19/07/2026 — 4e session (fondu enchaîné pré-écoute / lecteur principal)**

- **Ducking** (`src/hooks/usePlayback.ts` : `duck()`/`unduck()`). Quand une pré-écoute démarre (DuplicatesView, transition "rien ne joue" → "une pré-écoute joue"), le lecteur principal, s'il joue, descend en fondu (~220 ms, boucle `requestAnimationFrame` maison — pas d'équivalent natif, Web Animations API n'anime pas `HTMLMediaElement.volume`) puis se met en pause. À l'arrêt de la pré-écoute (bouton Pause, fin des 30 s, changement de vue via le bouton Retour, fusion/dismiss), le lecteur principal reprend et remonte en fondu vers le volume choisi. Ne se déclenche qu'une fois par session de pré-écoute (passer d'un côté à l'autre pendant qu'une pré-écoute joue déjà ne re-découpe pas).
- **Bug réel trouvé et corrigé pendant la vérification :** race condition entre `duck()` et `unduck()`. Si `unduck()` était appelé avant que le fondu de `duck()` ait fini de descendre à 0 (pré-écoute très brève), le `pause()` différé de l'ancien fondu pouvait se déclencher juste APRÈS le nouveau `play()`, remettant la lecture en pause sans jamais reprendre. Fix : `unduck()` annule tout fondu en attente (`cancelFadeRef`) AVANT de rejouer, pas seulement après (comme le faisait déjà implicitement `duck()` via `fadeVolume`).
- **Limite de vérification (sandbox agent) :** `despote-media://` n'existe que dans Electron (protocole enregistré dans `main.ts` via `protocol.handle`) — injouable dans Chromium seul. Les tentatives de simuler la lecture (patch de `HTMLMediaElement.prototype.play/pause`) se sont heurtées au vrai moteur média de Chromium qui déclenche ses propres erreurs de chargement sur ce protocole inconnu, produisant de faux enchaînements pause/play sans rapport avec le code réel — testé avec `requestAnimationFrame` réel, throttlé en headless, puis avec l'horloge simulée de Playwright (`page.clock`), aucune des deux fiable pour ce protocole. Le fix ci-dessus repose sur la lecture du contrôle de flux (race identifiable à froid), pas sur une reproduction dynamique concluante. **À écouter en conditions réelles** (`npm run dev`) : couper/reprendre plusieurs pré-écoutes rapprochées doit toujours faire reprendre le lecteur principal, jamais le laisser bloqué en pause.
- 🐛 **Régression trouvée et corrigée le jour même, signalée par l'utilisateur en usage réel :** l'ajout du ducking cassait toute la vue Doublons — analyse relancée en boucle, pré-écoute qui ne démarrait jamais (auto-coupée), lecteur principal qui semblait "s'arrêter mais la piste défile encore". Cause unique : `duck`/`unduck` sont des fonctions plates redéfinies à CHAQUE rendu de `usePlayback` (jamais mémoïsées), et `currentTime` s'y met à jour ~4×/s pendant la lecture → App se re-rend ~4×/s → `stopPreview` (un `useCallback` dépendant de `unduck`) devenait instable → `analyze` (dépendant de `stopPreview`) aussi → le `useEffect(() => analyze(), [analyze])` de montage se relançait en boucle. Chaque itération appelait `stopPreview()`, qui coupait la pré-écoute tout juste démarrée et togglait le lecteur principal en rafale. **Fix (racine, pas symptôme) :** `stopPreview`/`analyze` (DuplicatesView.tsx) ne sont plus mémoïsées — elles ne sont jamais passées à un enfant `memo`, seulement appelées en interne, donc `useCallback` n'y servait à rien et créait une dépendance fragile. L'effet de montage passe à `deps: []` (+ `eslint-disable`, même convention déjà utilisée ailleurs dans le repo pour "une seule fois au montage") au lieu de `[analyze]`. Vérifié : 1 seul appel `findDuplicates` même après 8 ticks de lecture simulés, pré-écoute qui reste démarrée.
- 🐛 **2e régression, même jour, signalée après le fix précédent :** `Uncaught IndexSizeError: Failed to set the 'volume' property... (-0.038) is outside the range [0, 1]` à `usePlayback.ts:63`, et symptôme associé — "la lecture en file ne se relance pas [silencieuse], mais la barre de lecture avance [le titre joue quand même, juste au volume 0]". Cause : `fadeVolume` ne bornait `t` qu'en haut (`Math.min(1, ...)`), jamais en bas. Le TOUT PREMIER timestamp reçu par un callback `requestAnimationFrame` peut être légèrement ANTÉRIEUR au `performance.now()` capturé juste avant comme `startTime` (écart horloge de frame / `performance.now()`, réel, pas hypothétique) → `t` négatif → `audio.volume = start + (target-start)*t` sort de `[0,1]` → l'API native lève une exception → **non rattrapée dans une boucle rAF, elle tue le fondu en plein vol** : aucune frame suivante n'est programmée, `onDone` ne se déclenche jamais. Pour le fondu de REMONTÉE (`unduck()`, start=0 → target=volume), ça laisse l'audio en lecture (le temps avance normalement) mais bloqué à volume≈0 pour toujours — exactement le symptôme rapporté. Fix : `t = Math.max(0, Math.min(1, ...))` + le volume assigné lui-même re-borné par sécurité (`Math.max(0, Math.min(1, ...))`, défense en profondeur contre un futur dépassement flottant). Vérifié en reproduisant précisément le déclencheur (1re frame rAF forcée avant le `performance.now()` de départ) : plus d'exception, le volume remonte normalement.

**19/07/2026 — 5e session (`/redesign-brutalism` sur Doublons + Réglages)**

- **Signalement préalable :** les boutons "Corbeille"/"Conserver" (fileAction) "n'avaient pas l'air fonctionnels". Vérifié en direct (Chromium) avant de toucher au code : le toggle EST fonctionnel (état bascule, le choix atteint bien `mergeDuplicate`) — le problème est purement visuel, l'état pressé/non-pressé (deux boutons `aria-pressed` isolés) ne se distinguait pas assez. Pas de fix ponctuel : repris directement dans la passe de redesign ci-dessous plutôt que patché puis aussitôt réécrit.
- **Nouveau composant partagé `.segmented`** (index.css) : contrôle à segments pleins pour tout choix à N options mutuellement exclusives — le segment actif est un bloc plein accent/ink, impossible à confondre avec un bouton ordinaire. Remplace deux usages qui souffraient du même flou : Corbeille/Conserver (DuplicatesView) ET Sombre/Clair (SettingsView, auparavant `.btn-primary` conditionnel).
- **DuplicatesView.tsx :** paires numérotées (`.dedup-row-index`, "01", "02"...) pour le scan rapide, indice "double-clic pour garder" rendu TOUJOURS visible (bloc bordé façon tampon, plus seulement au survol — l'affordance ne doit pas dépendre de la souris), liseré de bord accent renforcé (6px) sur le côté déjà téléchargé, zone "Ce n'est pas un doublon" séparée par une bordure. Comportement inchangé (double-clic = fusion, pré-écoute, retour) — vérifié par test fonctionnel Chromium (9/9).
- **SettingsView.tsx :** sections numérotées (`.settings-section-index`, "01" à "06", cohérent avec `.dedup-row-index` et `.sidebar-section-title`) au lieu de simples `<h2>` ; tous les styles inline (`style={{display:'flex',...}}`) remplacés par des classes (`.settings-row`) ; nuancier d'accent (`.settings-swatch`) avec anneau de sélection qui ne dépend pas de `--accent` (puisque c'est justement lui qui varie). Interface de props inchangée.
- **Portée respectée :** uniquement ces deux vues + les règles CSS associées (`.dedup-*`, `.settings-*`, `.segmented`), aucun autre composant touché, aucun token global `:root` modifié.
- **Vérifié :** typecheck + build verts, 9 assertions fonctionnelles Chromium (navigation, toggle, double-clic, retour), captures d'écran dark ET light (contrastes AA déjà validés par les tokens existants, réutilisés tels quels — aucune nouvelle couleur inventée).
