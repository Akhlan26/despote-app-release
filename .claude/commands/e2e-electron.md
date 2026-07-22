---
description: Gate tests E2E — webapp-testing mode Electron (_electron.launch, main + IPC)
---

webapp-testing en mode Electron via Playwright _electron.launch().
Parcours desktop réels (cf. tests fonctionnels #6–10 de docs/DESPOTE_PHASE1.md §7) :
import 500+ / playlist vide, coupure wifi en download → reprise sans doublon,
Alt+F4 pendant lecture → réouverture sans crash, doublons + faux positifs →
jamais de merge auto. Couvre main process + IPC, pas seulement le renderer.

Flow(s) à couvrir : $ARGUMENTS
