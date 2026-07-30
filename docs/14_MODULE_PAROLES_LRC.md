# Module 14 — Édition des paroles .lrc

> **Statut : ⬜ Phase 3, documentation seule.** Aucun code écrit.
> **Principe directeur (rappelé) :** le noyau ne contient aucune référence à Spotify. Ce module ne
> lui en ajoute aucune — l'édition de `.lrc` est une fonctionnalité 100 % locale, utilisable sur
> n'importe quel fichier audio de la bibliothèque, importé par n'importe quelle source.

---

## 1. Objectif & périmètre

**Dedans :** un éditeur de paroles `.lrc` — pose de timestamps pendant la lecture, écriture
atomique à côté du fichier audio.

**Dehors :** la récupération automatique de paroles depuis un service externe (LRCLIB) — c'est un
**plugin**, pas le noyau (§4). Le moteur de **lecture** des paroles ne change pas (`src/lib/lrc.ts`,
`PlayerBar`) — repris tel quel, décrit en §2 pour mémoire, pas réécrit.

## 2. Ce qui ne change pas — le moteur de lecture existant

`src/lib/lrc.ts` (`parseLrc`, `activeLyricIndex`) reste identique. Format LRC standard : lignes
`[mm:ss.xx]texte`, un ou plusieurs horodatages par ligne (répétitions), balises de métadonnées
(`[ar:...]`, `[ti:...]`) déjà naturellement ignorées (aucun match sur le motif de temps).
`activeLyricIndex` trouve la dernière ligne dont le timestamp est ≤ au temps de lecture courant. Ce
module 14 n'y touche pas — l'édition consomme et produit ce même format, sans en changer la
grammaire.

## 3. Éditeur — pose de timestamps pendant la lecture

**Vue :** un panneau d'édition (accessible depuis la vue paroles existante, `LyricsPanel.tsx`, sur
un titre local) affichant les lignes de texte brut (une ligne = une future entrée `.lrc`, sans
timestamp au départ pour un fichier neuf, ou les timestamps déjà présents pour un `.lrc` existant à
corriger).

**Pose du timestamp :** pendant que le titre joue (réutilise `usePlayback.ts::currentTime`, déjà
la source de vérité du temps de lecture), un bouton "Marquer" sur la ligne actuellement sélectionnée
lui assigne `[mm:ss.xx]` au temps courant — le geste "tap-to-timestamp" standard des outils de
synchronisation de paroles, rien d'inventé ici. La ligne suivante devient automatiquement la ligne
sélectionnée (pose séquentielle, pas besoin de re-cliquer à chaque ligne).

**Édition texte libre :** avant, pendant ou après la pose des timestamps, le texte de chaque ligne
reste éditable comme un bloc-notes — correction d'une faute de transcription, ajout d'une ligne
oubliée (insère une ligne sans timestamp, à poser ensuite).

## 4. Écriture atomique

Réutilise le pattern déjà en place pour les fichiers audio (`electron/download/atomicMove.ts` :
fichier temporaire + rename, repli copie sur `EXDEV`) — un `.lrc` en cours d'écriture ne doit jamais
laisser un fichier à moitié écrit si l'app se ferme en plein milieu. `tracks.lyrics_path` (colonne
déjà existante, `DESPOTE_PHASE1.md §4`) pointe vers ce fichier une fois créé — aucune nouvelle
colonne nécessaire pour un titre qui n'a pas encore de `.lrc` (`lyrics_path` reste `NULL` jusqu'à
la première sauvegarde).

## 5. Récupération automatique via LRCLIB — plugin, pas noyau

**Vérification des conditions d'utilisation, faite pour ce document (28/07/2026, recherche web) :**
LRCLIB est un service gratuit, sans clé API et sans inscription requise, licence de projet MIT,
publiquement décrit comme "a completely free service for finding and contributing synchronized
lyrics, with an easy-to-use and machine-friendly APIs". Aucune limite de débit imposée par le
serveur à ce jour, mais un en-tête `User-Agent` descriptif (nom d'app, version, lien projet) est
recommandé par convention de la communauté — exactement le même principe déjà appliqué à MusicBrainz
dans ce projet (`EXTERNAL_API_USER_AGENT`, `12_METADONNEES_NOYAU.md`). **Rien d'incompatible
trouvé** avec un usage privé/cercle proche — la question posée ("si incompatibles, dis-le") appelle
donc une réponse négative : LRCLIB ne bloque pas ce module, il est simplement classé plugin par
choix d'architecture, pas par contrainte légale.

**Pourquoi plugin quand même.** Le principe directeur ne dépend pas de la légalité d'une source
donnée — il dépend de la promesse que le noyau fonctionne sans RIEN de configuré ni installé en
plus. Une récupération automatique de paroles est une commodité, pas une fonction requise pour lire
de la musique ou éditer un `.lrc` à la main : elle appartient au point d'extension `LyricsSource`
(`10_ARCHITECTURE_PLUGINS.md §5`), au même titre qu'un futur fournisseur alternatif.

**Ce qui reste noyau malgré la présence d'un tel plugin :** l'éditeur lui-même (§3), le format, et
la lecture. Un utilisateur qui n'installe jamais le plugin LRCLIB édite ses paroles entièrement à la
main — fonctionnalité complète, juste plus lente à démarrer par titre.

## 6. Ce qui reste explicitement exclu, quelle que soit l'évolution future

- **Aucun envoi.** Les `.lrc` restent strictement locaux — écrire vers LRCLIB ("contribuer" des
  paroles, une fonctionnalité que LRCLIB propose côté serveur) n'est PAS repris ici : ce serait une
  forme de partage sortant, à l'opposé de l'invariant "zéro fonctionnalité de partage" du projet.
  Lire depuis LRCLIB (plugin, §5) reste une opération de lecture pure, jamais d'écriture vers eux.
- **Aucun scraping de pages web** (Genius, Musixmatch en HTML) — jamais construit, cf.
  `DESPOTE_PHASE1.md §1` : "les paroles (Musixmatch/Genius) : aucune clé fournie par toi, spotDL
  gère sa propre mécanique" — ce mécanisme, s'il en existe un, voyage avec le plugin de
  téléchargement (`11_PLUGIN_SPOTIFY.md`), jamais avec le noyau.

## 7. 🔐 Pourquoi c'est sûr

- Écriture strictement locale, aucun nouveau canal réseau côté noyau (l'éditeur lui-même ne parle à
  rien d'externe).
- `.lrc` généré ou édité ne contient jamais de métadonnée sensible — texte de paroles et
  timestamps, rien d'autre.
- Le plugin LRCLIB (s'il est construit) suit exactement les mêmes règles que tout plugin réseau :
  domaine déclaré dans son manifeste (`10 §4`), appel uniquement depuis le main process, jamais
  depuis le renderer.

## 8. ⚠️ Pièges

- **Timestamp posé pendant une pause vs pendant la lecture** : `currentTime` reste valide dans les
  deux cas (`usePlayback.ts` le maintient à jour même en pause) — pas de garde spéciale nécessaire,
  mais à vérifier explicitement en test manuel plutôt que supposé.
- **Édition d'un `.lrc` déjà lié à un fichier en cours de lecture** : sauvegarder ne doit jamais
  interrompre la lecture en cours ni forcer un rechargement du panneau paroles principal tant que
  l'utilisateur n'a pas explicitement validé — cohérent avec l'écriture atomique (le fichier ancien
  reste valide jusqu'au rename final).
- **Lignes dupliquées avec le même timestamp** (l'utilisateur pose deux fois la même marque par
  erreur) : `parseLrc` les trie déjà par temps sans dédupliquer — comportement de lecture inchangé
  (§2), mais l'éditeur devrait signaler visuellement un timestamp en double plutôt que de laisser
  l'utilisateur découvrir le problème en écoutant.

## 9. 🧪 Tests manuels

| # | Test | Attendu |
|---|---|---|
| 1 | Créer un `.lrc` depuis zéro sur un titre qui n'en a pas | Fichier créé à côté de l'audio, `tracks.lyrics_path` mis à jour, lecture immédiate fonctionnelle |
| 2 | Poser un timestamp pendant la lecture, plusieurs lignes de suite | Chaque ligne reçoit le temps courant au moment du clic, sélection avance automatiquement |
| 3 | Éditer le texte d'une ligne déjà timestampée | Timestamp conservé, seul le texte change |
| 4 | Alt+F4 pendant l'écriture du `.lrc` | Le fichier précédent (s'il existait) reste intact, jamais de fichier à moitié écrit |
| 5 | Titre sans plugin LRCLIB installé, tenter une récupération automatique | Option absente ou clairement indiquée comme non disponible, jamais un bouton qui échoue silencieusement |
| 6 | `findstr /s /i "genius\|musixmatch" electron\ src\` hors de `plugins/` | Zéro résultat autre que le commentaire de référence historique déjà présent (`DESPOTE_PHASE1.md`) |

## 10. 🤖 Prompt Sonnet

```
Contexte : Déspote Hi-Fi, lis CLAUDE.md et 14_MODULE_PAROLES_LRC.md (fait
autorité sur le périmètre). Tâche : éditeur de paroles .lrc, noyau.
- UI d'édition dans LyricsPanel.tsx (ou une vue dédiée) : lignes de texte,
  bouton "Marquer" qui assigne le currentTime de usePlayback.ts à la ligne
  sélectionnée, avance automatique.
- Écriture atomique via le pattern de electron/download/atomicMove.ts,
  tracks.lyrics_path mis à jour à la première sauvegarde.
- src/lib/lrc.ts (parseLrc, activeLyricIndex) INCHANGÉ — l'éditeur produit
  du texte compatible avec ce parseur existant, ne le modifie pas.
- Aucune intégration LRCLIB ici (c'est un plugin séparé, cf.
  10_ARCHITECTURE_PLUGINS.md, point d'extension LyricsSource).
Code complet et exécutable, chemins exacts, aucun placeholder.
Termine par le rituel des 5 failles (§8 de DESPOTE_PHASE1.md).
```

## Journal des écarts

- **30/07/2026** — Implémentation du module 14 (noyau, édition de paroles .lrc). Éditeur intégré dans `LyricsPanel.tsx` (mode édition avec liste de lignes éditable, bouton "Marquer" posant le `currentTime` au format `[mm:ss.xx]`, avance automatique à la ligne suivante). Canal IPC `lyrics:save` dans `main.ts` avec écriture atomique via `electron/lib/atomicMove.ts` et mise à jour de `tracks.lyrics_path` si `NULL`. Signalement visuel des timestamps en double (fond ambré + icône `AlertTriangle`). `src/lib/lrc.ts` inchangé. Aucune intégration LRCLIB.
