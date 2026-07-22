import { defineStore } from 'pinia'
import type {
  CorpusSidecar,
  CorpusStatus,
  ParsedCorpusTurn,
  PersistedTurnMeta,
  RawCorpusInput,
  UndoOperationType,
} from '@/types/corpus'
import type { AnnotationSymbolOption } from '@/parsers/annotationSymbols'
import { normalizeCorpus } from '@/parsers/corpusNormalizer'
import { getAnnotationType } from '@/parsers/annotationSymbols'
import { parseLinguisticText } from '@/parsers/linguisticParser'
import { collectCorpusWarnings } from '@/parsers/corpusValidator'
import { isTurnAttachedToPrevious } from '@/parsers/turnDisplay'

interface PositionedTurn {
  index: number
  turn: ParsedCorpusTurn
}

interface UndoEntry {
  id: number
  kind: UndoOperationType
  turnId: string
  before: PositionedTurn[]
  afterIds: string[]
  beforeDirtyIds: string[]
  beforeLastModifiedTurnId: string | null
}

export interface TurnEditStep {
  kind: 'body-text' | 'annotation' | 'speaker'
  beforeRawText: string
  beforeSpeaker: string | null
  afterRawText: string
  afterSpeaker: string | null
}

function cloneTurn(turn: ParsedCorpusTurn): ParsedCorpusTurn {
  return {
    ...turn,
    tags: turn.tags.map(tag => ({ ...tag })),
    warnings: turn.warnings.map(warning => ({ ...warning })),
  }
}

function editedTurn(
  turn: ParsedCorpusTurn,
  rawText: string,
  speaker: string | null,
): ParsedCorpusTurn {
  const parsed = parseLinguisticText(rawText, turn.line)
  return {
    ...cloneTurn(turn),
    speaker,
    resolvedSpeaker: speaker,
    rawText,
    cleanText: parsed.cleanText,
    tags: parsed.tags,
    warnings: parsed.warnings,
    status: parsed.warnings.length > 0 ? 'problem' : turn.status,
  }
}

function sameTurnContent(
  turn: ParsedCorpusTurn,
  rawText: string,
  speaker: string | null,
) {
  return turn.rawText === rawText && turn.resolvedSpeaker === speaker
}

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
    undoStack: [] as UndoEntry[],
    undoSequence: 0,
    undoRequestId: 0,
    editingHasLocalHistory: false,
  }),

  getters: {
    activeTurn(state) {
      return state.turns.find(turn => turn.id === state.activeTurnId) ?? null
    },

    allWarnings(state) {
      return collectCorpusWarnings(state.turns)
    },

    canUndo(state) {
      return state.undoStack.length > 0
    },

    pendingChangeCount(state) {
      const ids = new Set(state.dirtyIds)
      for (const entry of state.undoStack) {
        if (entry.kind === 'delete-block') ids.add(entry.turnId)
      }
      return ids.size
    },

    lastUndoEntry(state) {
      return state.undoStack.at(-1) ?? null
    },

    turnRevisionState: state => (turnId: string) => {
      const turn = state.turns.find(item => item.id === turnId)
      if (!turn) return 'clean' as const
      if (state.dirtyIds.includes(turnId)) return 'pending' as const
      return turn.committedModified ? 'committed' as const : 'clean' as const
    },
  },

  actions: {
    loadCorpus(rawInput: RawCorpusInput, sidecar?: CorpusSidecar | null) {
      const normalized = normalizeCorpus(rawInput, 'mock-corpus')
      const occupiedIds = new Set<string>()

      this.turns = normalized.map((turn, index) => {
        const meta = sidecar?.version === 1 ? sidecar.turns[index] : undefined
        const stableId = meta?.stableId && !occupiedIds.has(meta.stableId)
          ? meta.stableId
          : turn.id
        occupiedIds.add(stableId)
        return {
          ...turn,
          id: stableId,
          origin: meta?.origin === 'user-added' ? 'user-added' : 'source',
          committedModified: Boolean(meta?.committedModified),
        }
      })

      this.problemIds = this.turns
        .filter(turn => turn.warnings.length > 0)
        .map(turn => turn.id)
      this.activeTurnId = null
      this.editingTurnId = null
      this.lastModifiedTurnId = null
      this.dirtyIds = this.turns
        .filter((_, index) => Boolean(sidecar?.turns[index]?.pending))
        .map(turn => turn.id)
      this.savingIds = []
      this.undoStack = []
      this.undoSequence = 0
      this.editingHasLocalHistory = false
      this.hasUnsavedChanges = this.dirtyIds.length > 0
    },

    buildSidecar(mode: 'draft' | 'commit'): CorpusSidecar {
      const turns: PersistedTurnMeta[] = this.turns.map(turn => ({
        stableId: turn.id,
        origin: turn.origin,
        committedModified: turn.committedModified || (mode === 'commit' && this.dirtyIds.includes(turn.id)),
        pending: mode === 'draft' && this.dirtyIds.includes(turn.id),
      }))
      return { version: 1, turns }
    },

    refreshDerivedState() {
      this.problemIds = this.turns
        .filter(turn => turn.warnings.length > 0)
        .map(turn => turn.id)
      this.hasUnsavedChanges = this.dirtyIds.length > 0 || this.undoStack.length > 0
    },

    markDirty(turnId: string) {
      if (!this.dirtyIds.includes(turnId)) this.dirtyIds.push(turnId)
      this.lastModifiedTurnId = turnId
    },

    pushUndo(
      kind: UndoOperationType,
      turnId: string,
      before: PositionedTurn[],
      afterIds: string[],
      beforeDirtyIds: string[],
      beforeLastModifiedTurnId: string | null,
    ) {
      this.undoSequence += 1
      this.undoStack.push({
        id: this.undoSequence,
        kind,
        turnId,
        before: before.map(item => ({ index: item.index, turn: cloneTurn(item.turn) })),
        afterIds: [...afterIds],
        beforeDirtyIds: [...beforeDirtyIds],
        beforeLastModifiedTurnId,
      })
      this.refreshDerivedState()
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
      if (!turnId) this.editingHasLocalHistory = false
    },

    setEditingHasLocalHistory(value: boolean) {
      this.editingHasLocalHistory = value
    },

    requestUndo() {
      this.undoRequestId += 1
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
      this.pendingAnnotationSymbol = { symbol: trimmed, requestId: this.annotationInsertRequestId }
    },

    applyTurnEditSteps(turnId: string, steps: TurnEditStep[]) {
      for (const step of steps) {
        const index = this.turns.findIndex(turn => turn.id === turnId)
        if (index === -1) return false
        const current = this.turns[index]
        if (sameTurnContent(current, step.afterRawText, step.afterSpeaker)) continue

        const beforeDirtyIds = [...this.dirtyIds]
        const beforeLastModifiedTurnId = this.lastModifiedTurnId
        this.turns.splice(index, 1, editedTurn(current, step.afterRawText, step.afterSpeaker))
        this.markDirty(turnId)
        this.pushUndo(
          step.kind,
          turnId,
          [{ index, turn: current }],
          [turnId],
          beforeDirtyIds,
          beforeLastModifiedTurnId,
        )
      }
      return true
    },

    updateRawText(turnId: string, rawText: string) {
      const turn = this.turns.find(item => item.id === turnId)
      if (!turn || turn.rawText === rawText) return
      this.applyTurnEditSteps(turnId, [{
        kind: 'body-text',
        beforeRawText: turn.rawText,
        beforeSpeaker: turn.resolvedSpeaker,
        afterRawText: rawText,
        afterSpeaker: turn.resolvedSpeaker,
      }])
    },

    replaceTurnWithLines(turnId: string, rawText: string, speaker: string | null) {
      const turn = this.turns.find(item => item.id === turnId)
      if (!turn || sameTurnContent(turn, rawText, speaker)) return
      this.applyTurnEditSteps(turnId, [{
        kind: turn.rawText === rawText ? 'speaker' : 'annotation',
        beforeRawText: turn.rawText,
        beforeSpeaker: turn.resolvedSpeaker,
        afterRawText: rawText,
        afterSpeaker: speaker,
      }])
    },

    insertParallelTurn(turnId: string, position: 'before' | 'after') {
      const index = this.turns.findIndex(item => item.id === turnId)
      if (index === -1) return null

      const beforeDirtyIds = [...this.dirtyIds]
      const beforeLastModifiedTurnId = this.lastModifiedTurnId
      const original = this.turns[index]
      const id = this.createParallelTurnId(original.id)
      const line = this.createParallelLine(original.line)
      const parallelTurn: ParsedCorpusTurn = {
        ...cloneTurn(original),
        id,
        line,
        contentIndex: original.contentIndex === null ? null : original.contentIndex + (line - original.line),
        speaker: null,
        resolvedSpeaker: null,
        rawText: '',
        cleanText: '',
        tags: [],
        warnings: [],
        status: 'unchecked',
        origin: 'user-added',
        committedModified: false,
      }

      const insertIndex = position === 'before' ? index : index + 1
      this.turns.splice(insertIndex, 0, parallelTurn)
      this.markDirty(id)
      this.pushUndo('insert-block', id, [], [id], beforeDirtyIds, beforeLastModifiedTurnId)
      return id
    },

    splitTurnIntoParallel(
      turnId: string,
      originalRawText: string,
      parallelRawText: string,
      speaker: string | null,
      _undoRawText?: string,
    ) {
      const index = this.turns.findIndex(item => item.id === turnId)
      if (index === -1 || !parallelRawText) return null

      const beforeDirtyIds = [...this.dirtyIds]
      const beforeLastModifiedTurnId = this.lastModifiedTurnId
      const original = cloneTurn(this.turns[index])
      const nextOriginal = editedTurn(original, originalRawText, speaker)
      const id = this.createParallelTurnId(original.id)
      const line = this.createParallelLine(original.line)
      const parallelParsed = parseLinguisticText(parallelRawText, line)
      const parallelTurn: ParsedCorpusTurn = {
        ...cloneTurn(nextOriginal),
        id,
        line,
        contentIndex: original.contentIndex === null ? null : original.contentIndex + (line - original.line),
        rawText: parallelRawText,
        cleanText: parallelParsed.cleanText,
        tags: parallelParsed.tags,
        warnings: parallelParsed.warnings,
        status: parallelParsed.warnings.length > 0 ? 'problem' : 'unchecked',
        origin: 'user-added',
        committedModified: false,
      }

      this.turns.splice(index, 1, nextOriginal, parallelTurn)
      this.markDirty(nextOriginal.id)
      this.markDirty(parallelTurn.id)
      this.pushUndo(
        'split-block',
        parallelTurn.id,
        [{ index, turn: original }],
        [nextOriginal.id, parallelTurn.id],
        beforeDirtyIds,
        beforeLastModifiedTurnId,
      )
      return parallelTurn.id
    },

    deleteTurn(turnId: string) {
      const index = this.turns.findIndex(item => item.id === turnId)
      if (index === -1 || this.turns.length <= 1) return false

      const beforeDirtyIds = [...this.dirtyIds]
      const beforeLastModifiedTurnId = this.lastModifiedTurnId
      const deleted = cloneTurn(this.turns[index])
      this.turns.splice(index, 1)
      this.dirtyIds = this.dirtyIds.filter(id => id !== turnId)
      this.savingIds = this.savingIds.filter(id => id !== turnId)
      if (this.editingTurnId === turnId) this.editingTurnId = null
      if (this.activeTurnId === turnId) this.activeTurnId = this.turns[index]?.id ?? this.turns[index - 1]?.id ?? null
      this.lastModifiedTurnId = this.activeTurnId
      this.pushUndo(
        'delete-block',
        turnId,
        [{ index, turn: deleted }],
        [],
        beforeDirtyIds,
        beforeLastModifiedTurnId,
      )
      return true
    },

    mergeTurnWithPreviousVisible(turnId: string) {
      const currentIndex = this.turns.findIndex(item => item.id === turnId)
      if (currentIndex <= 0) return null

      let previousIndex = currentIndex - 1
      while (
        previousIndex > 0
        && isTurnAttachedToPrevious(this.turns[previousIndex], this.turns[previousIndex - 1])
      ) {
        previousIndex -= 1
      }
      if (previousIndex < 0) return null

      const beforeDirtyIds = [...this.dirtyIds]
      const beforeLastModifiedTurnId = this.lastModifiedTurnId
      const involved = this.turns
        .slice(previousIndex, currentIndex + 1)
        .map((turn, offset) => ({ index: previousIndex + offset, turn: cloneTurn(turn) }))
      const previous = involved[0].turn
      const rawParts = involved.map(item => item.turn.rawText)
      const focusRawOffset = rawParts.slice(0, -1).join('').length
      const speaker = previous.resolvedSpeaker ?? previous.speaker ?? null
      const merged = editedTurn(previous, rawParts.join(''), speaker)
      const removedIds = new Set(involved.slice(1).map(item => item.turn.id))

      this.turns.splice(previousIndex, involved.length, merged)
      this.dirtyIds = this.dirtyIds.filter(id => !removedIds.has(id) && id !== merged.id)
      this.savingIds = this.savingIds.filter(id => !removedIds.has(id))
      this.markDirty(merged.id)
      this.editingTurnId = merged.id
      this.activeTurnId = merged.id
      this.pushUndo(
        'merge-block',
        merged.id,
        involved,
        [merged.id],
        beforeDirtyIds,
        beforeLastModifiedTurnId,
      )
      return { turnId: merged.id, focusRawOffset }
    },

    deleteUserTurn(turnId: string) {
      const turn = this.turns.find(item => item.id === turnId)
      if (!turn || turn.origin !== 'user-added') return false
      return this.deleteTurn(turnId)
    },

    discardTurn(turnId: string) {
      return this.deleteUserTurn(turnId)
    },

    canUndoTop(kind?: UndoOperationType, turnId?: string) {
      const entry = this.undoStack.at(-1)
      if (!entry) return false
      if (kind && entry.kind !== kind) return false
      if (turnId && entry.turnId !== turnId) return false
      return true
    },

    undoLast(kind?: UndoOperationType, turnId?: string) {
      if (!this.canUndoTop(kind, turnId)) return false
      const entry = this.undoStack.pop()
      if (!entry) return false

      const removedIds = new Set(entry.afterIds)
      this.turns = this.turns.filter(turn => !removedIds.has(turn.id))
      for (const item of [...entry.before].sort((a, b) => a.index - b.index)) {
        const safeIndex = Math.max(0, Math.min(item.index, this.turns.length))
        this.turns.splice(safeIndex, 0, cloneTurn(item.turn))
      }

      this.dirtyIds = [...entry.beforeDirtyIds]
      this.lastModifiedTurnId = entry.beforeLastModifiedTurnId
      const restoredId = entry.before[0]?.turn.id ?? null
      if (this.editingTurnId && removedIds.has(this.editingTurnId)) this.editingTurnId = restoredId
      if (this.activeTurnId && removedIds.has(this.activeTurnId)) this.activeTurnId = restoredId
      this.refreshDerivedState()
      return true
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

    updateSpeaker(turnId: string, speaker: string | null) {
      const turn = this.turns.find(item => item.id === turnId)
      if (!turn || turn.resolvedSpeaker === speaker) return
      this.applyTurnEditSteps(turnId, [{
        kind: 'speaker',
        beforeRawText: turn.rawText,
        beforeSpeaker: turn.resolvedSpeaker,
        afterRawText: turn.rawText,
        afterSpeaker: speaker,
      }])
    },

    setTurnStatus(turnId: string, status: CorpusStatus) {
      const turn = this.turns.find(item => item.id === turnId)
      if (!turn || turn.status === status) return
      turn.status = status
      this.markDirty(turnId)
      this.refreshDerivedState()
    },

    markChangesCommitted() {
      const dirty = new Set(this.dirtyIds)
      for (const turn of this.turns) {
        if (dirty.has(turn.id)) turn.committedModified = true
      }
      this.dirtyIds = []
      this.undoStack = []
      this.editingHasLocalHistory = false
      this.hasUnsavedChanges = false
    },

    markChangesExported() {
      this.markChangesCommitted()
    },
  },
})
