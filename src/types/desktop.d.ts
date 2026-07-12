export {}

declare global {
  interface Window {
    annotationDesktop: {
      getStorageLocation: () => Promise<string>
      pickStorageLocation: () => Promise<string | null>
      listProjects: () => Promise<Array<{ id: string; name: string; createdAt: string; updatedAt: string; jsonFilename: string; audioFilename: string }>>
      pickProjectFile: (kind: 'json' | 'audio') => Promise<{ path: string; name: string } | null>
      createProject: (jsonPath: string, audioPath: string) => Promise<{ id: string; name: string }>
      listApiKeys: () => Promise<Array<{ id: string; name: string; maskedKey: string }>>
      addApiKey: (name: string, key: string) => Promise<Array<{ id: string; name: string; maskedKey: string }>>
    }
  }
}
