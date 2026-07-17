import { useState } from 'react'
import App from './App'
import ProfilePicker from './components/ProfilePicker'

export interface ActiveProfile {
  id: string
  name: string
}

// Gate au-dessus de <App>, PAS à l'intérieur (contrairement à
// OnboardingWizard) : <App> monte ses effets (getVersion, dbHealth,
// authStatus, chargement de la bibliothèque...) dès qu'il est monté, quel
// que soit ce qu'il affiche ensuite — un simple `if (...) return <X/>` dans
// App.tsx ne les empêche pas de partir. Or tous ces appels passent par
// getDb()/getMusicRoot() côté main process, qui exigent maintenant un profil
// actif (cf. electron/profiles/activeProfile.ts). <App> ne doit donc même
// pas être monté tant qu'un profil n'a pas été choisi + déverrouillé dans
// le sélecteur.
export default function AppRoot() {
  const [activeProfile, setActiveProfile] = useState<ActiveProfile | null>(null)

  if (!activeProfile) {
    return <ProfilePicker onActivated={setActiveProfile} />
  }

  return <App activeProfile={activeProfile} onSwitchProfile={() => setActiveProfile(null)} />
}
