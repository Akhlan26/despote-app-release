import fs from 'node:fs/promises'
import path from 'node:path'

// Résout candidatePath (fs.realpath, donc après résolution des liens
// symboliques) et renvoie ce chemin résolu UNIQUEMENT s'il est réellement à
// l'intérieur de `root` — jamais une simple comparaison de préfixe de chaîne
// sur les deux chaînes brutes : un dossier "Despote Hi-Fi Voisin" contient
// "Despote Hi-Fi" comme préfixe littéral sans être réellement à l'intérieur
// — d'où le "+ path.sep". Insensible à la casse sur Windows (NTFS ne l'est
// pas), jamais dans le sens inverse (l'ambiguïté ne joue que vers "rejette à
// tort", jamais "accepte à tort").
//
// Renvoie le chemin résolu (pas juste un booléen) : c'est la même
// vérification que la route despote-media de main.ts faisait jusque-là en
// double (réimplémentée en ligne) pour pouvoir enchaîner directement sur
// fs.stat/fs.createReadStream sans un second appel fs.realpath — main.ts
// appelle maintenant cette fonction au lieu de dupliquer la comparaison.
export async function resolveWithinRoot(candidatePath: string, root: string): Promise<string | null> {
  try {
    const resolvedRoot = path.resolve(root)
    const resolvedCandidate = await fs.realpath(path.resolve(candidatePath))
    const rootForCompare = process.platform === 'win32' ? resolvedRoot.toLowerCase() : resolvedRoot
    const candidateForCompare =
      process.platform === 'win32' ? resolvedCandidate.toLowerCase() : resolvedCandidate
    const within = candidateForCompare === rootForCompare || candidateForCompare.startsWith(rootForCompare + path.sep)
    return within ? resolvedCandidate : null
  } catch {
    return null
  }
}

// Utilisée par library/tracks.ts (getLyrics/getTrackCover) et
// library/playlists.ts (suppressions de fichiers) pour revalider un chemin
// stocké en base avant de le lire ou de le supprimer — trouvé lors de
// l'audit du 17/07/2026 : ces fonctions faisaient jusque-là confiance à
// file_path/lyrics_path/cover_path sans revérifier qu'ils pointent bien là
// où l'app les a elle-même écrits, contrairement au protocole despote-media
// qui, lui, avait toujours cette validation. Non exploitable aujourd'hui
// (rien ne permet au renderer d'influencer ces colonnes), mais l'invariant
// mérite d'être vérifié explicitement plutôt que supposé silencieusement.
export async function isWithinRoot(candidatePath: string, root: string): Promise<boolean> {
  return (await resolveWithinRoot(candidatePath, root)) !== null
}
