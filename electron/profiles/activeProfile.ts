// Contexte du profil actif pour la durée de vie du process — jamais persisté
// tel quel (le manifeste de profiles.json garde juste un indice UX,
// lastActiveProfileId, cf. profileStore.ts). Posé une seule fois par
// main.ts au moment où l'utilisateur choisit/déverrouille un profil dans le
// picker, lu ensuite par db/connection.ts, db/encryptionKey.ts et
// download/downloadManager.ts::getMusicRoot() pour savoir où lire/écrire.
//
// Changer de profil en cours de session réinitialise ce contexte À CHAUD
// (cf. profiles:switchProfile dans main.ts), sans redémarrer le process —
// un ancien commentaire ici décrivait encore l'approche app.relaunch()
// abandonnée après avoir constaté qu'elle plantait l'app en pratique.
export interface ActiveProfile {
  id: string
  name: string
}

let activeProfile: ActiveProfile | null = null

export function setActiveProfile(profile: ActiveProfile): void {
  activeProfile = profile
}

export function getActiveProfile(): ActiveProfile {
  if (!activeProfile) {
    throw new Error('Aucun profil actif — appel effectué avant la sélection du profil au démarrage.')
  }
  return activeProfile
}

export function hasActiveProfile(): boolean {
  return activeProfile !== null
}

// Vrai entre le début et la fin de profiles:switchProfile (main.ts) — le
// temps où l'ancien profil est en cours de démontage (connexion DB en train
// de se fermer, caches en train d'être vidés) mais aucun nouveau profil n'a
// encore été activé. Consulté par processQueue/downloadPlaylist
// (download/*.ts) pour refuser de démarrer un NOUVEAU travail pendant cette
// fenêtre : sans ce garde-fou, un simple changement de titre en lecture
// pendant qu'on change de profil (download:enqueueAndPrioritize) pouvait
// relancer la file d'attente sur la connexion DB en train de se fermer —
// trouvé lors de l'audit de sécurité du 17/07/2026, jamais reproduit
// visuellement (nécessite un timing précis) mais confirmé par lecture de
// code : processQueue() réinitialise stopRequested à son démarrage, ce qui
// pouvait annuler l'arrêt déjà demandé par le switch en cours.
let switchingProfile = false

export function setSwitchingProfile(value: boolean): void {
  switchingProfile = value
}

export function isSwitchingProfile(): boolean {
  return switchingProfile
}
