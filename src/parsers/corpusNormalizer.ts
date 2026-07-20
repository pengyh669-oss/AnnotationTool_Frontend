import type {
  CorpusWarning,
  ParsedCorpusTurn,
  RawCorpusInput,
  RawCorpusLine,
  RawCorpusTurnGroup,
} from '@/types/corpus'
import { parseLinguisticText } from '@/parsers/linguisticParser'
import { parseTimeToSeconds } from '@/parsers/timeParser'

interface NormalizedRawLine {
  line: number
  time: string | null
  speaker: string | null
  turnId: string | null
  text: string
  contentIndex: number | null
  startTimeOverride: number | null
}

function makeWarning(
  corpusId: string,
  line: number,
  type: CorpusWarning['type'],
  message: string,
): CorpusWarning {
  return {
    id: `${corpusId}-${line}-${type}`,
    line,
    type,
    message,
  }
}

function isTurnGroup(item: RawCorpusLine | RawCorpusTurnGroup): item is RawCorpusTurnGroup {
  return 'contents' in item && Array.isArray(item.contents)
}

function flattenCorpusInput(rawInput: RawCorpusInput): NormalizedRawLine[] {
  if (rawInput.length === 0) return []

  const firstItem = rawInput[0]
  if (!isTurnGroup(firstItem)) {
    return (rawInput as RawCorpusLine[]).map((item, index) => ({
      line: item.line ?? index + 1,
      time: item.time ?? null,
      speaker: item.speaker ?? null,
      text: item.text,
      turnId: null,
      contentIndex: null,
      startTimeOverride: null,
    }))
  }

  const groups = rawInput as RawCorpusTurnGroup[]

  return groups.flatMap((group, groupIndex): NormalizedRawLine[] => {
    return group.contents.map((content, contentIndex) => ({
      line: content.line ?? (groupIndex + 1) * 1000 + contentIndex + 1,
      time: group.time,
      speaker: group.speaker,
      text: content.text,
      turnId: group.turn_id,
      contentIndex,
      startTimeOverride: null,
    }))
  })
}

/**
 * A line break represents another utterance by the same speaker.  Give every
 * part its own internal line number so it can be edited and annotated as an
 * independent turn, while keeping the original time/speaker metadata.
 */
function expandMultilineTurns(rawLines: NormalizedRawLine[]): NormalizedRawLine[] {
  return rawLines.flatMap(rawLine => {
    const parts = rawLine.text.split(/\r?\n/)
    if (parts.length === 1) return [rawLine]

    return parts.map((text, index) => ({
      ...rawLine,
      line: rawLine.line + index / 1000,
      contentIndex: rawLine.contentIndex === null
        ? index
        : rawLine.contentIndex + index / 1000,
      text,
    }))
  })
}

export function normalizeCorpus(
  rawInput: RawCorpusInput,
  corpusId = 'mock-corpus',
): ParsedCorpusTurn[] {
  const rawLines = expandMultilineTurns(flattenCorpusInput(rawInput))
  let lastSpeaker: string | null = null
  let lastValidStartTime: number | null = null
  let groupNumber = 0
  let currentGroupId = `${corpusId}-group-0`

  const turns = rawLines.map((rawLine): ParsedCorpusTurn => {
    const parsedRawTime = parseTimeToSeconds(rawLine.time)
    const parsedTime = rawLine.startTimeOverride ?? parsedRawTime
    const parsedText = parseLinguisticText(rawLine.text, rawLine.line)
    const warnings: CorpusWarning[] = [...parsedText.warnings]

    if (rawLine.time && parsedRawTime === null) {
      warnings.push(
        makeWarning(corpusId, rawLine.line, 'INVALID_TIME', `非法时间戳：${rawLine.time}`),
      )
    }

    if (
      parsedTime !== null &&
      lastValidStartTime !== null &&
      parsedTime < lastValidStartTime
    ) {
      warnings.push(
        makeWarning(
          corpusId,
          rawLine.line,
          'TIME_BACKWARD',
          '当前时间戳早于上一条有效时间戳，请检查数据顺序。',
        ),
      )
    }

    if (parsedTime !== null) {
      lastValidStartTime = parsedTime
    }

    if (rawLine.speaker) {
      lastSpeaker = rawLine.speaker
    }

    if (rawLine.turnId) {
      currentGroupId = `${corpusId}-${rawLine.turnId}`
    } else if (rawLine.time || rawLine.speaker || groupNumber === 0) {
      groupNumber += 1
      currentGroupId = `${corpusId}-group-${groupNumber}`
    }

    const status = warnings.length > 0 ? 'problem' : 'unchecked'

    return {
      id: rawLine.turnId
        ? `${corpusId}-${rawLine.turnId}-${rawLine.line}-${rawLine.contentIndex ?? 0}`
        : `${corpusId}-${rawLine.line}`,
      line: rawLine.line,
      turnId: rawLine.turnId,
      contentIndex: rawLine.contentIndex,
      rawTime: rawLine.time,
      startTime: parsedTime,
      endTime: null,
      speaker: rawLine.speaker,
      resolvedSpeaker: rawLine.speaker ?? lastSpeaker,
      rawText: rawLine.text,
      cleanText: parsedText.cleanText,
      tags: parsedText.tags,
      groupId: currentGroupId,
      status,
      warnings,
      origin: 'source',
      committedModified: false,
    }
  })

  for (const [index, turn] of turns.entries()) {
    if (turn.startTime === null) continue

    const nextStartTime = turns
      .slice(index + 1)
      .map(nextTurn => nextTurn.startTime)
      .find(nextTime => nextTime !== null && nextTime > turn.startTime)

    turn.endTime = nextStartTime ?? turn.startTime + 1

    if (
      turn.startTime !== null &&
      turn.endTime !== null &&
      turn.endTime <= turn.startTime
    ) {
      turn.warnings.push(
        makeWarning(
          corpusId,
          turn.line,
          'INVALID_REGION',
          '音频区间结束时间必须晚于开始时间。',
        ),
      )
    }

    turn.status = turn.warnings.length > 0 ? 'problem' : turn.status
  }

  return turns
}
