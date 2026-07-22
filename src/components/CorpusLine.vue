<!--  --><script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useCorpusStore } from '@/stores/corpusStore'
import type { TurnEditStep } from '@/stores/corpusStore'
import { resolveMergedTextCursor, shouldMergeOnBackspace } from '@/components/corpusEditing'
import {
  matchAnnotationAtStart,
  getAnnotationType,
  uniqueAnnotationSymbols,
} from '@/parsers/annotationSymbols'
import { formatTimepointCode } from '@/parsers/timeParser'
import type { LinguisticTag, LinguisticTagType, ParsedCorpusTurn } from '@/types/corpus'

const props = defineProps<{
  turn: ParsedCorpusTurn
  active: boolean
  editing: boolean
  annotationMode?: boolean
  compactTime?: boolean
  mergedAnnotationTurns?: ParsedCorpusTurn[]
}>()

const emit = defineEmits<{
  jump: [turn: ParsedCorpusTurn]
  'hold-scroll': []
  'edit-turn': [turn: ParsedCorpusTurn]
}>()

const corpusStore = useCorpusStore()
const draftRows = ref<InlineTextToken[][]>([])
const leadingAnnotations = ref<string[]>([])
const trailingAnnotations = ref<string[]>([])
const draftSpeaker = ref('')
const copied = ref(false)
const activeField = ref<{
  rowIndex: number
  tokenIndex: number | null
  slot: 'leading' | 'trailing' | 'token'
  cursor: number
} | null>(null)
const handledInsertRequestId = ref(0)
const localHistory = ref<(TurnEditStep & { fieldKey: string; timestamp: number; inputType: string })[]>([])

let copyTimer: number | undefined

const chars = computed(() => Array.from((props.turn.cleanText || '').replace(/\n/g, '')))
const timeLabel = computed(() => props.turn.rawTime || formatTimepointCode(props.turn.line))
const durationLabel = computed(() => {
  if (props.turn.startTime === null || props.turn.endTime === null) return ''
  const duration = props.turn.endTime - props.turn.startTime
  return duration > 0 ? `+ ${duration.toFixed(3)}` : ''
})

interface InlineTextToken {
  text: string
  kind: 'text' | 'annotation'
  tagType?: LinguisticTagType
}

const recentAnnotationOptions = computed(() => {
  return uniqueAnnotationSymbols(corpusStore.recentAnnotationSymbols).slice(0, 6)
})

const revisionState = computed(() => {
  const turns = [props.turn, ...(props.mergedAnnotationTurns ?? [])]
  if (
    localHistory.value.length > 0
    || turns.some(turn => corpusStore.turnRevisionState(turn.id) === 'pending')
  ) return 'pending'
  if (turns.some(turn => corpusStore.turnRevisionState(turn.id) === 'committed')) return 'committed'
  return 'none'
})
const warningCount = computed(() => {
  return [props.turn, ...(props.mergedAnnotationTurns ?? [])]
    .reduce((count, turn) => count + turn.warnings.length, 0)
})
const hasProblem = computed(() => {
  return [props.turn, ...(props.mergedAnnotationTurns ?? [])]
    .some(turn => turn.status === 'problem')
})
const canDeleteTurn = computed(() => corpusStore.turns.length > 1)
const isTopUndoTarget = computed(() => corpusStore.lastUndoEntry?.turnId === props.turn.id)
const canUndoHere = computed(() => localHistory.value.length > 0 || isTopUndoTarget.value)

function getTagStartingAtRawIndex(
  rawText: string,
  tags: LinguisticTag[],
  index: number,
): LinguisticTag | undefined {
  return tags
    .filter(tag => {
      return tag.rawStartIndex === index && rawText.slice(index).startsWith(tag.symbol)
    })
    .sort((a, b) => b.symbol.length - a.symbol.length)[0]
}

function makeInlineRows(rawText: string, tags: LinguisticTag[]) {
  const rows: InlineTextToken[][] = [[]]

  function currentRow() {
    return rows[rows.length - 1]
  }

  function pushText(text: string) {
    const previous = currentRow()[currentRow().length - 1]
    if (previous?.kind === 'text') {
      previous.text += text
      return
    }

    currentRow().push({ text, kind: 'text' })
  }

  function pushAnnotation(text: string, tagType: LinguisticTagType) {
    currentRow().push({ text, kind: 'annotation', tagType })
  }

  let index = 0
  while (index < rawText.length) {
    const char = rawText[index]

    if (char === '\r') {
      index += 1
      continue
    }

    if (char === '\n') {
      rows.push([])
      index += 1
      continue
    }

    const tag = getTagStartingAtRawIndex(rawText, tags, index)
    if (tag) {
      pushAnnotation(tag.symbol, tag.type)
      index += tag.symbol.length
      continue
    }

    if (char === '>' && tags.some(tag => tag.rawEndIndex === index && tag.type === 'prosody')) {
      pushAnnotation(char, 'prosody')
      index += 1
      continue
    }

    const fallback = matchAnnotationAtStart(rawText.slice(index))
    if (fallback) {
      pushAnnotation(fallback.symbol, fallback.tagType)
      index += fallback.symbol.length
      continue
    }

    pushText(char)
    index += 1
  }

  return rows
}

const inlineRows = computed(() => makeInlineRows(props.turn.rawText || '', props.turn.tags))
const mergedInlineRows = computed(() => {
  return (props.mergedAnnotationTurns ?? []).map(turn => ({
    turn,
    rows: makeInlineRows(turn.rawText || '', turn.tags),
  }))
})

function cloneRows(rows: InlineTextToken[][]): InlineTextToken[][] {
  return rows.map(row => row.map(token => ({ ...token })))
}

function resetDraftRows() {
  draftRows.value = cloneRows(inlineRows.value)
  for (const row of draftRows.value) {
    if (row.length === 0) {
      row.push({ text: '', kind: 'text' })
    }
  }
  leadingAnnotations.value = draftRows.value.map(() => '')
  trailingAnnotations.value = draftRows.value.map(() => '')
}

function resetDraftSpeaker() {
  draftSpeaker.value = props.turn.resolvedSpeaker ?? props.turn.speaker ?? ''
}

function syncLocalHistoryState() {
  if (props.editing) corpusStore.setEditingHasLocalHistory(localHistory.value.length > 0)
}

function resetLocalHistory() {
  localHistory.value = []
  syncLocalHistoryState()
}

function currentDraftSnapshot() {
  return {
    rawText: buildRawTextFromRows(),
    speaker: draftSpeaker.value.trim() || null,
  }
}

function applyDraftSnapshot(rawText: string, speaker: string | null) {
  draftRows.value = makeInlineRows(rawText, [])
  for (const row of draftRows.value) {
    if (row.length === 0) row.push({ text: '', kind: 'text' })
  }
  leadingAnnotations.value = draftRows.value.map(() => '')
  trailingAnnotations.value = draftRows.value.map(() => '')
  draftSpeaker.value = speaker ?? ''
  activeField.value = null
}

watch(
  () => props.editing,
  editing => {
    if (editing) {
      resetDraftRows()
      resetDraftSpeaker()
      resetLocalHistory()
    } else {
      localHistory.value = []
    }
  },
  { immediate: true },
)

watch(
  () => [props.turn.rawText, props.turn.resolvedSpeaker] as const,
  () => {
    if (!props.editing || localHistory.value.length > 0) return
    resetDraftRows()
    resetDraftSpeaker()
  },
)

watch(
  () => corpusStore.undoRequestId,
  () => {
    if (!props.editing) return
    if (!undoLocal()) corpusStore.undoLast()
  },
)

watch(
  () => corpusStore.pendingAnnotationSymbol,
  request => {
    if (!props.editing || !request || request.requestId === handledInsertRequestId.value) return

    handledInsertRequestId.value = request.requestId
    insertAnnotationSymbol(request.symbol)
  },
)

function buildRawTextFromRows() {
  return buildRawText(draftRows.value, leadingAnnotations.value, trailingAnnotations.value)
}

function buildRawText(
  rows: InlineTextToken[][],
  leadingValues: string[],
  trailingValues: string[],
) {
  return rows
    .map((row, rowIndex) => {
      const leading = leadingValues[rowIndex]?.trim() ?? ''
      const trailing = trailingValues[rowIndex]?.trim() ?? ''
      return [
        leading,
        ...row.map(token => (token.kind === 'annotation' ? token.text.trim() : token.text)),
        trailing,
      ].join('')
    })
    .join('\n')
}

function updateAnnotationType(token: InlineTextToken) {
  if (token.kind === 'annotation') {
    token.tagType = getAnnotationType(token.text)
    corpusStore.recordAnnotationSymbol(token.text, token.tagType)
  }
}

function getAnnotationClass(text: string) {
  const type = matchAnnotationAtStart(text.trim())?.tagType
  return type ? `tag-${type}` : ''
}

function tokenWidth(text: string, min = 2) {
  return `${Math.max(min, Array.from(text || '').length + 1)}em`
}

function setActiveField(
  event: Event,
  rowIndex: number,
  tokenIndex: number | null,
  slot: 'leading' | 'trailing' | 'token',
) {
  const input = event.target as HTMLInputElement
  activeField.value = {
    rowIndex,
    tokenIndex,
    slot,
    cursor: input.selectionStart ?? input.value.length,
  }
}

function recordLocalChange(
  kind: TurnEditStep['kind'],
  fieldKey: string,
  event?: Event,
) {
  const after = currentDraftSnapshot()
  const previous = localHistory.value.at(-1)
  const before = previous
    ? { rawText: previous.afterRawText, speaker: previous.afterSpeaker }
    : { rawText: props.turn.rawText, speaker: props.turn.resolvedSpeaker ?? props.turn.speaker ?? null }
  if (before.rawText === after.rawText && before.speaker === after.speaker) return

  const inputType = event instanceof InputEvent ? event.inputType : ''
  const timestamp = Date.now()
  const canMergeTyping = kind === 'body-text'
    && inputType === 'insertText'
    && previous?.kind === 'body-text'
    && previous.inputType === 'insertText'
    && previous.fieldKey === fieldKey
    && timestamp - previous.timestamp < 700

  if (canMergeTyping && previous) {
    previous.afterRawText = after.rawText
    previous.afterSpeaker = after.speaker
    previous.timestamp = timestamp
  } else {
    localHistory.value.push({
      kind,
      fieldKey,
      timestamp,
      inputType,
      beforeRawText: before.rawText,
      beforeSpeaker: before.speaker,
      afterRawText: after.rawText,
      afterSpeaker: after.speaker,
    })
  }
  syncLocalHistoryState()
}

function undoLocal(kind?: TurnEditStep['kind']) {
  const entry = localHistory.value.at(-1)
  if (!entry || (kind && entry.kind !== kind)) return false
  localHistory.value.pop()
  applyDraftSnapshot(entry.beforeRawText, entry.beforeSpeaker)
  syncLocalHistoryState()
  return true
}

function flushLocalHistory() {
  if (localHistory.value.length === 0) return
  corpusStore.applyTurnEditSteps(
    props.turn.id,
    localHistory.value.map(({ kind, beforeRawText, beforeSpeaker, afterRawText, afterSpeaker }) => ({
      kind,
      beforeRawText,
      beforeSpeaker,
      afterRawText,
      afterSpeaker,
    })),
  )
  resetLocalHistory()
}

function undoHere() {
  if (undoLocal()) return
  if (isTopUndoTarget.value) corpusStore.undoLast()
}

function handleTextTokenInput(event: Event, rowIndex: number, tokenIndex: number) {
  setActiveField(event, rowIndex, tokenIndex, 'token')
  recordLocalChange('body-text', `body-${rowIndex}-${tokenIndex}`, event)
}

function handleSlotInput(event: Event, rowIndex: number, slot: 'leading' | 'trailing') {
  setActiveField(event, rowIndex, null, slot)
  const value = slot === 'leading'
    ? leadingAnnotations.value[rowIndex]
    : trailingAnnotations.value[rowIndex]
  const matched = matchAnnotationAtStart((value ?? '').trim())
  if (matched) {
    corpusStore.recordAnnotationSymbol(matched.symbol, matched.tagType)
  }
  recordLocalChange('annotation', `${slot}-${rowIndex}`, event)
}

function handleAnnotationTokenInput(event: Event, token: InlineTextToken, rowIndex: number, tokenIndex: number) {
  updateAnnotationType(token)
  recordLocalChange('annotation', `annotation-${rowIndex}-${tokenIndex}`, event)
}

function handleSpeakerInput(event: Event) {
  recordLocalChange('speaker', 'speaker', event)
}

function insertIntoText(value: string, insertText: string, cursor: number) {
  const safeCursor = Math.max(0, Math.min(value.length, cursor))
  return `${value.slice(0, safeCursor)}${insertText}${value.slice(safeCursor)}`
}

function insertAnnotationSymbol(symbol: string) {
  const before = currentDraftSnapshot()
  const matched = matchAnnotationAtStart(symbol)
  const tagType = matched?.tagType ?? getAnnotationType(symbol)
  corpusStore.recordAnnotationSymbol(symbol, tagType)

  const target = activeField.value ?? {
    rowIndex: 0,
    tokenIndex: null,
    slot: 'trailing' as const,
    cursor: trailingAnnotations.value[0]?.length ?? 0,
  }

  if (target.slot === 'leading') {
    leadingAnnotations.value[target.rowIndex] = insertIntoText(
      leadingAnnotations.value[target.rowIndex] ?? '',
      symbol,
      target.cursor,
    )
    activeField.value = { ...target, cursor: target.cursor + symbol.length }
    recordProgrammaticAnnotation(before)
    return
  }

  if (target.slot === 'trailing') {
    trailingAnnotations.value[target.rowIndex] = insertIntoText(
      trailingAnnotations.value[target.rowIndex] ?? '',
      symbol,
      target.cursor,
    )
    activeField.value = { ...target, cursor: target.cursor + symbol.length }
    recordProgrammaticAnnotation(before)
    return
  }

  const row = draftRows.value[target.rowIndex]
  const token = target.tokenIndex === null ? null : row?.[target.tokenIndex]
  if (!row || !token) return

  if (token.kind === 'text') {
    const before = token.text.slice(0, target.cursor)
    const after = token.text.slice(target.cursor)
    const replacement: InlineTextToken[] = [
      ...(before ? [{ text: before, kind: 'text' as const }] : []),
      { text: symbol, kind: 'annotation' as const, tagType },
      ...(after ? [{ text: after, kind: 'text' as const }] : []),
    ]
    row.splice(target.tokenIndex, 1, ...replacement)
    recordProgrammaticAnnotation(before)
    return
  }

  row.splice(target.tokenIndex + 1, 0, { text: symbol, kind: 'annotation', tagType })
  recordProgrammaticAnnotation(before)
}

function recordProgrammaticAnnotation(before: { rawText: string; speaker: string | null }) {
  const after = currentDraftSnapshot()
  if (before.rawText === after.rawText && before.speaker === after.speaker) return
  localHistory.value.push({
    kind: 'annotation',
    fieldKey: 'annotation-insert',
    timestamp: Date.now(),
    inputType: 'insertFromPalette',
    beforeRawText: before.rawText,
    beforeSpeaker: before.speaker,
    afterRawText: after.rawText,
    afterSpeaker: after.speaker,
  })
  syncLocalHistoryState()
}

function handleDoubleClick() {
  if (props.annotationMode) {
    startAnnotationEdit()
  }
}

function startAnnotationEdit() {
  corpusStore.setEditingTurn(props.turn.id)
  resetDraftRows()
  resetDraftSpeaker()
}

function addParallelTurn(position: 'before' | 'after') {
  const id = corpusStore.insertParallelTurn(props.turn.id, position)
  if (id) {
    corpusStore.setEditingTurn(id)
  }
}

function deleteTurn() {
  if (!canDeleteTurn.value) return
  if (
    props.turn.origin === 'source'
    && !window.confirm('确定删除这个原稿文本块吗？删除后可使用“撤销”恢复。')
  ) return
  corpusStore.deleteTurn(props.turn.id)
}

function editMergedTurn(turn: ParsedCorpusTurn) {
  if (!props.annotationMode) return
  emit('edit-turn', turn)
}

function handleMergedTurnClick(turn: ParsedCorpusTurn) {
  emit('hold-scroll')
  if (!props.annotationMode) emit('jump', turn)
}

function deleteMergedTurn(turn: ParsedCorpusTurn) {
  if (!canDeleteTurn.value) return
  if (
    turn.origin === 'source'
    && !window.confirm('确定删除这个原稿纯标注行吗？删除后可使用“撤销”恢复。')
  ) return
  corpusStore.deleteTurn(turn.id)
}

function undoMergedTurn(turn: ParsedCorpusTurn) {
  if (corpusStore.lastUndoEntry?.turnId !== turn.id) return
  corpusStore.undoLast()
}

function saveEdit() {
  flushLocalHistory()
  corpusStore.setEditingTurn(null)
}

function cancelEdit() {
  resetLocalHistory()
  if (
    canDeleteTurn.value
    && props.turn.rawText.trim() === ''
    && corpusStore.canUndoTop('insert-block', props.turn.id)
  ) {
    corpusStore.undoLast('insert-block', props.turn.id)
    return
  }

  resetDraftRows()
  resetDraftSpeaker()
  corpusStore.setEditingTurn(null)
}

function handleKeydown(event: KeyboardEvent) {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
    event.preventDefault()
    if (event.shiftKey) return
    const target = event.target
    if (!(target instanceof HTMLInputElement) || !target.classList.contains('text-input-token')) return
    if (undoLocal('body-text')) return
    if (localHistory.value.length === 0) corpusStore.undoLast('body-text', props.turn.id)
    return
  }

  if (event.key === 'Escape') {
    event.preventDefault()
    cancelEdit()
  }

  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
    event.preventDefault()
    saveEdit()
  }
}

function isFirstTextToken(rowIndex: number, tokenIndex: number) {
  for (let currentRow = 0; currentRow < draftRows.value.length; currentRow += 1) {
    for (let currentToken = 0; currentToken < draftRows.value[currentRow].length; currentToken += 1) {
      if (draftRows.value[currentRow][currentToken].kind !== 'text') continue
      return currentRow === rowIndex && currentToken === tokenIndex
    }
  }
  return false
}

function rawOffsetForTextToken(rowIndex: number, tokenIndex: number) {
  let offset = 0
  for (let currentRow = 0; currentRow < rowIndex; currentRow += 1) {
    offset += (leadingAnnotations.value[currentRow]?.trim() ?? '').length
    offset += draftRows.value[currentRow].reduce((length, token) => (
      length + (token.kind === 'annotation' ? token.text.trim().length : token.text.length)
    ), 0)
    offset += (trailingAnnotations.value[currentRow]?.trim() ?? '').length + 1
  }
  offset += (leadingAnnotations.value[rowIndex]?.trim() ?? '').length
  for (let currentToken = 0; currentToken < tokenIndex; currentToken += 1) {
    const token = draftRows.value[rowIndex][currentToken]
    offset += token.kind === 'annotation' ? token.text.trim().length : token.text.length
  }
  return offset
}

async function focusMergedText(turnId: string, rawOffset: number) {
  await nextTick()
  requestAnimationFrame(() => {
    const article = Array.from(document.querySelectorAll<HTMLElement>('.corpus-line[data-turn-id]'))
      .find(element => element.dataset.turnId === turnId)
    if (!article) return
    const inputs = Array.from(article.querySelectorAll<HTMLInputElement>('.text-input-token'))
    const position = resolveMergedTextCursor(inputs.map(input => ({
      start: Number(input.dataset.rawStart ?? 0),
      length: input.value.length,
    })), rawOffset)
    if (!position) return
    const input = inputs[position.index]
    input.focus()
    input.setSelectionRange(position.cursor, position.cursor)
  })
}

async function handleTextTokenKeydown(event: KeyboardEvent, rowIndex: number, tokenIndex: number) {
  if (event.key === 'Backspace') {
    const input = event.target as HTMLInputElement
    const selectionStart = input.selectionStart ?? 0
    const selectionEnd = input.selectionEnd ?? selectionStart
    if (!shouldMergeOnBackspace({
      key: event.key,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      altKey: event.altKey,
      isComposing: event.isComposing,
      selectionStart,
      selectionEnd,
      isFirstTextToken: isFirstTextToken(rowIndex, tokenIndex),
    })) return
    if (corpusStore.turns.findIndex(turn => turn.id === props.turn.id) <= 0) return

    event.preventDefault()
    flushLocalHistory()
    const result = corpusStore.mergeTurnWithPreviousVisible(props.turn.id)
    if (!result) return
    await focusMergedText(result.turnId, result.focusRawOffset)
    return
  }

  if (event.key !== 'Enter' || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return

  event.preventDefault()
  const input = event.target as HTMLInputElement
  const row = draftRows.value[rowIndex]
  const token = row[tokenIndex]
  if (!token || token.kind !== 'text') return

  const cursor = input.selectionStart ?? token.text.length
  const undoRawText = buildRawTextFromRows()
  const before = token.text.slice(0, cursor)
  const after = token.text.slice(cursor)
  const originalRows = cloneRows(draftRows.value.slice(0, rowIndex))
  const originalLeading = leadingAnnotations.value.slice(0, rowIndex)
  const originalTrailing = trailingAnnotations.value.slice(0, rowIndex)
  const parallelRows = [
    [
      { ...token, text: after },
      ...row.slice(tokenIndex + 1).map(item => ({ ...item })),
    ],
    ...cloneRows(draftRows.value.slice(rowIndex + 1)),
  ]
  const parallelLeading = ['', ...leadingAnnotations.value.slice(rowIndex + 1)]
  const parallelTrailing = [
    trailingAnnotations.value[rowIndex] ?? '',
    ...trailingAnnotations.value.slice(rowIndex + 1),
  ]

  originalRows.push([
    ...row.slice(0, tokenIndex).map(item => ({ ...item })),
    { ...token, text: before },
  ])
  originalLeading.push(leadingAnnotations.value[rowIndex] ?? '')
  originalTrailing.push('')

  const originalRawText = buildRawText(originalRows, originalLeading, originalTrailing)
  const parallelRawText = buildRawText(parallelRows, parallelLeading, parallelTrailing)
  if (!parallelRawText) return

  flushLocalHistory()
  const speaker = draftSpeaker.value.trim() || props.turn.resolvedSpeaker || props.turn.speaker || null
  const parallelId = corpusStore.splitTurnIntoParallel(
    props.turn.id,
    originalRawText,
    parallelRawText,
    speaker,
    undoRawText,
  )
  if (parallelId) {
    corpusStore.setEditingTurn(parallelId)
  }
}

function handleLineClick() {
  emit('hold-scroll')

  if (props.annotationMode) {
    return
  }

  if (!props.editing) {
    emit('jump', props.turn)
  }
}

async function copyTurnText() {
  const rawText = [
    props.turn.rawText,
    ...(props.mergedAnnotationTurns ?? []).map(turn => turn.rawText),
  ].join('\n')
  const text = `${props.turn.resolvedSpeaker || '未标注'}: ${rawText}`
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    const textarea = document.createElement('textarea')
    textarea.value = text
    document.body.appendChild(textarea)
    textarea.select()
    document.execCommand('copy')
    document.body.removeChild(textarea)
  }
  copied.value = true
  if (copyTimer) window.clearTimeout(copyTimer)
  copyTimer = window.setTimeout(() => {
    copied.value = false
  }, 1500)
}
</script>

<template>
  <article
    class="corpus-line"
    :class="[
      { active, problem: hasProblem },
      { annotating: annotationMode },
      { compact: compactTime },
      { 'revision-pending': revisionState === 'pending' },
      { 'revision-committed': revisionState === 'committed' },
      `speaker-${turn.resolvedSpeaker || 'unknown'}`,
    ]"
    :data-turn-id="turn.id"
    @click="handleLineClick"
    @dblclick.stop="handleDoubleClick"
  >
    <span v-if="warningCount" class="warning-dot" :title="`${warningCount} 个警告`">
      {{ warningCount }}
    </span>

    <div v-if="!editing" class="quick-actions" @click.stop>
      <button
        class="quick-btn"
        title="复制文本"
        @click="copyTurnText"
      >
        {{ copied ? '已复制' : '复制' }}
      </button>
      <button
        v-if="!annotationMode"
        class="quick-btn quick-jump"
        title="跳转到此时刻"
        @click="emit('jump', turn)"
      >
        跳转
      </button>
      <button
        v-if="annotationMode"
        class="quick-btn quick-edit"
        title="进入编辑"
        @click="startAnnotationEdit()"
      >
        编辑
      </button>
      <button
        v-if="annotationMode && isTopUndoTarget"
        class="quick-btn quick-discard"
        title="撤销上一步操作"
        @click="undoHere"
      >
        撤销
      </button>
      <button
        v-if="annotationMode"
        class="quick-btn quick-delete"
        :disabled="!canDeleteTurn"
        :title="canDeleteTurn ? (turn.origin === 'source' ? '删除这个原稿文本块（需要确认）' : '删除这个文本块') : '至少需要保留一个文本块'"
        @click="deleteTurn"
      >
        删除
      </button>
    </div>
    <header class="line-header">
      <div class="identity">
        <span v-if="!compactTime" class="timepoint" :title="`id: ${turn.line}`">
          {{ timeLabel }}
        </span>
        <strong class="speaker-name">
          <template v-if="turn.resolvedSpeaker">{{ turn.resolvedSpeaker }}</template>
          <template v-else>&#26410;&#26631;&#27880;&#35828;&#35805;&#20154;</template>
        </strong>
        <span v-if="turn.turnId" class="turn-id">{{ turn.turnId }}</span>
        <span>CPM {{ Math.max(chars.length * 12, 0) }}</span>
      </div>
      <div v-if="!compactTime" class="timing">
        <span v-if="durationLabel">{{ durationLabel }}</span>
        <strong>{{ turn.rawTime || '--:--' }}</strong>
      </div>
    </header>
    <div
      v-if="editing"
      class="annotation-editor"
      @click.stop
      @keydown="handleKeydown"
    >
      <label class="speaker-editor">
        <span>&#35828;&#35805;&#20154;</span>
        <input
          v-model="draftSpeaker"
          class="speaker-input"
          placeholder="&#26410;&#26631;&#27880;"
          spellcheck="false"
          @input="handleSpeakerInput"
        />
      </label>
      <div class="editable-lines" :aria-label="turn.rawText">
        <div v-for="(row, rowIndex) in draftRows" :key="rowIndex" class="editable-line" :data-row="rowIndex">
          <input
            v-model="leadingAnnotations[rowIndex]"
            class="annotation-slot annotation-input"
            :class="getAnnotationClass(leadingAnnotations[rowIndex])"
            placeholder="+"
            :style="{ width: tokenWidth(leadingAnnotations[rowIndex], 2) }"
            aria-label="&#34892;&#39318;&#26631;&#27880;"
            spellcheck="false"
            @focus="setActiveField($event, rowIndex, null, 'leading')"
            @click="setActiveField($event, rowIndex, null, 'leading')"
            @keyup="setActiveField($event, rowIndex, null, 'leading')"
            @input="handleSlotInput($event, rowIndex, 'leading')"
          />
          <template v-for="(token, tokenIndex) in row" :key="`${rowIndex}-${tokenIndex}`">
            <input
              v-if="token.kind === 'text'"
              v-model="token.text"
              class="text-input-token"
              :data-token="tokenIndex"
              :data-raw-start="rawOffsetForTextToken(rowIndex, tokenIndex)"
              :style="{ width: tokenWidth(token.text, 4) }"
              aria-label="&#32534;&#36753;&#25991;&#26412;"
              spellcheck="false"
              @focus="setActiveField($event, rowIndex, tokenIndex, 'token')"
              @click="setActiveField($event, rowIndex, tokenIndex, 'token')"
              @keyup="setActiveField($event, rowIndex, tokenIndex, 'token')"
              @input="handleTextTokenInput($event, rowIndex, tokenIndex)"
              @keydown="handleTextTokenKeydown($event, rowIndex, tokenIndex)"
            />
            <input
              v-else
              v-model="token.text"
              class="annotation-input"
              :class="token.tagType ? `tag-${token.tagType}` : ''"
              :data-token="tokenIndex"
              :style="{ width: tokenWidth(token.text, 2) }"
              :aria-label="`&#32534;&#36753;&#26631;&#27880; ${token.text}`"
              spellcheck="false"
              @focus="setActiveField($event, rowIndex, tokenIndex, 'token')"
              @click="setActiveField($event, rowIndex, tokenIndex, 'token')"
              @keyup="setActiveField($event, rowIndex, tokenIndex, 'token')"
              @input="handleAnnotationTokenInput($event, token, rowIndex, tokenIndex)"
            />
          </template>
          <input
            v-model="trailingAnnotations[rowIndex]"
            class="annotation-slot annotation-input"
            :class="getAnnotationClass(trailingAnnotations[rowIndex])"
            placeholder="+"
            :style="{ width: tokenWidth(trailingAnnotations[rowIndex], 2) }"
            aria-label="&#34892;&#23614;&#26631;&#27880;"
            spellcheck="false"
            @focus="setActiveField($event, rowIndex, null, 'trailing')"
            @click="setActiveField($event, rowIndex, null, 'trailing')"
            @keyup="setActiveField($event, rowIndex, null, 'trailing')"
            @input="handleSlotInput($event, rowIndex, 'trailing')"
          />
          <div
            v-if="activeField?.rowIndex === rowIndex && recentAnnotationOptions.length"
            class="recent-symbol-bubble"
            @mousedown.prevent
          >
            <button
              v-for="symbol in recentAnnotationOptions"
              :key="symbol.symbol"
              type="button"
              class="symbol-chip"
              :class="`tag-${symbol.tagType}`"
              @mousedown.prevent="insertAnnotationSymbol(symbol.symbol)"
            >
              {{ symbol.symbol }}
            </button>
          </div>
        </div>
      </div>
      <div class="editor-actions">
        <button
          v-if="canUndoHere"
          type="button"
          class="text-button"
          @click="undoHere"
        >
          撤销上一步
        </button>
        <button type="button" class="text-button" @click="cancelEdit">&#21462;&#28040;</button>
        <button type="button" class="primary-button" @click="saveEdit">&#20445;&#23384;&#26631;&#27880;</button>
      </div>
    </div>

    <div v-else class="inline-text" :aria-label="turn.rawText">
      <div v-for="(row, rowIndex) in inlineRows" :key="rowIndex" class="inline-row">
        <span
          v-for="(token, tokenIndex) in row"
          :key="`${rowIndex}-${tokenIndex}`"
          :class="[
            token.kind === 'annotation' ? 'annotation-token' : 'text-token',
            token.kind === 'annotation' && token.tagType ? `tag-${token.tagType}` : '',
          ]"
        >
          {{ token.text }}
        </span>
      </div>
    </div>

    <div
      v-if="mergedInlineRows.length"
      class="merged-annotation-lines"
      aria-label="合并显示的标注行"
    >
      <div
        v-for="item in mergedInlineRows"
        :key="item.turn.id"
        class="merged-annotation-line"
        :data-turn-id="item.turn.id"
        @click.stop="handleMergedTurnClick(item.turn)"
        @dblclick.stop="editMergedTurn(item.turn)"
      >
        <div class="merged-annotation-content">
          <div v-for="(row, rowIndex) in item.rows" :key="rowIndex" class="inline-row">
            <span
              v-for="(token, tokenIndex) in row"
              :key="`${rowIndex}-${tokenIndex}`"
              :class="[
                token.kind === 'annotation' ? 'annotation-token' : 'text-token',
                token.kind === 'annotation' && token.tagType ? `tag-${token.tagType}` : '',
              ]"
            >
              {{ token.text }}
            </span>
          </div>
        </div>
        <div v-if="annotationMode" class="merged-annotation-actions" @click.stop>
          <button type="button" @click="editMergedTurn(item.turn)">编辑</button>
          <button
            v-if="corpusStore.lastUndoEntry?.turnId === item.turn.id"
            type="button"
            @click="undoMergedTurn(item.turn)"
          >
            撤销
          </button>
          <button
            type="button"
            class="merged-delete"
            :disabled="!canDeleteTurn"
            :title="canDeleteTurn ? (item.turn.origin === 'source' ? '删除这个原稿纯标注行（需要确认）' : '删除这个纯标注行') : '至少需要保留一个文本块'"
            @click="deleteMergedTurn(item.turn)"
          >
            删除
          </button>
        </div>
      </div>
    </div>

    <div v-if="annotationMode && !editing" class="parallel-add-actions" @click.stop>
      <span>并行发言</span>
      <button type="button" @click="addParallelTurn('before')">在上方添加</button>
      <button type="button" @click="addParallelTurn('after')">在下方添加</button>
    </div>

  </article>
</template>

<style scoped>
.corpus-line {
  position: relative;
  overflow: hidden;
  border: 1px solid rgb(36 42 54 / 6%);
  border-left: 3px solid #9aa7ba;
  border-radius: 0 8px 8px 0;
  background: #fdfcf9;
  padding: 8px 12px;
  cursor: pointer;
  transition:
    border-color 0.18s ease,
    box-shadow 0.18s ease,
    background 0.18s ease;
}

.corpus-line:hover {
  border-color: rgb(47 127 211 / 22%);
  border-left-color: #2f7fd3;
  background: #fff;
  box-shadow: 0 2px 8px rgb(36 42 54 / 5%);
}

.corpus-line:hover .quick-actions {
  opacity: 1;
  visibility: visible;
}

.corpus-line.active {
  border-color: rgb(47 127 211 / 30%);
  border-left-color: #2f7fd3;
  background: #fdfbf6;
  box-shadow: 0 0 0 2px rgb(47 127 211 / 10%), 0 4px 14px rgb(47 127 211 / 8%);
  animation: active-pulse 2s ease-in-out infinite;
}

@keyframes active-pulse {
  0%, 100% { box-shadow: 0 0 0 2px rgb(47 127 211 / 10%), 0 4px 14px rgb(47 127 211 / 8%); }
  50% { box-shadow: 0 0 0 3px rgb(47 127 211 / 16%), 0 6px 18px rgb(47 127 211 / 12%); }
}

.corpus-line.speaker-P { border-left-color: #2f7fd3; }
.corpus-line.speaker-C { border-left-color: #20c997; }
.corpus-line.speaker-\7537\32  { border-left-color: #f59f00; }

.corpus-line.problem::before {
  position: absolute;
  top: 0;
  right: 0;
  left: 0;
  height: 2px;
  background: #ffa8a8;
  content: "";
}

.corpus-line.annotating { cursor: text; }
.corpus-line.annotating:hover {
  border-color: rgb(132 94 247 / 22%);
  border-left-color: #845ef7;
}

.line-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  margin-bottom: 4px;
}

.identity {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 5px;
  font-size: 10px;
  flex-wrap: wrap;
}

.speaker-name {
  display: inline-flex;
  align-items: center;
  border-radius: 999px;
  padding: 2px 8px;
  font-size: 11px;
  font-weight: 700;
  white-space: nowrap;
}

.corpus-line.speaker-P .speaker-name { background: #e8f2fd; color: #1a5faa; }
.corpus-line.speaker-C .speaker-name { background: #e6f7ef; color: #0f7a4a; }
.corpus-line.speaker-\7537\32 .speaker-name { background: #fff6e6; color: #b86e00; }

.timepoint {
  border-radius: 999px;
  background: #1d2430;
  color: #fff;
  padding: 1px 6px;
  font-variant-numeric: tabular-nums;
  font-weight: 700;
  font-size: 10px;
}

.corpus-line.revision-pending {
  outline: 2px solid #e9a91b;
  outline-offset: -1px;
}

.corpus-line.revision-committed {
  outline: 2px solid #2f9e63;
  outline-offset: -1px;
}

.turn-id {
  border-radius: 999px;
  background: #e8f0ff;
  color: #4263eb;
  padding: 1px 6px;
  font-weight: 700;
}

.timing {
  display: flex;
  align-items: center;
  gap: 5px;
  color: #8b95a5;
  font-size: 10px;
  font-weight: 500;
  white-space: nowrap;
  flex-shrink: 0;
}

.timing strong {
  color: #4f5b6b;
  font-weight: 600;
}

.inline-text {
  display: grid;
  gap: 1px;
  color: #1d2430;
  font-size: 14px;
  font-weight: 450;
  line-height: 1.55;
  letter-spacing: 0.01em;
}

.inline-row {
  display: block;
  overflow-wrap: anywhere;
}

.merged-annotation-lines {
  display: grid;
  gap: 3px;
  margin-top: 4px;
}

.merged-annotation-line {
  position: relative;
  display: flex;
  min-height: 22px;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.merged-annotation-content {
  display: grid;
  min-width: 0;
  gap: 1px;
}

.merged-annotation-actions {
  display: flex;
  flex: 0 0 auto;
  gap: 4px;
  opacity: 0;
  visibility: hidden;
}

.merged-annotation-line:hover .merged-annotation-actions,
.merged-annotation-line:focus-within .merged-annotation-actions {
  opacity: 1;
  visibility: visible;
}

.merged-annotation-actions button {
  border: 1px solid rgb(36 42 54 / 10%);
  border-radius: 5px;
  background: #fff;
  color: #596474;
  cursor: pointer;
  padding: 2px 6px;
  font-size: 10px;
  font-weight: 650;
}

.merged-annotation-actions button:hover {
  border-color: rgb(121 80 242 / 30%);
  background: #f3eeff;
  color: #7950f2;
}

.merged-annotation-actions button:disabled {
  cursor: not-allowed;
  opacity: 0.45;
}

.merged-annotation-actions .merged-delete:hover {
  border-color: rgb(194 59 42 / 32%);
  background: #fff0ed;
  color: #c23b2a;
}

.parallel-add-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
  margin-top: 5px;
  border-top: 1px solid rgb(36 42 54 / 7%);
  padding-top: 5px;
}

.parallel-add-actions span {
  margin-right: 2px;
  color: #6f7888;
  font-size: 10px;
  font-weight: 700;
}

.parallel-add-actions button {
  border: 1px solid rgb(121 80 242 / 22%);
  border-radius: 6px;
  background: #f7f4ff;
  color: #6540c8;
  cursor: pointer;
  padding: 3px 7px;
  font-size: 10px;
  font-weight: 700;
}

.parallel-add-actions button:hover {
  border-color: rgb(121 80 242 / 42%);
  background: #efe9ff;
}

.parallel-add-actions button:active {
  transform: translateY(1px);
}

.text-token {
  white-space: pre-wrap;
}

.annotation-token {
  display: inline-flex;
  max-width: 7rem;
  align-items: center;
  overflow: hidden;
  border-radius: 4px;
  margin: 0 1px;
  padding: 2px 5px;
  background: #8d96a6;
  color: #fff;
  font-size: 11px;
  font-weight: 700;
  line-height: 1.2;
  text-overflow: ellipsis;
  vertical-align: middle;
  white-space: nowrap;
  transform: translateY(-1px);
}

.tag-overlap { background: #4dabf7; }
.tag-latching { background: #20c997; }
.tag-elongation { background: #f59f00; }
.tag-microPause, .tag-shortPause, .tag-mediumPause, .tag-longPause, .tag-timedPause { background: #868e96; }
.tag-prosody { background: #7950f2; }
.tag-laughter { background: #e64980; }
.tag-nonverbal { background: #51cf66; }
.tag-breathing, .tag-cutoff { background: #15aabf; }
.tag-glottalStop { background: #e64980; }
.tag-uncertain { background: #f08c00; }
.tag-unknown { background: #495057; }

.annotation-editor {
  display: grid;
  width: min(560px, 100%);
  gap: 8px;
  justify-self: start;
}

.speaker-editor {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 7px;
  color: #6f7888;
  font-size: 12px;
  font-weight: 650;
}

.speaker-input {
  min-width: 88px;
  max-width: 160px;
  height: 30px;
  border: 1px solid #e0d5c4;
  border-radius: 999px;
  outline: 0;
  background: #edf4ff;
  color: #273142;
  padding: 0 10px;
  font-size: 12px;
  font-weight: 760;
}

.speaker-input:focus {
  border-color: #9fc5f1;
  box-shadow: 0 0 0 3px rgb(47 127 211 / 16%);
}

.editable-lines { display: grid; gap: 7px; }

.editable-line {
  position: relative;
  display: flex;
  min-height: 34px;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  border: 1px solid #e8ddcd;
  border-radius: 8px;
  background: #fdfbf7;
  padding: 5px 6px;
}

.text-input-token,
.annotation-input {
  min-width: 2rem;
  height: 26px;
  border: 0;
  outline: 0;
  font: inherit;
}

.text-input-token {
  border-radius: 5px;
  background: transparent;
  color: #1d2430;
  font-size: 15px;
  font-weight: 620;
}

.text-input-token:focus {
  background: rgb(47 127 211 / 8%);
  box-shadow: 0 0 0 2px rgb(47 127 211 / 14%);
}

.annotation-input {
  border-radius: 5px;
  background: #8d96a6;
  color: #fff;
  padding: 0 7px;
  font-size: 12px;
  font-weight: 760;
}

.annotation-input:focus {
  box-shadow: 0 0 0 3px rgb(47 127 211 / 20%);
}

.annotation-slot {
  width: 2rem;
  border: 1px dashed #cabfac;
  background: #f3ece0;
  color: #6a7483;
  box-shadow: none;
}

.annotation-slot:not(:placeholder-shown) {
  border-color: transparent;
  background: #8d96a6;
  color: #fff;
}

.annotation-slot.tag-overlap,
.symbol-chip.tag-overlap { background: #4dabf7; color: #fff; }
.annotation-slot.tag-latching,
.symbol-chip.tag-latching { background: #20c997; color: #fff; }
.annotation-slot.tag-elongation,
.symbol-chip.tag-elongation { background: #f59f00; color: #fff; }
.annotation-slot.tag-microPause,
.annotation-slot.tag-shortPause,
.annotation-slot.tag-mediumPause,
.annotation-slot.tag-longPause,
.annotation-slot.tag-timedPause,
.symbol-chip.tag-microPause,
.symbol-chip.tag-shortPause,
.symbol-chip.tag-mediumPause,
.symbol-chip.tag-longPause,
.symbol-chip.tag-timedPause { background: #868e96; color: #fff; }
.annotation-slot.tag-prosody,
.symbol-chip.tag-prosody { background: #7950f2; color: #fff; }
.annotation-slot.tag-laughter,
.symbol-chip.tag-laughter { background: #e64980; color: #fff; }
.annotation-slot.tag-nonverbal,
.symbol-chip.tag-nonverbal { background: #51cf66; color: #fff; }
.annotation-slot.tag-breathing,
.annotation-slot.tag-cutoff,
.symbol-chip.tag-breathing,
.symbol-chip.tag-cutoff { background: #15aabf; color: #fff; }
.annotation-slot.tag-glottalStop,
.symbol-chip.tag-glottalStop { background: #e64980; color: #fff; }
.annotation-slot.tag-uncertain,
.symbol-chip.tag-uncertain { background: #f08c00; color: #fff; }
.annotation-slot.tag-unknown,
.symbol-chip.tag-unknown { background: #495057; color: #fff; }

.recent-symbol-bubble {
  position: absolute;
  top: calc(100% + 4px);
  left: 8px;
  z-index: 8;
  display: flex;
  max-width: min(360px, calc(100vw - 72px));
  flex-wrap: wrap;
  gap: 4px;
  border: 1px solid rgb(36 42 54 / 10%);
  border-radius: 8px;
  background: #fff;
  padding: 5px;
  box-shadow: 0 8px 18px rgb(36 42 54 / 14%);
}

.symbol-chip {
  border: 0;
  border-radius: 5px;
  background: #8d96a6;
  color: #fff;
  cursor: pointer;
  padding: 4px 7px;
  font-size: 10px;
  font-weight: 760;
  line-height: 1.1;
  white-space: nowrap;
}

.symbol-chip:hover {
  filter: brightness(0.94);
}

.editor-actions {
  display: flex;
  justify-content: flex-end;
  gap: 6px;
}

.text-button,
.primary-button {
  border: 0;
  border-radius: 7px;
  padding: 6px 10px;
  font-size: 12px;
  font-weight: 700;
  cursor: pointer;
}

.text-button { background: #f4ede1; color: #4f5b6b; }
.primary-button { background: #2f7fd3; color: #fff; }
.primary-button:disabled { background: #aeb8c6; cursor: not-allowed; }

.warning-dot {
  position: absolute;
  top: 6px;
  right: 42px;
  z-index: 3;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 18px;
  border-radius: 999px;
  background: #f59f00;
  color: #fff;
  font-size: 10px;
  font-weight: 700;
  padding: 0 5px;
  line-height: 1;
}

.quick-actions {
  position: absolute;
  top: 6px;
  right: 8px;
  z-index: 3;
  display: flex;
  gap: 4px;
  opacity: 0;
  visibility: hidden;
  transition: opacity 0.15s ease, visibility 0.15s ease;
}

.quick-btn {
  border: 1px solid rgb(36 42 54 / 10%);
  border-radius: 6px;
  background: #fff;
  color: #4f5b6b;
  padding: 3px 8px;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  transition: background 0.12s ease, color 0.12s ease, border-color 0.12s ease;
  white-space: nowrap;
}

.quick-btn:hover {
  background: #f4ede1;
  color: #1d2430;
  border-color: rgb(36 42 54 / 20%);
}

.quick-btn:disabled {
  cursor: not-allowed;
  opacity: 0.45;
}

.quick-btn:disabled:hover {
  border-color: rgb(36 42 54 / 10%);
  background: #fff;
  color: #4f5b6b;
}

.quick-btn.quick-jump:hover { background: #edf4ff; color: #2f7fd3; border-color: rgb(47 127 211 / 30%); }
.quick-btn.quick-edit:hover { background: #f3eeff; color: #7950f2; border-color: rgb(121 80 242 / 30%); }
.quick-btn.quick-delete:hover { background: #fff0ed; color: #c23b2a; border-color: rgb(194 59 42 / 32%); }

@media (prefers-reduced-motion: reduce) {
  .corpus-line.active { animation: none; }
}

@media (max-width: 720px) {
  .line-header { align-items: stretch; }
  .identity { flex-wrap: wrap; }
}
</style>
