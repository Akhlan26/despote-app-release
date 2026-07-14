import { contextBridge, ipcRenderer } from 'electron'

// Seule porte d'entrée du renderer vers le main process. Chaque méthode
// exposée ici doit correspondre à un canal `ipcMain.handle` précis et
// n'accepter/retourner que des données sérialisables — jamais d'objet Node
// (fs, child_process...) ni de référence directe.
contextBridge.exposeInMainWorld('despote', {
  getVersion: (): Promise<string> => ipcRenderer.invoke('app:getVersion'),
  dbHealth: (): Promise<{ encrypted: boolean; tables: string[]; trackCount: number }> =>
    ipcRenderer.invoke('db:health'),
  authStatus: (): Promise<{ connected: boolean }> => ipcRenderer.invoke('auth:status'),
  authLogin: (): Promise<{ connected: boolean }> => ipcRenderer.invoke('auth:login'),
  authLogout: (): Promise<{ connected: boolean }> => ipcRenderer.invoke('auth:logout'),
  importFromSpotify: (): Promise<{
    playlistsImported: number
    playlistsSkipped: { name: string; reason: string }[]
    totalTracksInLibrary: number
  }> => ipcRenderer.invoke('library:importFromSpotify'),
})
