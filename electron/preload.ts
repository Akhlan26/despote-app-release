import { contextBridge, ipcRenderer } from 'electron'

// Seule porte d'entrée du renderer vers le main process. Chaque méthode
// exposée ici doit correspondre à un canal `ipcMain.handle` précis et
// n'accepter/retourner que des données sérialisables — jamais d'objet Node
// (fs, child_process...) ni de référence directe.
contextBridge.exposeInMainWorld('despote', {
  getVersion: (): Promise<string> => ipcRenderer.invoke('app:getVersion'),
})
