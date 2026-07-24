import axios from 'axios'
import type { CorpusSidecar, ParsedCorpusTurn, RawCorpusInput } from '@/types/corpus'

export interface UploadHistoryItem {
  filename: string
  path: string
  audioFilename?: string
  audioPath?: string
  uploadedAt: string
  committedAt?: string
  variant?: 'source' | 'draft'
  sourceFilename?: string
  sourcePath?: string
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

export async function fetchCorpusSidecar(filePath: string): Promise<CorpusSidecar | null> {
  try {
    const response = await axios.get<CorpusSidecar>(`${filePath}.annotation-state.json`, {
      headers: { 'Cache-Control': 'no-cache' },
      params: { t: Date.now() },
    })
    return response.data?.version === 1 && Array.isArray(response.data.turns) ? response.data : null
  } catch {
    return null
  }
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

export interface AudioPeaksResult {
  audioId?: string
  state: 'processing' | 'ready' | 'failed'
  quality: 'none' | 'final'
  engine?: 'praat'
  duration?: number
  peaks?: number[][]
  error?: string
}

export async function fetchAudioPeaks(audioPath: string): Promise<AudioPeaksResult> {
  if (audioPath.startsWith('annotation-audio://') && window.annotationDesktop?.getProjectAudioPeaks) {
    return window.annotationDesktop.getProjectAudioPeaks(audioPath)
  }
  const response = await axios.get<{
    success: boolean
    engine?: 'praat'
    duration?: number
    peaks?: number[][]
    error?: string
  }>('/api/audio/peaks', {
    params: {
      path: audioPath,
      t: Date.now(),
    },
  })
  return response.data.success && response.data.engine === 'praat'
    ? {
        state: 'ready',
        quality: 'final',
        engine: 'praat',
        duration: response.data.duration,
        peaks: response.data.peaks,
      }
    : { state: 'failed', quality: 'none', error: response.data.error }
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

export interface CorpusExportResult {
  success: boolean
  filename?: string
  path?: string
  committedAt?: string
  historyCleared?: boolean
  removedHistoryPaths?: string[]
  error?: string
}

export async function exportAnnotatedCorpus(
  sourceFilename: string,
  sourcePath: string,
  turns: ParsedCorpusTurn[],
): Promise<CorpusExportResult> {
  const response = await axios.post<CorpusExportResult>('/api/corpus/export', {
    sourceFilename,
    sourcePath,
    turns: turns.map(turn => ({
      time: turn.rawTime,
      speaker: turn.speaker,
      text: turn.rawText,
      status: turn.status,
    })),
  })
  return response.data
}

function serializeTurns(turns: ParsedCorpusTurn[]) {
  return turns.map(turn => ({
    time: turn.rawTime,
    speaker: turn.speaker,
    text: turn.rawText,
    status: turn.status,
  }))
}

export async function saveCorpusDraft(
  sourceFilename: string,
  sourcePath: string,
  turns: ParsedCorpusTurn[],
  sidecar: CorpusSidecar,
): Promise<CorpusExportResult> {
  const response = await axios.post<CorpusExportResult>('/api/corpus/draft', {
    sourceFilename,
    sourcePath,
    turns: serializeTurns(turns),
    sidecar,
  })
  return response.data
}

export async function commitCorpusChanges(
  sourceFilename: string,
  sourcePath: string,
  turns: ParsedCorpusTurn[],
  sidecar: CorpusSidecar,
): Promise<CorpusExportResult> {
  const response = await axios.post<CorpusExportResult>('/api/corpus/commit', {
    sourceFilename,
    sourcePath,
    turns: serializeTurns(turns),
    sidecar,
  })
  return response.data
}

export async function saveTurnMock(turn: ParsedCorpusTurn) {
  console.log('mock save turn', turn)
  return Promise.resolve({ success: true })
}
