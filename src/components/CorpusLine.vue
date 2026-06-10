<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useCorpusStore } from '@/stores/corpusStore'
import TagBadge from '@/components/TagBadge.vue'
import { formatTimepointCode } from '@/parsers/timeParser'
import type { LinguisticTag, ParsedCorpusTurn } from '@/types/corpus'

const props = defineProps<{
  turn: ParsedCorpusTurn
  active: boolean
  editing: boolean
}>()

const emit = defineEmits<{
  jump: [turn: ParsedCorpusTurn]
}>()

const corpusStore = useCorpusStore()
const draftText = ref(props.turn.rawText)

watch(
  () => props.turn.rawText,
  value => {
    draftText.value = value
  },
)

const chars = computed(() => Array.from(props.turn.cleanText || ''))
const timeLabel = computed(() => props.turn.rawTime || formatTimepointCode(props.turn.line))
const inlineAnnotationLabels = computed(() => {
  return props.turn.annotationLabels.length === chars.value.length
    ? props.turn.annotationLabels
    : []
})
const blockAnnotationLabels = computed(() => {
  return props.turn.annotationLabels.length > 0 && inlineAnnotationLabels.value.length === 0
    ? props.turn.annotationLabels
    : []
})
const durationLabel = computed(() => {
  if (props.turn.startTime === null || props.turn.endTime === null) return ''
  const duration = props.turn.endTime - props.turn.startTime
  return duration > 0 ? `+ ${duration.toFixed(3)}` : ''
})

function getTagsAtIndex(index: number): LinguisticTag[] {
  return props.turn.tags.filter(tag => {
    return tag.startIndex <= index && index <= tag.endIndex
  })
}

function getAnnotationAtIndex(index: number): string | null {
  return inlineAnnotationLabels.value[index] ?? null
}

function handleDoubleClick() {
  corpusStore.setEditingTurn(props.turn.id)
  draftText.value = props.turn.rawText
}

function saveEdit() {
  corpusStore.updateRawText(props.turn.id, draftText.value)
  corpusStore.setEditingTurn(null)
}

function cancelEdit() {
  draftText.value = props.turn.rawText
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

function handleJump() {
  if (!props.editing) {
    emit('jump', props.turn)
  }
}
</script>

<template>
  <article
    class="corpus-line"
    :class="[
      { active, problem: turn.status === 'problem' },
      `speaker-${turn.resolvedSpeaker || 'unknown'}`,
    ]"
    :data-turn-id="turn.id"
    @click="handleJump"
    @dblclick.stop="handleDoubleClick"
  >
    <header class="line-header">
      <div class="identity">
        <span class="timepoint" :title="`定位 id：${turn.line}`">
          {{ timeLabel }}
        </span>
        <strong class="speaker-name">{{ turn.resolvedSpeaker || '未标注说话人' }}</strong>
        <span v-if="turn.turnId" class="turn-id">{{ turn.turnId }}</span>
        <span>CPM {{ Math.max(chars.length * 12, 0) }}</span>
      </div>
      <div class="timing">
        <span v-if="durationLabel">{{ durationLabel }}</span>
        <strong>{{ turn.rawTime || '--:--' }}</strong>
      </div>
    </header>

    <textarea
      v-if="editing"
      v-model="draftText"
      class="edit-area"
      spellcheck="false"
      @blur="saveEdit"
      @keydown="handleKeydown"
    />

    <div v-else class="stacked-text" :aria-label="turn.cleanText">
      <span v-for="(char, index) in chars" :key="index" class="char-cell">
        <span class="char">{{ char }}</span>
        <span v-if="getAnnotationAtIndex(index)" class="annotation-badge">
          {{ getAnnotationAtIndex(index) }}
        </span>
        <span class="tag-row">
          <TagBadge
            v-for="tag in getTagsAtIndex(index)"
            :key="tag.id"
            :tag="tag"
          />
        </span>
      </span>
    </div>

    <div v-if="blockAnnotationLabels.length" class="annotation-strip">
      <span v-for="(label, index) in blockAnnotationLabels" :key="`${label}-${index}`">
        {{ label }}
      </span>
    </div>

    <footer v-if="turn.warnings.length" class="warnings">
      <span>警告 {{ turn.warnings.length }}</span>
    </footer>
  </article>
</template>

<style scoped>
.corpus-line {
  position: relative;
  overflow: hidden;
  border: 1px solid rgb(36 42 54 / 8%);
  border-left: 4px solid #9aa7ba;
  border-radius: 12px;
  background: rgb(255 255 255 / 96%);
  padding: 11px 14px 12px;
  box-shadow: 0 4px 14px rgb(37 47 63 / 5%);
  cursor: pointer;
  transition:
    border-color 180ms ease,
    box-shadow 180ms ease,
    transform 180ms ease;
}

.corpus-line:hover {
  border-color: rgb(47 127 211 / 34%);
  border-left-color: #2f7fd3;
  box-shadow: 0 10px 24px rgb(37 47 63 / 9%);
  transform: translateY(-1px);
}

.corpus-line.active {
  border-color: #2f7fd3;
  border-left-color: #2f7fd3;
  background: #fbfdff;
  box-shadow:
    0 0 0 2px rgb(47 127 211 / 14%),
    0 12px 28px rgb(47 127 211 / 12%);
}

.corpus-line.speaker-P {
  border-left-color: #2f7fd3;
}

.corpus-line.speaker-C {
  border-left-color: #12b886;
}

.corpus-line.speaker-男2 {
  border-left-color: #f59f00;
}

.corpus-line.problem::before {
  position: absolute;
  top: 0;
  right: 0;
  left: 0;
  height: 3px;
  background: linear-gradient(90deg, #ff8787, #ffb86c);
  content: "";
}

.line-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 10px;
}

.identity {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 7px;
  color: #6f7888;
  font-size: 12px;
}

.speaker-name {
  display: inline-flex;
  border-radius: 999px;
  background: #edf4ff;
  color: #313846;
  padding: 2px 7px;
  font-size: 12px;
  font-weight: 760;
}

.turn-id {
  border-radius: 999px;
  background: #edf2ff;
  color: #4263eb;
  padding: 2px 7px;
  font-weight: 700;
}

.timepoint {
  border-radius: 999px;
  background: #1d2430;
  color: #fff;
  padding: 2px 7px;
  font-variant-numeric: tabular-nums;
  font-weight: 760;
}

.timing {
  display: grid;
  justify-items: end;
  gap: 2px;
  color: #8a93a2;
  font-size: 12px;
  white-space: nowrap;
}

.timing strong {
  color: #2f3541;
  font-weight: 680;
}

.stacked-text {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: 5px 4px;
}

.char-cell {
  display: inline-flex;
  min-width: 1.85em;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  vertical-align: top;
}

.char {
  min-width: 1.65em;
  border: 1px solid #dfe7f2;
  border-radius: 7px;
  background: #f4f8fc;
  color: #202837;
  font-size: 16px;
  font-weight: 650;
  line-height: 1.8;
  text-align: center;
}

.tag-row {
  display: flex;
  min-height: 18px;
  max-width: 110px;
  flex-wrap: wrap;
  justify-content: center;
  gap: 3px;
}

.annotation-badge {
  max-width: 6rem;
  overflow: hidden;
  border: 1px solid #f1d695;
  border-radius: 6px;
  padding: 3px 5px;
  background: #fff8db;
  color: #775200;
  font-size: 10px;
  font-weight: 760;
  line-height: 1;
  text-overflow: ellipsis;
  white-space: nowrap;
  box-shadow: 0 3px 8px rgb(138 90 0 / 10%);
}

.annotation-strip {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  margin-top: 10px;
}

.annotation-strip span {
  border: 1px solid #f1d695;
  border-radius: 8px;
  padding: 5px 7px;
  background: #fff8db;
  color: #775200;
  font-size: 12px;
  font-weight: 700;
}

.edit-area {
  width: 100%;
  min-height: 96px;
  resize: vertical;
  border: 1px solid #9fc5f1;
  border-radius: 10px;
  outline: 0;
  padding: 10px 12px;
  background: #fbfdff;
  color: #1d2430;
  font-size: 15px;
  line-height: 1.6;
}

.edit-area:focus {
  box-shadow: 0 0 0 3px rgb(47 127 211 / 16%);
}

.warnings {
  margin-top: 10px;
}

.warnings span {
  display: inline-flex;
  border-radius: 999px;
  padding: 3px 8px;
  background: #fff3bf;
  color: #9a5b00;
  font-size: 12px;
  font-weight: 650;
}

@media (max-width: 720px) {
  .line-header {
    align-items: stretch;
  }

  .identity {
    flex-wrap: wrap;
  }
}
</style>
