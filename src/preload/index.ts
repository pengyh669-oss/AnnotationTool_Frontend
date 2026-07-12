import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('annotationDesktop', {
  getStorageLocation: () => ipcRenderer.invoke('settings:get-storage'),
  pickStorageLocation: () => ipcRenderer.invoke('settings:pick-storage'),
  listProjects: () => ipcRenderer.invoke('projects:list'),
  pickProjectFile: (kind: 'json' | 'audio') => ipcRenderer.invoke('projects:pick-file', kind),
  createProject: (jsonPath: string, audioPath: string) => ipcRenderer.invoke('projects:create', jsonPath, audioPath),
  listApiKeys: () => ipcRenderer.invoke('keys:list'),
  addApiKey: (name: string, key: string) => ipcRenderer.invoke('keys:add', name, key),
})
