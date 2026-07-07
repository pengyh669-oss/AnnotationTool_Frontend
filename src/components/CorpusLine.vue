<!--  --><script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useCorpusStore } from '@/stores/corpusStore'
import { formatTimepointCode } from '@/parsers/timeParser'
import type { LinguisticTag, LinguisticTagType, ParsedCorpusTurn } from '@/types/corpus'

const props = defineProps<{
  turn: ParsedCorpusTurn
  active: boolean
  editing: boolean
  annotationMode?: boolean
  compactTime?: boolean
}>()

const emit = defineEmits<{
  jump: [turn: ParsedCorpusTurn]
}>()

const corpusStore = useCorpusStore()
const draftRows = ref<InlineTextToken[][]>([])
const leadingAnnotations = ref<string[]>([])
const trailingAnnotations = ref<string[]>([])
const draftSpeaker = ref('')
const copied = ref(false)

let copyTimer: number | undefined

watch(
  () => props.turn.rawText,
  () => {
    if (props.editing) {
      resetDraftRows()
    }
  },
)

watch(
  () => props.turn.resolvedSpeaker,
  () => {
    if (props.editing) {
      resetDraftSpeaker()
    }
  },
)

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

const fallbackAnnotationMatchers: {
  match: RegExp
  tagType: LinguisticTagType
}[] = [
  { match: /^<<[^>\n]+>/, tagType: 'prosody' },
  { match: /^\(\((?:laughter|click)\)\)/, tagType: 'nonverbal' },
  { match: /^\(---\)/, tagType: 'longPause' },
  { match: /^\(--\)/, tagType: 'mediumPause' },
  { match: /^\(-\)/, tagType: 'shortPause' },
  { match: /^\(\.\)/, tagType: 'microPause' },
  { match: /^\(\d+(?:\.\d+)?\)/, tagType: 'timedPause' },
  { match: /^\([^)]+\)/, tagType: 'uncertain' },
  { match: /^\?/, tagType: 'glottalStop' },
  { match: /^::/, tagType: 'elongation' },
  { match: /^:/, tagType: 'elongation' },
  { match: /^\[/, tagType: 'overlap' },
  { match: /^=/, tagType: 'latching' },
]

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

function getFallbackAnnotation(rest: string) {
  for (const matcher of fallbackAnnotationMatchers) {
    const matched = rest.match(matcher.match)?.[0]
    if (matched) {
      return {
        text: matched,
        tagType: matcher.tagType,
      }
    }
  }

  return null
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

    const fallback = getFallbackAnnotation(rawText.slice(index))
    if (fallback) {
      pushAnnotation(fallback.text, fallback.tagType)
      index += fallback.text.length
      continue
    }

    pushText(char)
    index += 1
  }

  return rows
}

const inlineRows = computed(() => makeInlineRows(props.turn.rawText || '', props.turn.tags))

function cloneRows(rows: InlineTextToken[][]): InlineTextToken[][] {
  return rows.map(row => row.map(token => ({ ...token })))
}

function resetDraftRows() {
  draftRows.value = cloneRows(inlineRows.value)
  leadingAnnotations.value = draftRows.value.map(() => '')
  trailingAnnotations.value = draftRows.value.map(() => '')
}

function resetDraftSpeaker() {
  draftSpeaker.value = props.turn.resolvedSpeaker ?? props.turn.speaker ?? ''
}

function buildRawTextFromRows() {
  return draftRows.value
    .map((row, rowIndex) => {
      const leading = leadingAnnotations.value[rowIndex]?.trim() ?? ''
      const trailing = trailingAnnotations.value[rowIndex]?.trim() ?? ''
      return [
        leading,
        ...row.map(token => (token.kind === 'annotation' ? token.text.trim() : token.text)),
        trailing,
      ].join('')
    })
    .join('\n')
}

function getAnnotationType(text: string): LinguisticTagType {
  return getFallbackAnnotation(text)?.tagType
    ?? 'unknown'
}

function updateAnnotationType(token: InlineTextToken) {
  if (token.kind === 'annotation') {
    token.tagType = getAnnotationType(token.text)
  }
}

function tokenWidth(text: string, min = 2) {
  return `${Math.max(min, Array.from(text || '').length + 1)}em`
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

function saveEdit() {
  const nextSpeaker = draftSpeaker.value.trim() || null
  corpusStore.updateRawText(props.turn.id, buildRawTextFromRows())
  corpusStore.updateSpeaker(props.turn.id, nextSpeaker)
  corpusStore.setEditingTurn(null)
}

function cancelEdit() {
  resetDraftRows()
  resetDraftSpeaker()
  corpusStore.setEditingTurn(null)
}

function handleKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    event.preventDefault()
    cancelEdit()
  }

  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
    event.preventDefault()
    saveEdit()
  }
}

function handleLineClick() {
  if (props.annotationMode) {
    if (!props.editing) {
      startAnnotationEdit()
    }
    return
  }

  if (!props.editing) {
    emit('jump', props.turn)
  }
}

async function copyTurnText() {
  const text = `${props.turn.resolvedSpeaker || '未标注'}: ${props.turn.rawText}`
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
      { active, problem: turn.status === 'problem' },
      { annotating: annotationMode },
      { compact: compactTime },
      `speaker-${turn.resolvedSpeaker || 'unknown'}`,
    ]"
    :data-turn-id="turn.id"
    @click="handleLineClick"
    @dblclick.stop="handleDoubleClick"
  >
    <span v-if="turn.warnings.length" class="warning-dot" :title="`${turn.warnings.length} 个警告`">
      {{ turn.warnings.length }}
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
        />
      </label>
      <div class="editable-lines" :aria-label="turn.rawText">
        <div v-for="(row, rowIndex) in draftRows" :key="rowIndex" class="editable-line">
          <input
            v-model="leadingAnnotations[rowIndex]"
            class="annotation-slot annotation-input"
            placeholder="+"
            :style="{ width: tokenWidth(leadingAnnotations[rowIndex], 2) }"
            aria-label="&#34892;&#39318;&#26631;&#27880;"
            spellcheck="false"
          />
          <template v-for="(token, tokenIndex) in row" :key="`${rowIndex}-${tokenIndex}`">
            <input
              v-if="token.kind === 'text'"
              v-model="token.text"
              class="text-input-token"
              :style="{ width: tokenWidth(token.text, 4) }"
              aria-label="&#32534;&#36753;&#25991;&#26412;"
              spellcheck="false"
            />
            <input
              v-else
              v-model="token.text"
              class="annotation-input"
              :class="token.tagType ? `tag-${token.tagType}` : ''"
              :style="{ width: tokenWidth(token.text, 2) }"
              :aria-label="`&#32534;&#36753;&#26631;&#27880; ${token.text}`"
              spellcheck="false"
              @input="updateAnnotationType(token)"
            />
          </template>
          <input
            v-model="trailingAnnotations[rowIndex]"
            class="annotation-slot annotation-input"
            placeholder="+"
            :style="{ width: tokenWidth(trailingAnnotations[rowIndex], 2) }"
            aria-label="&#34892;&#23614;&#26631;&#27880;"
            spellcheck="false"
          />
        </div>
      </div>
      <div class="editor-actions">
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

    <footer v-if="turn.warnings.length" class="warnings">
      <span>&#35686;&#21578; {{ turn.warnings.length }}</span>
    </footer>
  </article>
</template>

<style scoped>
.corpus-line {
  position: relative;
  overflow: hidden;
  border: 1px solid rgb(36 42 54 / 6%);
  border-left: 3px solid #9aa7ba;
  border-radius: 0 10px 10px 0;
  background: #fdfcf9;
  padding: 12px 16px;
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
  gap: 8px;
  margin-bottom: 8px;
}

.identity {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  flex-wrap: wrap;
}

.speaker-name {
  display: inline-flex;
  align-items: center;
  border-radius: 999px;
  padding: 3px 10px;
  font-size: 12px;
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
  padding: 2px 7px;
  font-variant-numeric: tabular-nums;
  font-weight: 700;
  font-size: 11px;
}

.turn-id {
  border-radius: 999px;
  background: #e8f0ff;
  color: #4263eb;
  padding: 2px 7px;
  font-weight: 700;
}

.timing {
  display: flex;
  align-items: center;
  gap: 6px;
  color: #8b95a5;
  font-size: 11px;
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
  gap: 3px;
  color: #1d2430;
  font-size: 15px;
  font-weight: 450;
  line-height: 2;
  letter-spacing: 0.01em;
}

.inline-row {
  display: block;
  overflow-wrap: anywhere;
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
  margin: 0 2px;
  padding: 3px 6px;
  background: #8d96a6;
  color: #fff;
  font-size: 11px;
  font-weight: 700;
  line-height: 1.3;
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

.warnings { margin-top: 7px; }
.warnings span {
  display: inline-flex;
  border-radius: 999px;
  padding: 3px 8px;
  background: #fff3bf;
  color: #9a5b00;
  font-size: 12px;
  font-weight: 650;
}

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

.quick-btn.quick-jump:hover { background: #edf4ff; color: #2f7fd3; border-color: rgb(47 127 211 / 30%); }
.quick-btn.quick-edit:hover { background: #f3eeff; color: #7950f2; border-color: rgb(121 80 242 / 30%); }

@media (prefers-reduced-motion: reduce) {
  .corpus-line.active { animation: none; }
}

@media (max-width: 720px) {
  .line-header { align-items: stretch; }
  .identity { flex-wrap: wrap; }
}
</style>
