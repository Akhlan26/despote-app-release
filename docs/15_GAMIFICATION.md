# Module 15 — Gamification (play_history, succès, progression)

> **Statut : ⬜ Phase 3, documentation seule.** Aucun code écrit.
> **Principe directeur (rappelé) :** le noyau ne contient aucune référence à Spotify. Ce module va
> plus loin : la progression ne doit dépendre d'AUCUN plugin, quel qu'il soit — sinon retirer un
> plugin effacerait rétroactivement un historique d'écoute qui n'a jamais appartenu qu'à
> l'utilisateur.

---

## 1. Objectif & périmètre

**Dedans :** une table d'historique d'écoute locale (`play_history`, backlog déjà noté en
`00_PHASE2_INDEX.md §E` depuis Phase 2), des succès dérivés de cet historique, une notion de
progression.

**Dehors :** tout ce qui suppose un serveur, un compte, ou une comparaison entre utilisateurs.

## 2. `play_history` — schéma

```sql
play_history(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  track_id INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  played_at TEXT NOT NULL DEFAULT (datetime('now')),
  play_duration_seconds INTEGER NOT NULL
  -- durée réellement écoutée, pas la durée du titre : distingue une écoute
  -- complète d'un skip après 3 secondes, sans quoi "titre le plus écouté"
  -- compterait un skip systématique comme une écoute
)
```

Référence `tracks.id` (identifiant noyau, jamais `spotify_id`) — c'est la garantie structurelle que
cette table survit à l'installation ou au retrait de n'importe quel plugin : un titre reste le même
titre, qu'il ait été importé via Spotify, un dossier local, ou toute source future.

**Alimentation :** un événement `play_history` par lecture réellement commencée (pas par simple
clic sur "lire" si le fichier échoue à charger, cf. `usePlayback.ts` qui gère déjà ce rejet). Écrit
en fin de lecture (piste terminée, changement de piste, ou pause prolongée) plutôt qu'au démarrage,
pour connaître `play_duration_seconds` au moment de l'insertion — pas une mise à jour en continu.

## 3. Succès — exemples, pas une liste figée

Dérivés uniquement de données déjà noyau (`play_history`, `tracks`, et l'activité d'édition `.lrc`
du module 14) :
- Nombre total de titres écoutés (au moins une fois, `play_duration_seconds` au-delà d'un seuil
  minimal — à définir, pas un simple `COUNT(*)`, un skip de 2 secondes n'est pas une écoute).
- Nombre d'artistes distincts écoutés.
- Contribution `.lrc` : nombre de fichiers `.lrc` créés ou complétés (timestamps posés) via
  l'éditeur du module 14 — relie gamification et travail réellement fourni sur la bibliothèque,
  pas seulement de la consommation passive.
- Ancienneté de la bibliothèque (ex. "un an d'écoute locale") — dérivé de `MIN(played_at)`, sans
  notion de série à préserver (cf. §5, dark patterns).

**Non exhaustif, volontairement.** Cadrer la liste complète est un exercice produit, pas
architectural — hors périmètre de ce document dont le rôle est de poser la fondation technique et
les limites, pas le catalogue final.

## 4. Strictement local

Aucun serveur, aucun classement inter-utilisateurs, aucun partage — l'exclusion "zéro partage entre
profils" (`CLAUDE.md`, `00_PHASE2_INDEX.md §D`) s'applique ici sans exception ni nuance : même une
fonctionnalité aussi anodine qu'un classement "combien de titres tes amis ont écouté ce mois-ci"
contredirait frontalement ce principe fondateur. Les succès et la progression sont une vue sur les
propres données locales de l'utilisateur, jamais agrégées, jamais transmises.

## 5. ⚠️ Dark patterns à ne PAS reproduire

Cette app sert à écouter de la musique. La gamification existe pour donner un aperçu agréable d'une
activité déjà faite, pas pour fabriquer une raison de revenir. Explicitement exclus :
- **Culpabilisation de série ("streak")** — pas de "ne brise pas tes 47 jours d'écoute !", pas de
  pénalité visible pour un jour sans écoute. Une série peut être *affichée* comme un fait (§3), mais
  jamais encadrée par une perte à éviter.
- **Notifications d'engagement** — aucune notification push/rappel du type "tu n'as pas écouté
  depuis 3 jours, reviens !". Contredit aussi l'absence de serveur : rien ne "sait" que
  l'utilisateur est absent tant que l'app n'est pas ouverte.
- **Récompenses à variable aléatoire** ("loot box" de cosmétiques, déblocage à chance) — tout succès
  débloqué doit être déterministe et prévisible à partir des données d'écoute, jamais un tirage.
- **Comparaison ou classement, même implicite** — déjà exclu structurellement par l'absence de
  serveur (§4), mais à ne pas réintroduire localement non plus (ex. "tu es dans le top 10% des
  auditeurs de ce genre" suppose une base de comparaison qui n'existe pas et ne doit pas exister).
- **Fausse urgence/rareté** — pas de succès "limité dans le temps" qui pousserait à une session
  d'écoute pour ne pas le "rater".

## 6. 🔐 Pourquoi c'est sûr

- `play_history` ne contient rien de sensible — timestamps et durées d'écoute d'une bibliothèque
  déjà locale, protégée comme le reste par le chiffrement SQLCipher de la DB entière.
- Aucun nouveau canal réseau, aucune nouvelle surface — cette fonctionnalité est une lecture SQL
  locale suivie d'un affichage, rien d'autre.

## 7. ⚠️ Pièges

- **`play_duration_seconds` face à un titre fusionné (module 01, dédoublonnage).** Une fusion
  réassigne `playlist_tracks`/`liked_tracks` du titre absorbé vers le survivant (déjà le comportement
  actuel) — `play_history` doit suivre la même règle (réassignation, pas suppression) pour ne pas
  perdre un historique d'écoute légitime au moment d'une fusion. À traiter dans `mergeTracks`
  (module 01) le jour où ce module est codé, pas oublié en aval.
- **Suppression d'un titre.** `ON DELETE CASCADE` sur `track_id` (schéma ci-dessus) fait disparaître
  l'historique de ce titre avec lui — cohérent avec le reste du schéma (`playlist_tracks`,
  `liked_tracks` ont la même contrainte), pas un cas particulier à inventer.
- **Ne pas laisser un futur plugin écrire dans `play_history`** au nom d'un "enrichissement" — cette
  table reste noyau, alimentée uniquement par la lecture réelle via `usePlayback.ts`, jamais par un
  import ou une resynchronisation externe (qui pourrait injecter un faux historique).

## 8. 🧪 Tests manuels

| # | Test | Attendu |
|---|---|---|
| 1 | Écouter un titre en entier | Une ligne `play_history`, `play_duration_seconds` ≈ durée du titre |
| 2 | Skip après 2 secondes | Ligne créée avec `play_duration_seconds` faible, ne compte pas comme "écouté" dans les succès si un seuil minimal existe |
| 3 | Supprimer `plugins/spotify/` puis rouvrir l'app | Historique d'écoute et succès déjà acquis intacts, aucune dépendance visible au plugin |
| 4 | Fusionner deux titres (module 01) ayant chacun un historique | Historique combiné sur le survivant, rien perdu |
| 5 | Relire l'app après plusieurs jours d'inactivité | Aucune notification, aucun message de culpabilisation — silence complet |

## 9. 🤖 Prompt Sonnet

```
Contexte : Déspote Hi-Fi, lis CLAUDE.md et 15_GAMIFICATION.md (fait autorité
sur le périmètre, section Dark patterns non négociable). Tâche :
- Migration : table play_history (schéma exact du doc, FK track_id CASCADE).
- Écriture d'une ligne à la fin de chaque lecture réelle (usePlayback.ts),
  play_duration_seconds = temps réellement écouté.
- Vue succès/progression dans l'UI, dérivée uniquement de play_history +
  tracks + l'activité .lrc du module 14 — aucune dépendance à un plugin,
  aucun appel réseau, aucune notification.
- mergeTracks (module 01, si déjà codé) : réassigne play_history comme
  playlist_tracks/liked_tracks, ne le supprime jamais à la fusion.
Code complet et exécutable, chemins exacts, aucun placeholder.
Termine par le rituel des 5 failles (§8 de DESPOTE_PHASE1.md).
```

## Journal des écarts

- **30/07/2026** — Module 15 codé (migration v10 `play_history`, IPC `playback:recordPlay` + `playback:getStats`, composant `AchievementsView.tsx`, intégration `usePlayback.ts`, fusion `mergeTracks`). Écarts constatés :
  1. `mergeTracks` est dans `electron/library/tracks.ts`, pas dans `electron/library/dedup.ts` (la tâche le cherchait dans `dedup.ts` — le fichier correct a été modifié).
  2. Seuil `fullListens` fixé à 30 secondes (le doc §3 dit "à définir" sans trancher).
  3. L'activité `.lrc` est dérivée de `tracks.lyrics_path IS NOT NULL` (pas de table `lrc_edit_activity` séparée). Le module 14 écrit `lyrics_path` dans `tracks` à la sauvegarde, donc le comptage est correct sans schéma supplémentaire.
  4. Dark patterns respectés : zéro streak, zéro notification, zéro récompense aléatoire, zéro classement. La vue `AchievementsView` est une lecture SQL pure, aucun appel réseau, aucun minuteur en arrière-plan.
