import { defineStore } from 'pinia'
import type { CorpusStatus, ParsedCorpusTurn, RawCorpusInput } from '@/types/corpus'
import { normalizeCorpus } from '@/parsers/corpusNormalizer'
import { parseLinguisticText } from '@/parsers/linguisticParser'
import { collectCorpusWarnings } from '@/parsers/corpusValidator'

function normalizeAnnotationLabels(
  annotation: string | string[] | null,
  cleanText: string,
): string[] {
  if (annotation === null) return []
  if (Array.isArray(annotation)) return annotation.map(item => String(item))

  const trimmed = annotation.trim()
  if (!trimmed) return []

  const separated = trimmed.split(/[\s,，;；|/]+/).filter(Boolean)
  if (separated.length > 1) return separated

  const annotationChars = Array.from(trimmed)
  if (annotationChars.length === Array.from(cleanText).length) return annotationChars

  return [trimmed]
}

export const useCorpusStore = defineStore('corpus', {
  state: () => ({
    turns: [] as ParsedCorpusTurn[],
    activeTurnId: null as string | null,
    editingTurnId: null as string | null,
    hasUnsavedChanges: false,
    dirtyIds: [] as string[],
    savingIds: [] as string[],
    problemIds: [] as string[],
  }),

  getters: {
    activeTurn(state) {
      return state.turns.find(turn => turn.id === state.activeTurnId) ?? null
    },

    allWarnings(state) {
      return collectCorpusWarnings(state.turns)
    },
  },

  actions: {
    loadCorpus(rawInput: RawCorpusInput) {
      this.turns = normalizeCorpus(rawInput, 'mock-corpus')
      this.problemIds = this.turns
        .filter(turn => turn.warnings.length > 0)
        .map(turn => turn.id)
      this.activeTurnId = this.turns[0]?.id ?? null
    },

    setActiveTurnByTime(currentTime: number) {
      const active = [...this.turns].reverse().find(turn => {
        if (turn.startTime === null || turn.endTime === null) return false
        return turn.startTime <= currentTime && currentTime < turn.endTime
      })

      if (active && active.id !== this.activeTurnId) {
        this.activeTurnId = active.id
      }
    },

    setEditingTurn(turnId: string | null) {
      this.editingTurnId = turnId
    },

    updateRawText(turnId: string, rawText: string) {
      const turn = this.turns.find(item => item.id === turnId)
      if (!turn) return

      const parsed = parseLinguisticText(rawText, turn.line)

      turn.rawText = rawText
      turn.cleanText = parsed.cleanText
      turn.annotationLabels = normalizeAnnotationLabels(turn.annotation, parsed.cleanText)
      turn.tags = parsed.tags
      turn.warnings = parsed.warnings
      turn.status = parsed.warnings.length > 0 ? 'problem' : turn.status

      if (!this.dirtyIds.includes(turnId)) {
        this.dirtyIds.push(turnId)
      }

      this.problemIds = this.turns
        .filter(item => item.warnings.length > 0)
        .map(item => item.id)
      this.hasUnsavedChanges = true
    },

    setTurnStatus(turnId: string, status: CorpusStatus) {
      const turn = this.turns.find(item => item.id === turnId)
      if (!turn) return

      turn.status = status

      if (!this.dirtyIds.includes(turnId)) {
        this.dirtyIds.push(turnId)
      }

      this.hasUnsavedChanges = true
    },
  },
})
