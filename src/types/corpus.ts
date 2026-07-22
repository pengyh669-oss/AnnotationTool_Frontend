export interface RawCorpusLine {
  line?: number
  time?: string | null
  speaker?: string | null
  text: string
}

export interface RawCorpusContentLine {
  line?: number
  text: string
}

export interface RawCorpusTurnGroup {
  turn_id: string
  time: string | null
  speaker: string | null
  contents: RawCorpusContentLine[]
}

export type RawCorpusInput = RawCorpusLine[] | RawCorpusTurnGroup[]

export type CorpusStatus = 'unchecked' | 'checked' | 'problem'
export type TurnOrigin = 'source' | 'user-added'
export type UndoOperationType =
  | 'body-text'
  | 'annotation'
  | 'speaker'
  | 'insert-block'
  | 'delete-block'
  | 'split-block'
  | 'merge-block'

export interface PersistedTurnMeta {
  stableId: string
  origin: TurnOrigin
  committedModified: boolean
  pending: boolean
}

export interface CorpusSidecar {
  version: 1
  turns: PersistedTurnMeta[]
}

export type LinguisticTagType =
  | 'overlap'
  | 'latching'
  | 'elongation'
  | 'microPause'
  | 'shortPause'
  | 'mediumPause'
  | 'longPause'
  | 'timedPause'
  | 'prosody'
  | 'laughter'
  | 'nonverbal'
  | 'breathing'
  | 'glottalStop'
  | 'uncertain'
  | 'cutoff'
  | 'unknown'

export interface LinguisticTag {
  id: string
  type: LinguisticTagType
  symbol: string
  description: string
  startIndex: number
  endIndex: number
  rawStartIndex: number
  rawEndIndex: number
  startTime?: number | null
  endTime?: number | null
}

export type CorpusWarningType =
  | 'TIME_BACKWARD'
  | 'INVALID_TIME'
  | 'UNKNOWN_SYMBOL'
  | 'UNCLOSED_PROSODY'
  | 'EMPTY_TEXT'
  | 'INVALID_REGION'
  | 'DUPLICATE_LINE'

export interface CorpusWarning {
  id: string
  line: number
  type: CorpusWarningType
  message: string
}

export interface ParsedCorpusTurn {
  id: string
  line: number
  turnId: string | null
  contentIndex: number | null
  rawTime: string | null
  startTime: number | null
  endTime: number | null
  speaker: string | null
  resolvedSpeaker: string | null
  rawText: string
  cleanText: string
  tags: LinguisticTag[]
  groupId: string
  status: CorpusStatus
  warnings: CorpusWarning[]
  origin: TurnOrigin
  committedModified: boolean
}
