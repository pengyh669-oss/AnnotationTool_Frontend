import { defineStore } from 'pinia'
import type { CorpusStatus, ParsedCorpusTurn, RawCorpusInput } from '@/types/corpus'
import { normalizeCorpus } from '@/parsers/corpusNormalizer'
import { parseLinguisticText } from '@/parsers/linguisticParser'
import { collectCorpusWarnings } from '@/parsers/corpusValidator'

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
      this.activeTurnId = null
    },

    setActiveTurnByTime(currentTime: number) {
      const activeStartTime = this.turns.reduce<number | null>((latest, turn) => {
        if (turn.startTime === null || turn.startTime > currentTime) return latest
        if (latest === null || turn.startTime > latest) return turn.startTime
        return latest
      }, null)

      const active = activeStartTime === null
        ? null
        : this.turns.find(turn => turn.startTime === activeStartTime) ?? null

      if ((active?.id ?? null) !== this.activeTurnId) {
        this.activeTurnId = active?.id ?? null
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

    updateSpeaker(turnId: string, speaker: string | null) {
      const turn = this.turns.find(item => item.id === turnId)
      if (!turn) return

      turn.speaker = speaker
      turn.resolvedSpeaker = speaker

      if (!this.dirtyIds.includes(turnId)) {
        this.dirtyIds.push(turnId)
      }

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
