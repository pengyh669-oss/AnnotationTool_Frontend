import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('annotationDesktop', {
  getStorageLocation: () => ipcRenderer.invoke('settings:get-storage'),
  pickStorageLocation: () => ipcRenderer.invoke('settings:pick-storage'),
  listProjects: () => ipcRenderer.invoke('projects:list'),
  pickProjectFile: (kind: 'json' | 'audio') => ipcRenderer.invoke('projects:pick-file', kind),
  stageProjectFile: (kind: 'json' | 'audio', sourcePath: string, pendingId?: string) => ipcRenderer.invoke('projects:stage-file', kind, sourcePath, pendingId),
  openProject: (id: string) => ipcRenderer.invoke('projects:open', id),
  saveProjectJson: (id: string, type: 'draft' | 'commit' | 'export', turns: unknown) => ipcRenderer.invoke('projects:save-json', id, type, turns),
  downloadAudioUrl: (audioUrl: string) => ipcRenderer.invoke('projects:download-url', audioUrl),
  listApiKeys: () => ipcRenderer.invoke('keys:list'),
  addApiKey: (name: string, key: string) => ipcRenderer.invoke('keys:add', name, key),
  activateApiKey: (id: string) => ipcRenderer.invoke('keys:activate', id),
  revealApiKey: (id: string) => ipcRenderer.invoke('keys:reveal', id),
})
