# Audit — continuité du lecteur & flow "Modifier ma clé Spotify" (22/07/2026)

> Pas un module Phase 2 numéroté (01-07) : session ciblée sur un bug de
> continuité de lecture signalé explicitement (voir contexte), pas sur un
> module du planning. Rapport produit selon la même routine de clôture.

## Contexte

Bug signalé : modifier la clé Spotify (Réglages → "Modifier ma clé Spotify")
coupe la lecture en cours ; au retour, remettre Play fait bouger le curseur
mais aucun son ne repart — il faut lancer un autre titre pour que la lecture
reprenne. Classé prioritaire sur toute décision esthétique (vérité
fondamentale : une UI qui ment sur son propre état est un bug critique).

## Périmètre audité

- `src/App.tsx` — montage/démontage de l'arbre principal selon `wizardOpen`,
  élément `<audio>` unique du lecteur.
- `src/hooks/usePlayback.ts` — état `isPlaying`/`currentTime`, `duck()`/
  `unduck()`, effet de changement de piste.
- `src/components/PlayerBar.tsx`, `NowPlayingView.tsx` — cohérence
  play/pause/seek/next/previous, focus des boutons.
- `src/components/DuplicatesView.tsx` — pré-écoute + duck/unduck du lecteur
  principal (zone à risque de désync d'état identifiée dans le brief).
- `src/views/SettingsView.tsx` — boutons connecter/déconnecter Spotify
  (états disabled).
- `.claude/commands/redesign-brutalism.md` — audit du skill/commande sur
  demande explicite.
- `.github/workflows/ci.yml` — vérifié conforme, non modifié.

Hors périmètre (non touché, pas de signal de bug dans cette zone) : downloads,
backup/restore, sources (dossier/SFTP), dédoublonnage (hors pré-écoute),
playlists.

## Problèmes trouvés

### 1. Critique — `<audio>` démonté par le wizard Spotify

`App.tsx` retournait `<OnboardingWizard />` en remplacement complet de
l'arbre (`if (wizardOpen) return (...)`) au lieu de le superposer. L'élément
`<audio ref={playback.audioRef}>` n'existait que dans l'arbre "normal"
(retourné plus bas). Conséquence :

- Ouvrir le wizard démonte le DOM `<audio>` **sans jamais déclencher
  l'événement `pause`** (une destruction de nœud n'émet pas cet événement) —
  donc `isPlaying` reste bloqué à `true` alors que plus rien ne joue.
- Fermer le wizard remonte un `<audio>` neuf, `src` vide : l'effet qui pose
  `audio.src = toFileUrl(...)` dans `usePlayback.ts` ne se redéclenche que
  sur un changement de `currentTrack.id` (deps `[currentTrack?.id]`), jamais
  sur un simple remount du DOM.
- Résultat observable : le curseur de progression reste à la bonne position
  (état React `currentTime` préservé, lui, au niveau du composant `App`
  jamais démonté), Play semble actif, mais rien ne sort — exactement le bug
  signalé.

Vérifié que `duck()`/`unduck()` (pré-écoute doublons) ne souffrent PAS du
même problème : ils s'appuient sur les événements natifs `play`/`pause` du
DOM (`onPlay`/`onPause` sur `<audio>`) pour resynchroniser `isPlaying`, pas
sur un état manuel — donc corrects tant que l'élément reste monté. Ça
confirme que le seul vrai trou est l'unmount du wizard, pas un pattern de
synchronisation défaillant plus largement.

### 2. Mineur — `.claude/commands/redesign-brutalism.md` (hors code produit)

La commande demandait d'appliquer le restyle brutaliste à *tous* les
composants de `src/components/` et `src/screens/` en une passe — `src/screens/`
n'existe même pas dans ce projet (c'est `src/views/`), signe que la commande
n'avait jamais été adaptée à ce dépôt. Aucun garde-fou contre la casse d'état
(unmount de composants avec état vivant type player, focus, disabled réels)
pendant un restyle — exactement le type de risque que le bug n°1 vient de
démontrer concret.

## Correctifs appliqués

- `47ea6be` — `fix: empêche le wizard Spotify de démonter le lecteur audio`.
  `<audio>` est maintenant un frère toujours monté du wizard et de
  l'app-shell (mutuellement exclusifs à l'écran via `.onboarding-overlay`,
  déjà `position: fixed; inset: 0` opaque dans `index.css` — donc aucun
  changement visuel), au lieu d'un enfant de `app-shell` qui disparaissait
  avec lui.

## Modification du skill/commande

`redesign-brutalism.md` (global, `~/.claude/commands/`, hors dépôt donc pas
de commit) durci :
- Périmètre : ne plus jamais balayer "tous les composants" par défaut — se
  scoper au module nommé par l'utilisateur (aligné avec la règle d'économie
  de contexte de `CLAUDE.md`).
- Retiré la référence générique `src/screens/` (le prompt doit vérifier les
  vrais chemins du projet, pas supposer une structure générique).
- Ajouté un ordre de priorité explicite (comportement > sync d'état >
  sécurité visible > clarté > accessibilité > perf visible > style) et des
  garde-fous non négociables : ne jamais démonter un élément stateful
  persistant (player, listeners) comme effet de bord d'un restyle, ne jamais
  laisser un état disabled/loading visuel diverger du réel, préserver le
  retour de focus sur modals/drawers, ne jamais styliser par-dessus un bug
  d'interaction découvert en cours de route sans le signaler d'abord.

## Workflows GitHub

`.github/workflows/ci.yml` déjà conforme au minimum attendu (install,
typecheck, `npm test`, `scanSecrets.mjs`) — non modifié. Il gère déjà
correctement l'ABI native de `better-sqlite3-multiple-ciphers` (rebuild pour
Node pur avant `npm test`, cf. point ci-dessous).

## Points à vérifier manuellement

- **Test manuel du scénario réel** : lancer un titre, ouvrir Réglages →
  "Modifier ma clé Spotify", annuler, vérifier que la lecture continue sans
  coupure et que Play/Pause reste synchrone. Non exécuté ici (pas
  d'environnement Electron interactif dans cette session).
- `npm test` échoue localement sur 2 fichiers (`backupFormat.test.ts`,
  `migrations.test.ts`) avec `ERR_DLOPEN_FAILED` — mismatch d'ABI native
  (`better-sqlite3-multiple-ciphers` compilé pour l'ABI Electron via
  `postinstall`, `node --test` tourne sous l'ABI Node système). Confirmé
  **pré-existant** (même échec sur l'arbre non modifié, avant tout correctif
  de cette session — vérifié via `git stash`). La CI le contourne déjà
  (`npm rebuild better-sqlite3-multiple-ciphers` avant `npm test`, cf.
  `ci.yml` ligne 24). Non corrigé localement pour ne pas casser l'ABI
  Electron dont dépend `npm run dev`. À vérifier : lancer
  `npm rebuild better-sqlite3-multiple-ciphers` puis `npm run postinstall`
  pour retrouver l'ABI Electron après tout `npm test` local.

## Dette restante

- Aucune nouvelle dette identifiée dans le périmètre audité au-delà du point
  ci-dessus (pré-existant, déjà documenté par la CI elle-même).

## État final des checks

- `npm run typecheck` : OK.
- `npm test` : 5/7 OK, 2 échecs pré-existants (ABI native, voir ci-dessus),
  non liés au correctif de cette session.
- `node scripts/scanSecrets.mjs` : OK, rien trouvé.
- Pas de régression de flux évidente identifiée dans le périmètre audité.
