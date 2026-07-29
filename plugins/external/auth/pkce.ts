import { randomBytes, createHash } from 'node:crypto'

function base64url(input: Buffer): string {
  return input.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

// RFC 7636 : chaîne aléatoire à haute entropie, 43-128 caractères. 64 octets
// aléatoires encodés en base64url donnent 86 caractères, dans la plage.
export function generateCodeVerifier(): string {
  return base64url(randomBytes(64))
}

export function generateCodeChallenge(verifier: string): string {
  return base64url(createHash('sha256').update(verifier).digest())
}

// Protection CSRF : valeur renvoyée telle quelle par Spotify dans le
// callback, comparée à celle générée avant redirection.
export function generateState(): string {
  return base64url(randomBytes(16))
}
