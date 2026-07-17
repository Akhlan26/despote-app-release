import { flushSync } from 'react-dom'

// L'API View Transitions (native Chromium, disponible dans Electron sans
// dépendance ajoutée) capture un instantané avant/après une mutation du DOM
// et anime automatiquement la différence — utilisée ici pour le zoom sur la
// jaquette (via view-transition-name partagé, cf. cover-art) et le fondu
// entre menus. flushSync force React à appliquer la mise à jour de façon
// synchrone : sans ça, l'API prendrait son instantané "après" avant que le
// nouveau rendu n'existe réellement dans le DOM.
export function withViewTransition(update: () => void) {
  const doc = document as Document & { startViewTransition?: (callback: () => void) => unknown }
  if (typeof doc.startViewTransition === 'function') {
    doc.startViewTransition(() => flushSync(update))
  } else {
    update()
  }
}
