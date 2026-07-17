import { spawnSync } from 'node:child_process'

// `stdio: 'inherit'` (version précédente de ce script) ne produit RIEN dès
// que le process n'a pas de vrai TTY (agent, CI, terminal redirigé vers un
// fichier) : npm bascule alors sur une sortie minimale/silencieuse selon la
// détection de TTY, pas selon le contenu réel de la commande. Vérifié en
// pratique : ce script "réussissait" silencieusement sans jamais rien
// afficher en environnement non-interactif, ce qui a laissé passer plusieurs
// versions majeures de retard sans alerte.
//
// `shell: true` est nécessaire sur Windows pour exécuter `npm` (wrapper
// .cmd) sans `stdio: 'inherit'` — sans ça, spawnSync échoue avec EINVAL avant
// même de lancer la commande. On passe la commande comme une seule chaîne
// (pas un tableau d'arguments) : combiner shell:true et un tableau d'args
// est déprécié par Node (ambiguïté de quoting) ; ici la commande est
// statique, aucune entrée externe n'est jamais concaténée dedans.
function run(label, command) {
  console.log(`--- ${label} ---`)
  const result = spawnSync(command, { encoding: 'utf-8', shell: true })
  const output = [result.stdout, result.stderr].filter(Boolean).join('\n').trim()
  console.log(output || '(aucune sortie)')
  console.log()
}

run('npm audit', 'npm audit')
run('npm outdated', 'npm outdated')
