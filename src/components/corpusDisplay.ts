import type { ParsedCorpusTurn } from '@/types/corpus'
import { isStandaloneWarningAnnotationTurn, isTurnAttachedToPrevious } from '@/parsers/turnDisplay'

export { isStandaloneWarningAnnotationTurn, isTurnAttachedToPrevious } from '@/parsers/turnDisplay'

export interface CorpusDisplayItem {
  turn: ParsedCorpusTurn
  mergedAnnotationTurns: ParsedCorpusTurn[]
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
      && isTurnAttachedToPrevious(turn, previous.turn)
    ) {
      previous.mergedAnnotationTurns.push(turn)
      continue
    }

    items.push({ turn, mergedAnnotationTurns: [] })
  }

  return items
}
