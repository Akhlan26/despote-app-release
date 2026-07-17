/// <reference types="vite/client" />

// Le type de toute l'API exposée au renderer vient directement de
// preload.ts (typeof despoteApi, cf. son commentaire) plutôt que d'être
// retapé ici à la main : un changement de signature côté preload se
// signale maintenant immédiatement au typecheck du renderer, au lieu de
// pouvoir diverger silencieusement entre les deux copies.
interface Window {
  despote: import('../electron/preload').DespoteAPI
}
