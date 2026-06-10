import axios from 'axios'
import type { ParsedCorpusTurn } from '@/types/corpus'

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
