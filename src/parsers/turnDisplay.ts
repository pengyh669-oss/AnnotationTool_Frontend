import type { ParsedCorpusTurn } from '@/types/corpus'

/**
 * A warning turn is visually attached to the preceding visible text block when
 * every non-whitespace character in its source text belongs to a parsed tag.
 */
export function isStandaloneWarningAnnotationTurn(turn: ParsedCorpusTurn) {
  if (turn.warnings.length === 0 || turn.tags.length === 0 || turn.rawText.trim() === '') {
    return false
  }

  const covered = new Array<boolean>(turn.rawText.length).fill(false)
  for (const tag of turn.tags) {
    const start = Math.max(0, tag.rawStartIndex)
    const end = Math.min(turn.rawText.length - 1, tag.rawEndIndex)
    for (let index = start; index <= end; index += 1) covered[index] = true
  }

  for (let index = 0; index < turn.rawText.length; index += 1) {
    if (!/\s/u.test(turn.rawText[index]) && !covered[index]) return false
  }
  return true
}

export function isTurnAttachedToPrevious(
  turn: ParsedCorpusTurn,
  previous: ParsedCorpusTurn | undefined,
) {
  return Boolean(
    previous
    && turn.rawTime !== null
    && turn.rawTime === previous.rawTime
    && isStandaloneWarningAnnotationTurn(turn),
  )
}
