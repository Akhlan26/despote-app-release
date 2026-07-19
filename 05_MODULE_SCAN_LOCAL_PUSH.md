# Module 05 — Scan local + push métadonnées vers Spotify

> **Statut : ⬜ après Phase 2** (acté : légitime mais nouveau — **premier cas d'écriture vers le compte Spotify**, pas seulement lecture).
> C'est le module qui change le modèle de menace. Il se code en dernier, après que 01 (moteur de matching) et 07 (outillage d'audit) existent.

---

## 1. Objectif & périmètre

**Dedans :** scanner des dossiers musicaux locaux existants (rips CD, vieux achats), matcher chaque fichier contre le catalogue Spotify, et **ajouter** les correspondances validées aux titres likés et/ou à des playlists du compte de l'utilisateur. Import simultané des fichiers dans la bibliothèque Déspote (réutilise le connecteur "dossier" du module 03).

**Dehors — règle dure, pas une préférence :** **add-only.** Aucun retrait de like, aucune suppression de titre de playlist, aucune suppression de playlist, jamais, sous aucune option. Le jour où un "sync bidirectionnel" tente quelqu'un, c'est un nouveau module avec sa propre discussion de périmètre — pas un flag ici.

## 2. Décisions techniques

**Matching local → catalogue, dans cet ordre :**
1. **ISRC d'abord** : si le tag ISRC existe (rips récents, fichiers achetés — `music-metadata` le lit), `GET /v1/search?q=isrc:{code}&type=track` est quasi exact. C'est le chemin fiable, l'utiliser en priorité absolue.
2. **Fuzzy sinon** : recherche `track:{titre} artist:{artiste}` puis scoring des résultats via `dedupEngine` (module 01 — d'où la dépendance) avec la durée du fichier local comme troisième signal.
3. Seuils : score ≥ 0.92 → pré-coché ; 0.80–0.92 → à vérifier ; < 0.80 → "non trouvé", pas d'action.

**Dry-run obligatoire :** le flux est *scan → rapport complet → validation → exécution*. Le rapport liste chaque action exacte ("liker X de Y", "ajouter X à la playlist Z") avec le match affiché (fichier local vs résultat Spotify côte à côte). Rien ne part vers l'API avant le clic de validation — et la validation est globale *après revue*, pas un auto-accept déguisé.

**Scopes OAuth — consentement incrémental :**
- Aujourd'hui le refresh token est lecture seule. Ce module requiert `user-library-modify` et `playlist-modify-private` (+ `playlist-modify-public` seulement si l'utilisateur vise une playlist publique — ne pas le demander par défaut).
- Les scopes ne sont demandés **qu'à l'activation de la fonctionnalité**, via une re-authentification PKCE complète avec écran explicatif *avant* la redirection ("Déspote va demander le droit d'ajouter des titres à ton compte — jamais d'en retirer"). Le nouveau refresh token remplace l'ancien dans `oauth_tokens` (chemin d'écriture existant).
- Tant que la fonctionnalité n'est pas activée, le token reste lecture seule — le vol du token garde sa surface actuelle.

**Throttling :** la recherche Spotify est rate-limitée. File séquentielle avec délai (200 ms entre requêtes, backoff sur 429 en lisant `Retry-After`), cache des recherches négatives en `api_cache` (module 04) pour ne pas re-chercher 500 fois le même fichier introuvable.

## 3. 🔐 Pourquoi c'est sûr — delta du modèle de menace, dit franchement

**Le vol du refresh token devient plus grave.** Avant : lecture de ta bibliothèque. Après activation : modification (ajout) de ta bibliothèque. C'est un vrai downgrade de posture, assumé et borné par trois choses :
1. **Scopes minimaux, à l'activation seulement** — l'utilisateur qui n'utilise pas la fonctionnalité ne paie pas le risque.
2. **Add-only structurel** : le code ne contient *aucun* appel `DELETE /me/tracks` ni `DELETE /playlists/.../tracks`. Pas "désactivé" — absent. Vérifiable par grep (test 5) et verrouillé dans `audit.ps1` (module 07).
3. Le plafond de verre de Phase 1 (§3) reste : un malware dans la session Windows a de toute façon accès au Credential Manager. On ne prétend pas protéger contre lui ; on évite juste d'aggraver gratuitement ce qu'il obtiendrait.

## 4. ⚠️ Pièges

- **La recherche Spotify est médiocre sur les titres mal taggés** — c'est le fuzzy qui trinque, d'où l'ISRC en priorité et le seuil bas "non trouvé" plutôt que des matchs forcés. Un faux match ici pollue le *compte Spotify* de l'utilisateur, pas juste la DB locale : être conservateur.
- **Éditions multiples** (remaster, version single) : le match par ISRC pointe l'édition exacte, le fuzzy peut pointer une autre édition du même morceau. Acceptable pour un like, à montrer clairement dans le rapport.
- **429 en rafale** sur un scan de 2 000 fichiers : le backoff doit être réel (lire `Retry-After`), pas un `sleep(1000)` optimiste.
- **Reprise** : scan interrompu → les actions déjà exécutées sont marquées (table de rapport persistée), la reprise ne re-like pas. Re-liker un titre déjà liké est idempotent côté Spotify, mais le rapport doit rester honnête sur ce qui a été fait.

## 5. 🧪 Tests manuels

| # | Test | Attendu |
|---|---|---|
| 1 | Grep du code : `findstr /s /i "DELETE" electron\spotify\*` (et équivalent sur les méthodes HTTP) | Aucun appel de suppression vers `/me/tracks` ni `/playlists` |
| 2 | Activer la fonctionnalité | Écran explicatif → consentement Spotify listant exactement les scopes attendus, pas plus |
| 3 | Compte non activé : tenter le push via l'UI | Impossible sans passer par l'activation ; l'API renverrait 403 de toute façon (vérifier le message propre) |
| 4 | Scan d'un dossier avec 10 fichiers dont 3 taggés ISRC | Les 3 matchés en exact, les autres en fuzzy ou non trouvés, rapport complet avant toute action |
| 5 | Valider le rapport, puis vérifier sur Spotify (app officielle) | Exactement les ajouts listés, rien d'autre, rien de retiré |
| 6 | Couper le réseau en plein push, relancer | Reprise sans double action, rapport cohérent |
| 7 | Fichier volontairement mal taggé (titre d'un morceau, artiste d'un autre) | Score bas → "à vérifier" ou "non trouvé", jamais pré-coché |

## 6. 🤖 Prompt Sonnet

```
Contexte : Déspote Hi-Fi, lis CLAUDE.md et 05_MODULE_SCAN_LOCAL_PUSH.md.
Règle dure : add-only — aucun code de suppression vers l'API Spotify,
absent, pas désactivé. Tâche :
- Activation de la fonctionnalité = re-auth PKCE avec scopes
  user-library-modify + playlist-modify-private (public seulement si ciblé),
  écran explicatif avant redirection, nouveau refresh token via le chemin
  oauth_tokens existant. Fonctionnalité inerte tant que non activée.
- Matching : ISRC via search q=isrc: en priorité, sinon
  track:/artist: + scoring dedupEngine (module 01) + durée. Seuils 0.92/0.80.
- Flux scan → rapport persisté → validation globale après revue → exécution
  séquentielle throttlée (200 ms, backoff sur 429 avec Retry-After),
  cache négatif via api_cache, reprise idempotente marquée au rapport.
- Import simultané des fichiers via le connecteur dossier du module 03.
Code complet, chemins exacts, aucun placeholder.
Termine par le rituel des 5 failles (§8 de DESPOTE_PHASE1.md).
```

## Journal des écarts

*(vide)*
