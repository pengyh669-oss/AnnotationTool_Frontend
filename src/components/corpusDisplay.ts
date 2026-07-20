import type { ParsedCorpusTurn } from '@/types/corpus'

export interface CorpusDisplayItem {
  turn: ParsedCorpusTurn
  mergedAnnotationTurns: ParsedCorpusTurn[]
}

/**
 * A warning turn can be visually attached to the previous turn when every
 * non-whitespace character in its source text belongs to a parsed annotation.
 * This deliberately inspects the parser ranges without changing either turn.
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

export function buildCorpusDisplayItems(
  turns: ParsedCorpusTurn[],
  editingTurnId: string | null = null,
): CorpusDisplayItem[] {
  const items: CorpusDisplayItem[] = []

  for (const turn of turns) {
    const previous = items.at(-1)
    if (
      previous
      && turn.id !== editingTurnId
      && isStandaloneWarningAnnotationTurn(turn)
    ) {
      previous.mergedAnnotationTurns.push(turn)
      continue
    }

    items.push({ turn, mergedAnnotationTurns: [] })
  }

  return items
}
