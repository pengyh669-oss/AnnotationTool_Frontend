import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('annotationDesktop', {
  getStartupStatus: () => ipcRenderer.invoke('startup:get-status'),
  notifyStartupUiReady: () => ipcRenderer.invoke('startup:ui-ready'),
  onStartupStatus: (callback: (status: unknown) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, status: unknown) => callback(status)
    ipcRenderer.on('startup:status', listener)
    return () => ipcRenderer.removeListener('startup:status', listener)
  },
  getStorageLocation: () => ipcRenderer.invoke('settings:get-storage'),
  pickStorageLocation: () => ipcRenderer.invoke('settings:pick-storage'),
  listProjects: () => ipcRenderer.invoke('projects:list'),
  pickProjectFile: (kind: 'json' | 'audio') => ipcRenderer.invoke('projects:pick-file', kind),
  stageProjectFile: (kind: 'json' | 'audio', sourcePath: string, pendingId?: string) => ipcRenderer.invoke('projects:stage-file', kind, sourcePath, pendingId),
  openProject: (id: string) => ipcRenderer.invoke('projects:open', id),
  getProjectAudioPeaks: (audioUrl: string) => ipcRenderer.invoke('projects:audio-peaks', audioUrl),
  onProjectAudioPeaksUpdated: (callback: (payload: unknown) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: unknown) => callback(payload)
    ipcRenderer.on('projects:audio-peaks-updated', listener)
    return () => ipcRenderer.removeListener('projects:audio-peaks-updated', listener)
  },
  removeProject: (id: string) => ipcRenderer.invoke('projects:remove', id),
  saveProjectJson: (id: string, type: 'draft' | 'commit' | 'export', payload?: unknown) => ipcRenderer.invoke('projects:save-json', id, type, payload),
  downloadAudioUrl: (audioUrl: string) => ipcRenderer.invoke('projects:download-url', audioUrl),
  openVolcengineApiKeyConsole: () => ipcRenderer.invoke('keys:open-volcengine-console'),
  listApiKeys: () => ipcRenderer.invoke('keys:list'),
  addApiKey: (name: string, key: string, provider: 'volcengine-asr' | 'generic') => ipcRenderer.invoke('keys:add', name, key, provider),
  updateApiKeyProvider: (id: string, provider: 'volcengine-asr' | 'generic') => ipcRenderer.invoke('keys:update-provider', id, provider),
  activateApiKey: (id: string) => ipcRenderer.invoke('keys:activate', id),
  removeApiKey: (id: string) => ipcRenderer.invoke('keys:remove', id),
  revealApiKey: (id: string) => ipcRenderer.invoke('keys:reveal', id),
})
