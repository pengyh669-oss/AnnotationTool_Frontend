import { defineStore } from 'pinia'
import type { CorpusStatus, ParsedCorpusTurn, RawCorpusInput } from '@/types/corpus'
import type { AnnotationSymbolOption } from '@/parsers/annotationSymbols'
import { normalizeCorpus } from '@/parsers/corpusNormalizer'
import { getAnnotationType } from '@/parsers/annotationSymbols'
import { parseLinguisticText } from '@/parsers/linguisticParser'
import { collectCorpusWarnings } from '@/parsers/corpusValidator'

export const useCorpusStore = defineStore('corpus', {
  state: () => ({
    turns: [] as ParsedCorpusTurn[],
    activeTurnId: null as string | null,
    editingTurnId: null as string | null,
    lastModifiedTurnId: null as string | null,
    hasUnsavedChanges: false,
    dirtyIds: [] as string[],
    savingIds: [] as string[],
    problemIds: [] as string[],
    recentAnnotationSymbols: [] as AnnotationSymbolOption[],
    pendingAnnotationSymbol: null as ({ symbol: string; requestId: number } | null),
    annotationInsertRequestId: 0,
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
      this.editingTurnId = null
      this.lastModifiedTurnId = null
      this.dirtyIds = []
      this.hasUnsavedChanges = false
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

    recordAnnotationSymbol(symbol: string, tagType = getAnnotationType(symbol)) {
      const trimmed = symbol.trim()
      if (!trimmed) return

      this.recentAnnotationSymbols = [
        { symbol: trimmed, tagType },
        ...this.recentAnnotationSymbols.filter(item => item.symbol !== trimmed),
      ].slice(0, 8)
    },

    requestAnnotationSymbolInsert(symbol: string) {
      const trimmed = symbol.trim()
      if (!trimmed) return

      this.recordAnnotationSymbol(trimmed)
      this.annotationInsertRequestId += 1
      this.pendingAnnotationSymbol = {
        symbol: trimmed,
        requestId: this.annotationInsertRequestId,
      }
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
      this.lastModifiedTurnId = turnId
    },

    replaceTurnWithLines(turnId: string, rawText: string, speaker: string | null) {
      const index = this.turns.findIndex(item => item.id === turnId)
      if (index === -1) return

      const original = this.turns[index]
      const lines = rawText.split(/\r?\n/)

      if (lines.length === 1) {
        this.updateRawText(turnId, lines[0])
        this.updateSpeaker(turnId, speaker)
        return
      }

      const occupiedIds = new Set(this.turns.map(turn => turn.id))
      const nextTurns = lines.map((text, lineIndex) => {
        const id = lineIndex === 0
          ? original.id
          : this.createSplitTurnId(original.id, lineIndex + 1, occupiedIds)
        const parsed = parseLinguisticText(text, original.line + lineIndex / 1000)

        occupiedIds.add(id)
        return {
          ...original,
          id,
          line: original.line + lineIndex / 1000,
          contentIndex: original.contentIndex === null
            ? lineIndex
            : original.contentIndex + lineIndex / 1000,
          speaker,
          resolvedSpeaker: speaker,
          rawText: text,
          cleanText: parsed.cleanText,
          tags: parsed.tags,
          warnings: parsed.warnings,
          status: parsed.warnings.length > 0 ? 'problem' : original.status,
        }
      })

      this.turns.splice(index, 1, ...nextTurns)
      for (const turn of nextTurns) {
        if (!this.dirtyIds.includes(turn.id)) this.dirtyIds.push(turn.id)
      }
      this.problemIds = this.turns
        .filter(item => item.warnings.length > 0)
        .map(item => item.id)
      this.hasUnsavedChanges = true
      this.lastModifiedTurnId = nextTurns.at(-1)?.id ?? turnId
    },

    insertParallelTurn(turnId: string, position: 'before' | 'after') {
      const index = this.turns.findIndex(item => item.id === turnId)
      if (index === -1) return null

      const original = this.turns[index]
      const id = this.createParallelTurnId(original.id)
      const line = this.createParallelLine(original.line)
      const parallelTurn: ParsedCorpusTurn = {
        ...original,
        id,
        line,
        contentIndex: original.contentIndex === null
          ? null
          : original.contentIndex + (line - original.line),
        speaker: null,
        resolvedSpeaker: null,
        rawText: '',
        cleanText: '',
        tags: [],
        warnings: [],
        status: 'unchecked',
      }

      this.turns.splice(position === 'before' ? index : index + 1, 0, parallelTurn)
      this.dirtyIds.push(id)
      this.hasUnsavedChanges = true
      this.lastModifiedTurnId = id
      return id
    },

    splitTurnIntoParallel(
      turnId: string,
      originalRawText: string,
      parallelRawText: string,
      speaker: string | null,
    ) {
      const index = this.turns.findIndex(item => item.id === turnId)
      if (index === -1 || !parallelRawText) return null

      const original = this.turns[index]
      const originalParsed = parseLinguisticText(originalRawText, original.line)
      const id = this.createParallelTurnId(original.id)
      const line = this.createParallelLine(original.line)
      const parallelParsed = parseLinguisticText(parallelRawText, line)

      original.speaker = speaker
      original.resolvedSpeaker = speaker
      original.rawText = originalRawText
      original.cleanText = originalParsed.cleanText
      original.tags = originalParsed.tags
      original.warnings = originalParsed.warnings
      original.status = originalParsed.warnings.length > 0 ? 'problem' : original.status

      const parallelTurn: ParsedCorpusTurn = {
        ...original,
        id,
        line,
        contentIndex: original.contentIndex === null
          ? null
          : original.contentIndex + (line - original.line),
        rawText: parallelRawText,
        cleanText: parallelParsed.cleanText,
        tags: parallelParsed.tags,
        warnings: parallelParsed.warnings,
        status: parallelParsed.warnings.length > 0 ? 'problem' : 'unchecked',
      }

      this.turns.splice(index + 1, 0, parallelTurn)
      for (const id of [original.id, parallelTurn.id]) {
        if (!this.dirtyIds.includes(id)) this.dirtyIds.push(id)
      }
      this.problemIds = this.turns
        .filter(item => item.warnings.length > 0)
        .map(item => item.id)
      this.hasUnsavedChanges = true
      this.lastModifiedTurnId = parallelTurn.id
      return parallelTurn.id
    },

    discardTurn(turnId: string) {
      const index = this.turns.findIndex(item => item.id === turnId)
      if (index === -1) return

      this.turns.splice(index, 1)
      this.dirtyIds = this.dirtyIds.filter(id => id !== turnId)
      this.problemIds = this.problemIds.filter(id => id !== turnId)
      this.savingIds = this.savingIds.filter(id => id !== turnId)
      if (this.editingTurnId === turnId) this.editingTurnId = null
      if (this.activeTurnId === turnId) this.activeTurnId = null
      this.hasUnsavedChanges = this.dirtyIds.length > 0
      if (this.lastModifiedTurnId === turnId) this.lastModifiedTurnId = null
    },

    createParallelTurnId(baseId: string) {
      let sequence = 1
      let candidate = `${baseId}-parallel-${sequence}`
      const occupiedIds = new Set(this.turns.map(turn => turn.id))

      while (occupiedIds.has(candidate)) {
        sequence += 1
        candidate = `${baseId}-parallel-${sequence}`
      }

      return candidate
    },

    createParallelLine(baseLine: number) {
      const occupiedLines = new Set(this.turns.map(turn => turn.line))
      let sequence = 1
      let candidate = Number((baseLine + sequence / 1_000_000).toFixed(6))

      while (occupiedLines.has(candidate)) {
        sequence += 1
        candidate = Number((baseLine + sequence / 1_000_000).toFixed(6))
      }

      return candidate
    },

    createSplitTurnId(baseId: string, part: number, occupiedIds: Set<string>) {
      let candidate = `${baseId}-part-${part}`
      let suffix = 2
      while (occupiedIds.has(candidate)) {
        candidate = `${baseId}-part-${part}-${suffix}`
        suffix += 1
      }
      return candidate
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
      this.lastModifiedTurnId = turnId
    },

    setTurnStatus(turnId: string, status: CorpusStatus) {
      const turn = this.turns.find(item => item.id === turnId)
      if (!turn) return

      turn.status = status

      if (!this.dirtyIds.includes(turnId)) {
        this.dirtyIds.push(turnId)
      }

      this.hasUnsavedChanges = true
      this.lastModifiedTurnId = turnId
    },

    markChangesExported() {
      this.dirtyIds = []
      this.hasUnsavedChanges = false
    },
  },
})
