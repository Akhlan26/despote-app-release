import fs from 'node:fs/promises'

// Renomme (déplacement atomique, une seule opération de répertoire) si
// possible ; si la source et la destination sont sur des volumes différents
// (EXDEV — arrive dès que le dossier Musique de l'utilisateur est redirigé
// vers un autre disque que %TEMP%), on retombe sur une copie suivie de la
// suppression de la source. Sans ce repli, un utilisateur avec un dossier
// Musique sur un second disque verrait chaque téléchargement échouer
// systématiquement (EXDEV n'est jamais rattrapé autrement).
export async function moveFile(src: string, dest: string): Promise<void> {
  try {
    await fs.rename(src, dest)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err
    await fs.copyFile(src, dest)
    await fs.unlink(src)
  }
}
