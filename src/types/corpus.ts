export interface RawCorpusLine {
  line: number
  time?: string | null
  speaker?: string | null
  text: string
  annotation?: string | string[] | null
  annoation?: string | string[] | null
}

export interface RawCorpusContentLine {
  line: number
  text: string
  annotation?: string | string[] | null
  annoation?: string | string[] | null
}

export interface RawCorpusTurnGroup {
  turn_id: string
  time: string | null
  speaker: string | null
  annotation?: string | string[] | null
  annoation?: string | string[] | null
  contents: RawCorpusContentLine[]
}

export type RawCorpusInput = RawCorpusLine[] | RawCorpusTurnGroup[]

export type CorpusStatus = 'unchecked' | 'checked' | 'problem'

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
  annotation: string | string[] | null
  annotationLabels: string[]
  tags: LinguisticTag[]
  groupId: string
  status: CorpusStatus
  warnings: CorpusWarning[]
}
