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

export interface GeneratedAnnotationData {
  jsonFile: string
  jsonPath: string
  audioFile: string
  audioPath: string
}

export type AnnotationGenerationResult =
  | {
      success: true
      data: GeneratedAnnotationData
    }
  | {
      success: false
      code: string
      error: string
    }

/**
 * 只向后台提交音频 URL，由后台获取远程音频并调用 LLM 生成标注。
 */
export async function generateAnnotationFromAudioUrl(
  audioUrl: string,
): Promise<AnnotationGenerationResult> {
  if (window.annotationDesktop) {
    return window.annotationDesktop.downloadAudioUrl(audioUrl)
  }

  try {
    const response = await axios.post<AnnotationGenerationResult>('/api/annotation/generate', {
      audioUrl,
    })

    return response.data
  } catch (error) {
    if (axios.isAxiosError<{ error?: string; code?: string }>(error)) {
      return {
        success: false,
        code: error.response?.data?.code || 'GENERATION_FAILED',
        error: error.response?.data?.error || '无法连接 AI 标注后台，请检查后台服务',
      }
    }

    return {
      success: false,
      code: 'GENERATION_FAILED',
      error: error instanceof Error ? error.message : 'AI 标注生成失败',
    }
  }
}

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
