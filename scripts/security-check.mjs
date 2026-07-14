import { spawnSync } from 'node:child_process'

// Un script Node plutôt qu'un enchaînement `&&`/`;` dans package.json : la
// syntaxe de chaînage de commandes diffère entre cmd.exe (Windows, shell npm
// par défaut) et bash, et npm audit sort en code non-zéro dès qu'une
// vulnérabilité est trouvée, ce qui couperait la suite avec `&&`.
const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm'

console.log('--- npm audit ---')
spawnSync(npmCmd, ['audit'], { stdio: 'inherit' })

console.log('\n--- npm outdated ---')
spawnSync(npmCmd, ['outdated'], { stdio: 'inherit' })
