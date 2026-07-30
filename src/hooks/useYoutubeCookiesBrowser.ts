import { useEffect, useState } from 'react'

// Doit correspondre exactement à SUPPORTED_COOKIE_BROWSERS côté main process
// (electron/download/spotdlRunner.ts) — dupliqué plutôt que partagé via un
// import cross-process (electron/ n'est pas accessible depuis le renderer) :
// le main process revalide de toute façon cette valeur avant de l'utiliser
// (jamais confiance aveugle en ce qui vient du renderer, cf. son commentaire
// dans spotdlRunner.ts), donc cette liste ici ne sert qu'à construire le menu
// déroulant, pas de garantie de sécurité à préserver côté renderer.
export const COOKIE_BROWSERS: { key: string; label: string }[] = [
  { key: 'chrome', label: 'Chrome' },
  { key: 'edge', label: 'Edge' },
  { key: 'firefox', label: 'Firefox' },
  { key: 'brave', label: 'Brave' },
  { key: 'chromium', label: 'Chromium' },
  { key: 'opera', label: 'Opera' },
  { key: 'vivaldi', label: 'Vivaldi' },
  { key: 'whale', label: 'Whale' },
]

const PLUGIN_ID = 'spotify'
const CONFIG_KEY = 'youtubeCookiesBrowser'

// Persiste le navigateur choisi pour réduire les blocages anti-scraping
// YouTube (cf. le commentaire complet dans spotdlRunner.ts::
// getYoutubeCookiesBrowser) — `null` par défaut (jamais activé
// automatiquement), stocké via plugins:getPreActivationConfig/
// setPreActivationConfig (plugin_config:spotify:youtubeCookiesBrowser).
export function useYoutubeCookiesBrowser() {
  const [browser, setBrowserState] = useState<string | null>(null)
  const [loaded, setLoaded] = useState(false)

  useEffect(() => {
    window.despote.getPluginConfig(PLUGIN_ID, CONFIG_KEY).then((raw) => {
      setBrowserState(raw && raw.length > 0 ? raw : null)
      setLoaded(true)
    })
  }, [])

  function setBrowser(next: string | null) {
    setBrowserState(next)
    window.despote.setPluginConfig(PLUGIN_ID, CONFIG_KEY, next ?? '')
  }

  return { browser, loaded, setBrowser }
}
