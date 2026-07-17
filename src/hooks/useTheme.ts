import { useEffect, useState } from 'react'

export type ThemeMode = 'dark' | 'light'
export type ThemeAccent = 'pink' | 'green' | 'orange' | 'violet'

interface ThemeState {
  mode: ThemeMode
  accent: ThemeAccent
}

// Couleurs volontairement distinctes du jaune/bleu (réservés au sens
// sémantique fixe "terminé"/"état secondaire", cf. index.css) pour qu'un
// changement d'accent ne rentre jamais en collision avec ces indicateurs.
export const THEME_ACCENTS: { key: ThemeAccent; label: string; color: string }[] = [
  { key: 'pink', label: 'Rose', color: '#ff3e9e' },
  { key: 'green', label: 'Vert', color: '#00c46a' },
  { key: 'orange', label: 'Orange', color: '#ff7a1a' },
  { key: 'violet', label: 'Violet', color: '#9b5de5' },
]

const DEFAULT_THEME: ThemeState = { mode: 'dark', accent: 'pink' }
const VALID_ACCENTS = THEME_ACCENTS.map((a) => a.key)

function applyTheme(theme: ThemeState) {
  document.documentElement.dataset.mode = theme.mode
  document.documentElement.dataset.accent = theme.accent
}

// Mode (sombre/clair, par défaut sombre — cf. CLAUDE.md) et couleur d'accent
// (celle des boutons/états actifs) persistés comme le reste de l'état
// d'UI (cf. usage de app:getState/setState dans App.tsx pour la lecture).
export function useTheme() {
  const [theme, setTheme] = useState<ThemeState>(DEFAULT_THEME)

  useEffect(() => {
    window.despote.getAppState('theme').then((raw) => {
      if (!raw) return
      try {
        const parsed = JSON.parse(raw) as Partial<ThemeState>
        const next: ThemeState = {
          mode: parsed.mode === 'light' ? 'light' : 'dark',
          accent: VALID_ACCENTS.includes(parsed.accent as ThemeAccent) ? (parsed.accent as ThemeAccent) : 'pink',
        }
        setTheme(next)
        applyTheme(next)
      } catch {
        // État persisté corrompu ou d'un format antérieur : thème par défaut.
      }
    })
  }, [])

  function update(patch: Partial<ThemeState>) {
    setTheme((prev) => {
      const next = { ...prev, ...patch }
      applyTheme(next)
      window.despote.setAppState('theme', JSON.stringify(next))
      return next
    })
  }

  return {
    mode: theme.mode,
    accent: theme.accent,
    setMode: (mode: ThemeMode) => update({ mode }),
    setAccent: (accent: ThemeAccent) => update({ accent }),
  }
}
