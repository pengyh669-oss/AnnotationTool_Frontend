import axios from 'axios'

export interface UploadResult {
  success: boolean
  data?: {
    files: string[]
    directory: string
    audioDirectory?: string
    historyDirectory?: string
    audioHistoryDirectory?: string
    jsonFile?: string
    jsonPath?: string
    audioFile?: string
    audioPath?: string
  }
  error?: string
}

export type UploadKind = 'json' | 'audio'

/**
 * 上传一组文件到服务端 public/data/ 目录
 * @param files - 用户选择的文件列表
 * @param onProgress - 上传进度回调 (0-100)
 */
export async function uploadFiles(
  files: File[],
  onProgress?: (percent: number) => void,
  kind?: UploadKind,
): Promise<UploadResult> {
  const formData = new FormData()

  if (kind) {
    formData.append('kind', kind)
  }

  for (const file of files) {
    formData.append('files', file, file.name)
  }

  const response = await axios.post<UploadResult>('/api/upload', formData, {
    headers: {
      'Content-Type': 'multipart/form-data',
    },
    onUploadProgress: (progressEvent) => {
      if (onProgress && progressEvent.total) {
        const percent = Math.round((progressEvent.loaded * 100) / progressEvent.total)
        onProgress(percent)
      }
    },
  })

  return response.data
}

export async function commitUploadPair(jsonFile: string, audioFile: string): Promise<UploadResult> {
  const response = await axios.post<UploadResult>('/api/upload/pair', {
    jsonFile,
    audioFile,
  })

  return response.data
}
