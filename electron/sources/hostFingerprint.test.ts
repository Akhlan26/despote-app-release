// Self-check TOFU — zéro framework, zéro réseau, même modèle que
// backupErrors.test.ts. Lance directement : `node electron/sources/hostFingerprint.test.ts`
// (Node ≥ 23 strippe les types TS nativement).

import assert from 'node:assert/strict'
import { verifyHostFingerprint } from './hostFingerprint.ts'

// Première connexion (aucune empreinte stockée) : accepte, c'est le TOFU lui-même.
assert.equal(verifyHostFingerprint(null, 'abc123'), true)

// Reconnexion, empreinte identique : accepte.
assert.equal(verifyHostFingerprint('abc123', 'abc123'), true)

// Reconnexion, empreinte différente : refus dur — le cas qui compte (§3 du
// doc, point de vigilance n°1 du rituel des 5 failles).
assert.equal(verifyHostFingerprint('abc123', 'def456'), false)

// Casse différente = empreinte différente (comparaison stricte, pas de
// normalisation qui pourrait masquer un vrai changement de clé).
assert.equal(verifyHostFingerprint('abc123', 'ABC123'), false)

console.log('hostFingerprint self-check: OK')
