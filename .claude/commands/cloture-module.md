---
description: Séquence de clôture d'un module Phase 2 (audit ciblé → rituel des 5 failles → tests manuels du module)
---

Clôture du module Phase 2 : $ARGUMENTS

Exécute la séquence de fin de module dans cet ordre (cf. docs/DESPOTE_PHASE1.md §10).
Reste scopé au SEUL module concerné, jamais repo-wide.

1. **Audit ciblé** selon le type de changement (table "Décision par type" de
   docs/DESPOTE_PHASE1.md §10) :
   - touche auth / OAuth / tokens / IPC / preload / storage / BYOC → `/security-gate` d'abord
   - feature multi-fichiers → `/code-review-gate` sur le dossier du module
   - flow fonctionnel réel → `/e2e-electron`
   Corriger ce qui remonte avant de continuer.

2. **Rituel des 5 failles** (docs/DESPOTE_PHASE1.md §8) — gate humain final, non délégable :

   > Liste-moi 5 façons de casser ou de faire fuiter des données dans ce que tu
   > viens de coder, classées par gravité. Pour chacune : comment je la vérifie
   > manuellement en moins de 2 minutes, sans lire le code. Si tu n'en trouves pas
   > 5, cherche mieux — "y'en a pas" n'est pas une réponse.

3. **Tests manuels du module** : rappeler à l'utilisateur d'exécuter la section
   🧪 Tests manuels du doc du module concerné (`docs/0X_MODULE_*.md`) — non négociables,
   exécutés à la main. Règle d'or : on ne clôt pas le module tant qu'ils ne passent pas.
