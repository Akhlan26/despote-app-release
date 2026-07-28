export interface LibraryTrack {
  id: number
  title: string
  artist: string
  album: string | null
  duration: number | null
  addedAt: string
  downloaded: boolean
  filePath: string | null
  // Module 04 (Pages Artiste/Album) : ids locaux pour naviguer vers la page
  // artiste/album depuis une ligne déjà affichée (TrackTable).
  artistId: number
  albumId: number | null
}

export interface PlaylistInfo {
  id: number
  name: string
  trackCount: number
  downloadedCount: number
  // mtime du fichier de pochette personnalisée (null si aucune, cf.
  // getPlaylistCoverVersion côté main process) — sert de cache-buster pour
  // l'URL despote-media://playlist-cover/<id>?v=..., pas juste un indicateur.
  coverVersion: number | null
}

// Sous-ensemble de PlaylistInfo pour le menu "Ajouter à une playlist"
// (TrackMenu, via TrackTable) : ce menu n'affiche qu'un nom cliquable par
// playlist, jamais trackCount/downloadedCount/coverVersion. Distinct de
// PlaylistInfo pour que la référence passée à TrackTable (mémoïsé) reste
// stable tant que la LISTE des playlists ne change pas, même si leurs
// compteurs/pochettes changent (téléchargement en cours, etc.) — cf.
// playlistOptions dans App.tsx.
export interface PlaylistOption {
  id: number
  name: string
}
