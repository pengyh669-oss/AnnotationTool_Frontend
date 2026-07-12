<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import { useCorpusStore } from '@/stores/corpusStore'
import CorpusLine from '@/components/CorpusLine.vue'
import { formatTimepointCode } from '@/parsers/timeParser'
import type { ParsedCorpusTurn } from '@/types/corpus'

const props = defineProps<{
  onJumpToTurn?: (turn: ParsedCorpusTurn) => void
  query: string
  interactionMode: 'play' | 'annotate'
}>()

const corpusStore = useCorpusStore()
const isAutoScrolling = ref(false)
const isUserScrolling = ref(false)

let resumeAutoScrollTimer: number | undefined

const filteredTurns = computed(() => {
  const keyword = props.query.trim().toLowerCase()
  if (!keyword) return corpusStore.turns

  return corpusStore.turns.filter(turn => {
    return (
      String(turn.line).includes(keyword) ||
      turn.rawTime?.toLowerCase().includes(keyword) ||
      turn.turnId?.toLowerCase().includes(keyword) ||
      formatTimepointCode(turn.line).includes(keyword) ||
      turn.cleanText.toLowerCase().includes(keyword) ||
      turn.rawText.toLowerCase().includes(keyword) ||
      turn.resolvedSpeaker?.toLowerCase().includes(keyword)
    )
  })
})

const groupedTurns = computed(() => {
  const groups: {
    id: string
    timeLabel: string
    startTime: number | null
    endTime: number | null
    turns: ParsedCorpusTurn[]
  }[] = []

  for (const turn of filteredTurns.value) {
    const key = turn.rawTime ?? `line-${turn.line}`
    const lastGroup = groups.at(-1)

    if (lastGroup && lastGroup.id === key) {
      lastGroup.turns.push(turn)
      lastGroup.endTime = turn.endTime ?? lastGroup.endTime
      continue
    }

    groups.push({
      id: key,
      timeLabel: turn.rawTime ?? formatTimepointCode(turn.line),
      startTime: turn.startTime,
      endTime: turn.endTime,
      turns: [turn],
    })
  }

  return groups
})

function isGroupActive(turns: ParsedCorpusTurn[]) {
  return turns.some(turn => turn.id === corpusStore.activeTurnId)
}

function getGroupDurationLabel(group: { startTime: number | null; endTime: number | null }) {
  if (group.startTime === null || group.endTime === null) return ''
  const duration = group.endTime - group.startTime
  return duration > 0 ? `+ ${duration.toFixed(3)}` : ''
}

function scrollActiveTurnIntoView(id: string) {
  if (isUserScrolling.value) return

  requestAnimationFrame(() => {
    const el = document.querySelector(`[data-turn-id="${id}"]`)
    isAutoScrolling.value = true
    el?.scrollIntoView({
      behavior: 'smooth',
      block: 'center',
    })

    window.setTimeout(() => {
      isAutoScrolling.value = false
    }, 700)
  })
}

function handleJump(turn: ParsedCorpusTurn) {
  if (props.interactionMode !== 'play') return
  props.onJumpToTurn?.(turn)
}

function pauseAutoScroll(duration = 2500, force = false) {
  if (isAutoScrolling.value && !force) return

  isUserScrolling.value = true

  if (resumeAutoScrollTimer) {
    window.clearTimeout(resumeAutoScrollTimer)
  }

  resumeAutoScrollTimer = window.setTimeout(() => {
    isUserScrolling.value = false
  }, duration)
}

function holdAutoScrollForAnnotation() {
  if (props.interactionMode !== 'annotate') return
  pauseAutoScroll(3000, true)
}

watch(
  () => corpusStore.activeTurnId,
  id => {
    if (!id) return
    scrollActiveTurnIntoView(id)
  },
)

onUnmounted(() => {
  if (resumeAutoScrollTimer) {
    window.clearTimeout(resumeAutoScrollTimer)
  }
})
</script>

<template>
  <section class="corpus-panel" aria-label="语料列表" @scroll.passive="pauseAutoScroll">
    <div v-if="corpusStore.turns.length === 0" class="empty-state">
      <strong>暂无语料</strong>
      <span>请点击右上角上传，分别上传 JSON 标注文件和对应音频。</span>
    </div>

    <div v-else class="turn-list">
      <article
        v-for="group in groupedTurns"
        :key="`${group.id}-${group.turns[0]?.id ?? 'empty'}`"
        class="time-group"
        :class="{ active: isGroupActive(group.turns) }"
      >
        <header class="time-group-header">
          <div>
            <strong>{{ group.timeLabel }}</strong>
            <span v-if="getGroupDurationLabel(group)">
              {{ getGroupDurationLabel(group) }}
            </span>
          </div>
          <span>{{ group.turns.length }} 条发言</span>
        </header>

        <div class="time-group-lines">
          <CorpusLine
            v-for="turn in group.turns"
            :key="turn.id"
            :turn="turn"
            :active="turn.id === corpusStore.activeTurnId"
            :editing="props.interactionMode === 'annotate' && turn.id === corpusStore.editingTurnId"
            :annotation-mode="props.interactionMode === 'annotate'"
            compact-time
            @jump="handleJump"
            @hold-scroll="holdAutoScrollForAnnotation"
          />
        </div>
      </article>
    </div>
  </section>
</template>

<style scoped>
.corpus-panel {
  min-width: 0;
  flex: 1;
  overflow-y: auto;
  padding: 0 0 4px;
  scrollbar-color: #d3c8b8 transparent;
}

.turn-list {
  display: grid;
  gap: 6px;
}

.time-group {
  overflow: hidden;
  border: 1px solid rgb(36 42 54 / 10%);
  border-radius: 9px;
  background: #fff;
  box-shadow: 0 1px 3px rgb(36 42 54 / 3%);
}

.time-group.active {
  border-color: rgb(47 127 211 / 28%);
  box-shadow:
    0 0 0 2px rgb(47 127 211 / 10%),
    0 4px 14px rgb(47 127 211 / 8%);
}

.time-group-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  border-bottom: 1px solid rgb(36 42 54 / 6%);
  background: #fdfbf7;
  padding: 5px 10px;
}

.time-group-header div {
  display: flex;
  align-items: center;
  gap: 6px;
}

.time-group-header strong {
  border-radius: 999px;
  background: #1d2430;
  color: #fff;
  padding: 1px 7px;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  font-weight: 760;
}

.time-group-header span {
  color: #6b7484;
  font-size: 11px;
  font-weight: 650;
  white-space: nowrap;
}

.time-group-lines {
  display: grid;
  gap: 5px;
  padding: 6px;
}

.empty-state {
  display: flex;
  min-height: 220px;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  border: 1px dashed #d2c8b6;
  border-radius: 18px;
  background: rgb(255 255 255 / 70%);
  color: #5c6570;
  text-align: center;
}

.empty-state strong {
  color: #212529;
  font-size: 18px;
}
</style>
