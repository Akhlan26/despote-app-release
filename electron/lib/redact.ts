import os from 'node:os'

// Les messages d'erreur bruts (stderr du téléchargeur, stack Node...) peuvent contenir
// un chemin absolu du dossier utilisateur (%TEMP%\..., C:\Users\<nom>\...),
// donc le nom du compte Windows — qu'il s'agisse du panneau "Échecs" affiché
// à l'écran ou de error-log.json (Réglages → "Voir les logs d'erreurs",
// potentiellement partagé pour du support). Remplacé par "~" avant d'être
// écrit/affiché. Usage strictement personnel donc gravité faible, mais pas de
// raison de laisser fuiter un nom d'utilisateur dans un message d'erreur.
// Partagé (au lieu d'une copie locale au runner de téléchargement, cf. docs/TECH_DEBT.md
// §D) : appliqué maintenant aussi par lib/errorLog.ts (tous les appelants de
// logError) et download/downloadManager.ts (chemin batch de la file
// principale, qui affichait jusque-là le stderr brut dans l'UI).
export function redactHomeDir(text: string): string {
  const home = os.homedir()
  const variants = [home, home.replace(/\\/g, '/')]
  let result = text
  for (const variant of variants) {
    result = result.split(variant).join('~')
  }
  return result
}
