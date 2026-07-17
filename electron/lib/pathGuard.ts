import fs from 'node:fs/promises'
import path from 'node:path'

// Confirme qu'un chemin résout RÉELLEMENT (fs.realpath, donc après
// résolution des liens symboliques) à l'intérieur de `root` — jamais une
// simple comparaison de préfixe de chaîne sur les deux chaînes brutes (cf.
// le commentaire de la route générale despote-media dans main.ts : un
// dossier "Despote Hi-Fi Voisin" contient "Despote Hi-Fi" comme préfixe
// littéral sans être réellement à l'intérieur — d'où le "+ path.sep").
// Insensible à la casse sur Windows (NTFS ne l'est pas), jamais dans le sens
// inverse (l'ambiguïté ne joue que vers "rejette à tort", jamais "accepte à
// tort").
//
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
  try {
    const resolvedRoot = path.resolve(root)
    const resolvedCandidate = await fs.realpath(path.resolve(candidatePath))
    const rootForCompare = process.platform === 'win32' ? resolvedRoot.toLowerCase() : resolvedRoot
    const candidateForCompare =
      process.platform === 'win32' ? resolvedCandidate.toLowerCase() : resolvedCandidate
    return candidateForCompare === rootForCompare || candidateForCompare.startsWith(rootForCompare + path.sep)
  } catch {
    return false
  }
}
