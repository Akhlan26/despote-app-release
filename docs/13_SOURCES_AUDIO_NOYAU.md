# Module 13 — Sources audio du noyau (sans Spotify)

> **Statut : ⬜ Phase 3, documentation seule. Question ouverte 1 TRANCHÉE le 29/07/2026 : Option B**
> (`00_PHASE3_INDEX.md §C`) — le texte ci-dessous décrit encore les trois options pour mémoire, mais
> seule l'Option B (§3) fait désormais autorité pour le code.
> **Principe directeur (rappelé) :** le noyau se lance et lit de la musique sans aucun plugin.
> Encore faut-il qu'il y ait de la musique à lire — c'est exactement le sujet non tranché ici.

---

## 1. Le problème, sans enrobage

Retirer le plugin Spotify retire, avec lui, le SEUL mécanisme actuel de découverte/acquisition
automatique de nouveaux titres (import de playlists/likes + téléchargement via spotDL). Sans lui,
le noyau seul ne sait qu'une chose : ranger et lire des fichiers audio que l'utilisateur possède
déjà et pointe explicitement (module 03 — dossier local/réseau/SFTP). La question ouverte 1 est
donc : **est-ce suffisant, et si non, quoi d'autre ?**

## 2. Option A — fichiers déjà possédés uniquement

Le noyau ne "découvre" jamais de nouveaux titres par lui-même. L'utilisateur pointe un dossier, un
NAS, un serveur SFTP (module 03, déjà clôturé en Phase 2, déjà noyau-natif — aucune dépendance
Spotify dans ce module). Rips CD, achats numériques déjà téléchargés ailleurs (Bandcamp, Qobuz,
iTunes historique…), tout ce qui existe déjà sur un disque.

**Conséquence :** le plus simple à cadrer — module 03 ne change pas, juste son statut relatif.
**Limite :** ne résout rien pour quelqu'un qui n'a JAMAIS possédé de musique numérique et découvrait
sa bibliothèque via l'import Spotify — pour ce profil-là, retirer le plugin revient à retirer toute
utilité de l'app tant qu'aucun fichier n'existe sur disque.

## 3. Option B — module 03 devient la fonctionnalité centrale du noyau

Même mécanique que l'option A, mais avec un changement de posture produit : le connecteur
dossier/réseau/SFTP n'est plus une entrée discrète en Réglages §08, il devient **le chemin
principal** présenté à l'écran d'accueil, à égalité avec (ou à la place de) "Se connecter à
Spotify" selon que le plugin est installé ou non.

**Conséquence concrète :** l'écran "Bienvenue dans Déspote Hi-Fi" (`OnboardingWizard.tsx`
aujourd'hui) doit savoir afficher un choix qui dépend de ce qui est installé — "Se connecter à
Spotify" seulement si `plugins/spotify/` est présent et activé, "Mes fichiers" toujours visible et
mis en avant si aucun plugin d'acquisition n'est installé. Ce n'est pas un changement de module 03
lui-même, mais un changement de la façon dont le noyau **présente** ce qu'il sait déjà faire.

## 4. Option C — combinaison, avec des plugins d'acquisition futurs

Le noyau reste strictement passif (options A/B ci-dessus pour ce qui est possédé). L'acquisition de
musique NON possédée passe **exclusivement** par des plugins qui implémentent le point d'extension
`ImportSource`/`AudioFileProvider` défini en `10_ARCHITECTURE_PLUGINS.md §5` — Spotify aujourd'hui,
et potentiellement demain un connecteur Bandcamp (achats déjà faits, téléchargement des fichiers
achetés) ou Qobuz (si leur API le permet un jour).

**Portée réelle d'un connecteur Bandcamp/Qobuz — à ne pas sous-estimer.** Chaque plateforme a sa
propre API, sa propre authentification, ses propres conditions d'usage — ce n'est **pas** une
extension incrémentale du module 03 (qui lit des fichiers déjà sur disque/réseau), c'est un
chantier par plateforme, comparable en ampleur au plugin Spotify lui-même. Non cadré ici — à traiter
comme un module à part entière, séparément, si cette option est retenue un jour.

## 5. Conséquences transversales, quelle que soit l'option retenue

**Module 03 — la clause "second compte" devient caduque sans le plugin Spotify.** L'exclusion actée
en Phase 2 (`00_PHASE2_INDEX.md §D`) précise qu'"autre compte cloud" signifie "un second compte
Spotify de la même personne". Si le plugin Spotify n'est pas installé, cette clause n'a simplement
plus d'objet — pas une régression, juste un vocabulaire qui perd son référent. À noter dans le doc
du module 03 si/quand cette phase est codée, pas une correction à faire maintenant.

**Module 05 (push vers Spotify) devient entièrement optionnel, structurellement.** Sa raison d'être
— ajouter des titres possédés localement au compte Spotify — suppose déjà l'installation du plugin
Spotify. Pour un profil qui ne l'installe jamais, le module 05 n'existe simplement pas dans son
univers, quelle que soit la réponse à la question ouverte 3 (`00_PHASE3_INDEX.md §C`) sur son
maintien au programme. Cohérent avec le principe directeur, pas un problème nouveau.

## 6. 🔐 Pourquoi c'est sûr

Aucune des trois options n'introduit de nouvelle surface de sécurité par rapport à ce qui existe
déjà (module 03, déjà clôturé et audité en Phase 2 : TOFU épinglé sur les clés d'hôte SFTP,
credentials en keyring, jamais en DB). Ce document ne fait que déplacer le CURSEUR de priorité
produit, pas la mécanique de sécurité sous-jacente.

## 7. ⚠️ Pièges

- **Ne pas confondre "noyau sans plugin" avec "noyau sans données".** Le principe directeur dit que
  le noyau *fonctionne* sans plugin — il ne dit pas qu'il se remplit tout seul. Un noyau qui
  démarre, affiche une bibliothèque vide et propose "Mes fichiers" fonctionne intégralement au sens
  du principe directeur, même sans un seul titre dedans.
- **Ne pas construire un connecteur Bandcamp/Qobuz "vite fait" en même temps que cette refonte.**
  C'est un chantier séparable, avec sa propre discussion de périmètre (cf. `00_PHASE2_INDEX.md §D`,
  le même raisonnement qui a écarté Deezer/Apple Music/YouTube Music/SoundCloud s'applique : la
  question à trancher d'abord n'est jamais technique).

## 8. 🧪 Tests manuels (dépendent de l'option retenue — non exécutables avant tranche de Q1)

| # | Test | Attendu |
|---|---|---|
| 1 | Profil neuf, aucun plugin installé, écran d'accueil | Le chemin "Mes fichiers" (module 03) est accessible et clair, sans référence à Spotify |
| 2 | Profil neuf, plugin Spotify installé mais non activé | Les deux chemins coexistent sans que l'un masque l'autre |
| 3 | Import via module 03 sur un noyau sans aucun plugin | Fonctionne identiquement à aujourd'hui (aucune régression du module 03 lui-même) |

## 9. 🤖 Prompt Sonnet

```
Contexte : Déspote Hi-Fi, lis CLAUDE.md et 13_SOURCES_AUDIO_NOYAU.md.
Question ouverte 1 TRANCHÉE le 29/07/2026 : Option B fait autorité — le
module 03 (dossier/réseau/SFTP) devient LE chemin principal d'acquisition,
à égalité avec Spotify.
Tâche : adapte l'écran d'accueil (OnboardingWizard.tsx) pour présenter "Mes
fichiers" (module 03) comme un choix à égalité avec "Se connecter à
Spotify" — ce dernier visible seulement si plugins/spotify/ est présent et
activé, "Mes fichiers" toujours visible et mis en avant si aucun plugin
d'acquisition n'est installé. Ne touche pas à la mécanique interne du
module 03 (déjà noyau-natif, aucune dépendance Spotify) — uniquement sa
présentation à l'onboarding.
Code complet et exécutable, chemins exacts, aucun placeholder.
Termine par le rituel des 5 failles (§8 de DESPOTE_PHASE1.md).
```

## Journal des écarts

- **29/07/2026** — Module 13/16 (Option B) implémenté : canal IPC `plugins:isEnabled` dans `electron/main.ts` + `electron/preload.ts`, `OnboardingWizard.tsx` écran 1 affiche "Se connecter à Spotify" uniquement si le plugin Spotify est présent et activé, "Mes fichiers" toujours visible et mis en avant visuellement (bordure verte #1db954) si Spotify n'est pas disponible. Les fichiers sous `electron/sources/` n'ont pas été modifiés.
- **29/07/2026** — Gestion des plugins depuis Réglages : canaux IPC `plugins:list`/`plugins:enable`/`plugins:disable`, section "Modules" dans `SettingsView.tsx` (activé/désactivé par interrupteur segmenté). Corrections de messages d'erreur dans `loader.ts` (cause détaillée) et `migration.ts` (message de cause inclus). Migration v8 du plugin Spotify rendue idempotente si `spotify_client_id` existe déjà.
