export {}

type DesktopProjectStatus = 'waiting_audio' | 'waiting_json' | 'downloading' | 'processing' | 'ready' | 'failed'
type DesktopProject = {
  id: string
  name: string
  sourceType: 'local' | 'url'
  status: DesktopProjectStatus
  createdAt: string
  updatedAt: string
  jsonFilename?: string
  audioFilename?: string
  sourceUrl?: string
  audioUrl?: string
  error?: string
  artifacts: Array<{ id: string; type: 'draft' | 'commit' | 'export'; filename: string; createdAt: string }>
}
type DesktopProjectOpenResult = { project: DesktopProject; corpus: unknown }
type DesktopStageResult = { pending?: DesktopProject; opened?: DesktopProjectOpenResult }

declare global {
  interface Window {
    annotationDesktop: {
      getStorageLocation: () => Promise<string>
      pickStorageLocation: () => Promise<string | null>
      listProjects: () => Promise<DesktopProject[]>
      pickProjectFile: (kind: 'json' | 'audio') => Promise<{ path: string; name: string } | null>
      stageProjectFile: (kind: 'json' | 'audio', sourcePath: string, pendingId?: string) => Promise<DesktopStageResult>
      openProject: (id: string) => Promise<DesktopProjectOpenResult>
      saveProjectJson: (id: string, type: 'draft' | 'commit' | 'export', turns: unknown) => Promise<{ success: boolean; filename: string; path: string }>
      downloadAudioUrl: (audioUrl: string) => Promise<{ success: false; code: string; error: string; project: DesktopProject }>
      listApiKeys: () => Promise<Array<{ id: string; name: string; maskedKey: string; active: boolean }>>
      addApiKey: (name: string, key: string) => Promise<Array<{ id: string; name: string; maskedKey: string; active: boolean }>>
      activateApiKey: (id: string) => Promise<Array<{ id: string; name: string; maskedKey: string; active: boolean }>>
      revealApiKey: (id: string) => Promise<string>
    }
  }
}
