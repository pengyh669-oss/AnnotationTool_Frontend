import type {
  CorpusWarning,
  ParsedCorpusTurn,
  RawCorpusInput,
  RawCorpusLine,
  RawCorpusTurnGroup,
} from '@/types/corpus'
import { parseLinguisticText } from '@/parsers/linguisticParser'
import { parseTimepointCodeToSeconds, parseTimeToSeconds } from '@/parsers/timeParser'

interface NormalizedRawLine extends RawCorpusLine {
  time: string | null
  speaker: string | null
  turnId: string | null
  contentIndex: number | null
  startTimeOverride: number | null
  annotation: string | string[] | null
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

function pickAnnotation(
  item: {
    annotation?: string | string[] | null
    annoation?: string | string[] | null
  },
): string | string[] | null {
  return item.annotation ?? item.annoation ?? null
}

function normalizeAnnotationLabels(
  annotation: string | string[] | null,
  cleanText: string,
): string[] {
  if (annotation === null) return []

  if (Array.isArray(annotation)) {
    return annotation.map(item => String(item))
  }

  const trimmed = annotation.trim()
  if (!trimmed) return []

  const separated = trimmed.split(/[\s,，;；|/]+/).filter(Boolean)
  if (separated.length > 1) return separated

  const annotationChars = Array.from(trimmed)
  const textChars = Array.from(cleanText)
  if (annotationChars.length === textChars.length) return annotationChars

  return [trimmed]
}

function flattenCorpusInput(rawInput: RawCorpusInput): NormalizedRawLine[] {
  if (rawInput.length === 0) return []

  const firstItem = rawInput[0]
  if (!isTurnGroup(firstItem)) {
    return (rawInput as RawCorpusLine[]).map(item => ({
      ...item,
      time: item.time ?? null,
      speaker: item.speaker ?? null,
      turnId: null,
      contentIndex: null,
      startTimeOverride: null,
      annotation: pickAnnotation(item),
    }))
  }

  const groups = rawInput as RawCorpusTurnGroup[]

  return groups.flatMap((group, groupIndex): NormalizedRawLine[] => {
    const groupStartTime = parseTimeToSeconds(group.time)
    const nextGroupStartTime = groups
      .slice(groupIndex + 1)
      .map(nextGroup => parseTimeToSeconds(nextGroup.time))
      .find(nextTime => {
        return groupStartTime !== null && nextTime !== null && nextTime > groupStartTime
      })

    const contentCount = Math.max(group.contents.length, 1)
    const availableDuration =
      groupStartTime !== null && nextGroupStartTime !== undefined && nextGroupStartTime !== null
        ? nextGroupStartTime - groupStartTime
        : contentCount
    const step = Math.max(availableDuration / contentCount, 0.25)

    return group.contents.map((content, contentIndex) => ({
      line: content.line,
      time: group.time,
      speaker: group.speaker,
      text: content.text,
      turnId: group.turn_id,
      contentIndex,
      startTimeOverride:
        groupStartTime === null ? null : groupStartTime + contentIndex * step,
      annotation: pickAnnotation(content) ?? pickAnnotation(group),
    }))
  })
}

export function normalizeCorpus(
  rawInput: RawCorpusInput,
  corpusId = 'mock-corpus',
): ParsedCorpusTurn[] {
  const rawLines = flattenCorpusInput(rawInput)
  let lastSpeaker: string | null = null
  let lastValidStartTime: number | null = null
  let groupNumber = 0
  let currentGroupId = `${corpusId}-group-0`

  const turns = rawLines.map((rawLine): ParsedCorpusTurn => {
    const parsedRawTime = parseTimeToSeconds(rawLine.time)
    const parsedTimepoint = parseTimepointCodeToSeconds(rawLine.line)
    const parsedTime = rawLine.startTimeOverride ?? parsedRawTime ?? parsedTimepoint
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
          '当前时间戳早于上一有效时间戳，请检查人工标注。',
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
      annotation: rawLine.annotation,
      annotationLabels: normalizeAnnotationLabels(rawLine.annotation, parsedText.cleanText),
      tags: parsedText.tags,
      groupId: currentGroupId,
      status,
      warnings,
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
