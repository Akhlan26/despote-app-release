---
description: Gate sécurité — /security-review ciblé Déspote Hi-Fi (secrets, OAuth, IPC, storage, BYOC)
---

/security-review
Contexte : app Electron Déspote Hi-Fi, usage perso/cercle proche. Cf. invariants
de CLAUDE.md et docs/DESPOTE_PHASE1.md §1–§3 + §5.3bis (BYOC). Focalise sur :
- aucune clé API (Spotify/Genius/Musixmatch) dans le bundle renderer
- OAuth : refresh token uniquement, chiffré au repos ; jamais de mot de passe
- Client ID en clair = intentionnel (PKCE public, cf. BYOC) — ne pas le flaguer
- IPC : contextBridge + ipcMain, contextIsolation:true, nodeIntegration:false
- appels API externes only depuis le main process
- pas de secret en clair dans logs (%APPDATA%) ni dans despote.db
Pour chaque risque : gravité + vérif manuelle. Ne PAS ré-signaler les points
déjà documentés comme "résolus" ou "intentionnels" dans CLAUDE.md / docs/DESPOTE_PHASE1.md.

Scope : $ARGUMENTS (un module/dossier — pas tout le repo par défaut).
