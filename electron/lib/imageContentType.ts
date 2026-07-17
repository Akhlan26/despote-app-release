// Aucune dépendance vers le reste de l'app volontairement : ce module est
// importé par library/tracks.ts, library/playlists.ts ET profiles/profileStore.ts
// (pochettes de titre, de playlist, photos de profil — même besoin partout,
// extension de fichier -> Content-Type pour le protocole despote-media). Le
// garder totalement isolé évite tout import circulaire entre ces modules
// (profileStore.ts est déjà importé par tracks.ts pour getProfileDataDir).
export const COVER_EXT_CONTENT_TYPE: Record<string, string> = {
  '.jpg': 'image/jpeg',
  // .jpeg jamais produit par extForFormat (titres téléchargés), mais bien
  // possible pour une image importée par l'utilisateur via le sélecteur
  // système (dont les filtres acceptent .jpeg) — sans cette entrée, ce cas
  // précis serait servi avec un Content-Type générique et risquerait de ne
  // pas s'afficher.
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
}
