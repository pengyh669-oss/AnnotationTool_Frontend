import axios from 'axios'
import type { ParsedCorpusTurn, RawCorpusInput } from '@/types/corpus'

export interface UploadHistoryItem {
  filename: string
  path: string
  audioFilename?: string
  audioPath?: string
  uploadedAt: string
}

/**
 * 从 public/data/ 路径动态加载上传的语料 JSON 文件
 * @param filename - 文件名（如 "my_corpus.json"）
 */
export async function fetchCorpusFile(filename: string): Promise<RawCorpusInput> {
  const response = await axios.get<RawCorpusInput>(`/data/${encodeURIComponent(filename)}`)
  return response.data
}

export async function fetchCorpusByPath(filePath: string): Promise<RawCorpusInput> {
  const response = await axios.get<RawCorpusInput>(filePath)
  return response.data
}

export async function fetchUploadHistory(): Promise<UploadHistoryItem[]> {
  try {
    const response = await axios.get<UploadHistoryItem[]>('/old_data/history.json', {
      headers: {
        'Cache-Control': 'no-cache',
      },
      params: {
        t: Date.now(),
      },
    })
    return Array.isArray(response.data) ? response.data : []
  } catch {
    return []
  }
}

export async function saveTurn(turn: ParsedCorpusTurn) {
  return axios.post('/api/corpus/update', {
    id: turn.id,
    line: turn.line,
    time: turn.rawTime,
    speaker: turn.speaker,
    text: turn.rawText,
    status: turn.status,
  })
}

export async function saveBatch(turns: ParsedCorpusTurn[]) {
  return axios.post('/api/corpus/batch-update', {
    turns: turns.map(turn => ({
      id: turn.id,
      line: turn.line,
      time: turn.rawTime,
      speaker: turn.speaker,
      text: turn.rawText,
      status: turn.status,
    })),
  })
}

export async function saveTurnMock(turn: ParsedCorpusTurn) {
  console.log('mock save turn', turn)
  return Promise.resolve({ success: true })
}
