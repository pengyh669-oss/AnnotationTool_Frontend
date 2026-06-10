import type { CorpusWarning, ParsedCorpusTurn } from '@/types/corpus'
import { formatTimepointCode } from '@/parsers/timeParser'

export function collectCorpusWarnings(turns: ParsedCorpusTurn[]): CorpusWarning[] {
  const warnings = turns.flatMap(turn => turn.warnings)
  const seenTimepoints = new Set<number>()

  for (const turn of turns) {
    if (seenTimepoints.has(turn.line)) {
      warnings.push({
        id: `duplicate-timepoint-${turn.line}`,
        line: turn.line,
        type: 'DUPLICATE_LINE',
        message: `重复时间点：${formatTimepointCode(turn.line)}`,
      })
    }

    seenTimepoints.add(turn.line)
  }

  return warnings
}
