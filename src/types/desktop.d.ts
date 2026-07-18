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
type DesktopApiKeyProvider = 'volcengine-asr' | 'generic'
type DesktopApiKey = {
  id: string
  name: string
  provider: DesktopApiKeyProvider
  model?: string
  maskedKey: string
  active: boolean
}
type DesktopStartupStatus = {
  phase: 'starting' | 'migrating' | 'ready'
  current: number
  total: number
  message: string
}

declare global {
  interface Window {
    annotationDesktop: {
      getStartupStatus: () => Promise<DesktopStartupStatus>
      notifyStartupUiReady: () => Promise<void>
      onStartupStatus: (callback: (status: DesktopStartupStatus) => void) => () => void
      getStorageLocation: () => Promise<string>
      pickStorageLocation: () => Promise<string | null>
      listProjects: () => Promise<DesktopProject[]>
      pickProjectFile: (kind: 'json' | 'audio') => Promise<{ path: string; name: string } | null>
      stageProjectFile: (kind: 'json' | 'audio', sourcePath: string, pendingId?: string) => Promise<DesktopStageResult>
      openProject: (id: string) => Promise<DesktopProjectOpenResult>
      getProjectAudioPeaks: (audioUrl: string) => Promise<{ success: boolean; duration?: number; peaks?: number[][]; error?: string }>
      removeProject: (id: string) => Promise<void>
      saveProjectJson: (id: string, type: 'draft' | 'commit' | 'export', turns: unknown) => Promise<{ success: boolean; filename: string; path: string }>
      downloadAudioUrl: (audioUrl: string) => Promise<
        | { success: true; reused: boolean; project: DesktopProject; corpus: unknown }
        | { success: false; code: string; error: string; project: DesktopProject }
      >
      openVolcengineApiKeyConsole: () => Promise<void>
      listApiKeys: () => Promise<DesktopApiKey[]>
      addApiKey: (name: string, key: string, provider: DesktopApiKeyProvider) => Promise<DesktopApiKey[]>
      updateApiKeyProvider: (id: string, provider: DesktopApiKeyProvider) => Promise<DesktopApiKey[]>
      activateApiKey: (id: string) => Promise<DesktopApiKey[]>
      removeApiKey: (id: string) => Promise<DesktopApiKey[]>
      revealApiKey: (id: string) => Promise<string>
    }
  }
}
