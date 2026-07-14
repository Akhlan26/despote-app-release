import http from 'node:http'
import { REDIRECT_PORT } from './config'

interface CallbackResult {
  code: string
  state: string
}

const CALLBACK_TIMEOUT_MS = 5 * 60 * 1000

// Serveur HTTP local éphémère (boucle locale 127.0.0.1) qui ne fait que
// récupérer `code` et `state` depuis la redirection Spotify, puis se ferme.
// Le navigateur système (pas une BrowserWindow embarquée) affiche la page de
// login Spotify : ça suit la recommandation RFC 8252 pour les apps natives,
// qui évite qu'une webview de l'app puisse lire les identifiants saisis par
// l'utilisateur sur la vraie page Spotify.
export function waitForOAuthCallback(): Promise<CallbackResult> {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url ?? '', `http://127.0.0.1:${REDIRECT_PORT}`)

      if (url.pathname !== '/callback') {
        res.writeHead(404).end()
        return
      }

      const code = url.searchParams.get('code')
      const state = url.searchParams.get('state')
      const error = url.searchParams.get('error')

      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(
        error
          ? '<p>Connexion Spotify refusée ou annulée. Vous pouvez fermer cette fenêtre.</p>'
          : '<p>Connexion Spotify réussie. Vous pouvez fermer cette fenêtre et revenir à Déspote Hi-Fi.</p>',
      )

      clearTimeout(timeout)
      server.close()

      if (error || !code || !state) {
        reject(new Error(`Échec de l'autorisation Spotify : ${error ?? 'réponse invalide'}`))
        return
      }

      resolve({ code, state })
    })

    const timeout = setTimeout(() => {
      server.close()
      reject(new Error('Délai d\'autorisation Spotify dépassé (5 minutes).'))
    }, CALLBACK_TIMEOUT_MS)

    server.on('error', (err) => {
      clearTimeout(timeout)
      reject(err)
    })

    server.listen(REDIRECT_PORT, '127.0.0.1')
  })
}
