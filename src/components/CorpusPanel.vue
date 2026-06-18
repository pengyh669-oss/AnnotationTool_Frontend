<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useCorpusStore } from '@/stores/corpusStore'
import CorpusLine from '@/components/CorpusLine.vue'
import { formatTimepointCode } from '@/parsers/timeParser'
import type { ParsedCorpusTurn } from '@/types/corpus'

const props = defineProps<{
  onJumpToTurn?: (turn: ParsedCorpusTurn) => void
}>()

const corpusStore = useCorpusStore()
const query = ref('')
const interactionMode = ref<'play' | 'annotate'>('play')
const isAutoScrolling = ref(false)
const isUserScrolling = ref(false)

let resumeAutoScrollTimer: number | undefined

const filteredTurns = computed(() => {
  const keyword = query.value.trim().toLowerCase()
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
  if (interactionMode.value !== 'play') return
  props.onJumpToTurn?.(turn)
}

function setInteractionMode(mode: 'play' | 'annotate') {
  interactionMode.value = mode

  if (mode === 'play') {
    corpusStore.setEditingTurn(null)
  }
}

function pauseAutoScroll() {
  if (isAutoScrolling.value) return

  isUserScrolling.value = true

  if (resumeAutoScrollTimer) {
    window.clearTimeout(resumeAutoScrollTimer)
  }

  resumeAutoScrollTimer = window.setTimeout(() => {
    isUserScrolling.value = false
  }, 2500)
}

watch(
  () => corpusStore.activeTurnId,
  id => {
    if (!id) return
    scrollActiveTurnIntoView(id)
  },
)
</script>

<template>
  <section class="corpus-panel" aria-label="语料列表" @scroll.passive="pauseAutoScroll">
    <div class="search-row">
      <div class="mode-switch" aria-label="播放模式与标注模式">
        <button
          type="button"
          :class="{ active: interactionMode === 'play' }"
          @click="setInteractionMode('play')"
        >
          播放模式
        </button>
        <button
          type="button"
          :class="{ active: interactionMode === 'annotate' }"
          @click="setInteractionMode('annotate')"
        >
          标注模式
        </button>
      </div>
      <div class="search-control">
        <span>搜索</span>
        <input
          v-model="query"
          class="search-input"
          type="search"
          placeholder="字幕、时间戳、说话人、标注"
        />
      </div>
      <span class="result-count">
        {{ groupedTurns.length }} 组 / {{ filteredTurns.length }} 条
      </span>
    </div>

    <div v-if="corpusStore.turns.length === 0" class="empty-state">
      <strong>暂无语料</strong>
      <span>请将 JSON 复制到 src/data/data_complete/mockCorpus.json。</span>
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
            :editing="interactionMode === 'annotate' && turn.id === corpusStore.editingTurnId"
            :annotation-mode="interactionMode === 'annotate'"
            compact-time
            @jump="handleJump"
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
  padding: 0 2px 10px;
  scrollbar-color: #b9c2cf transparent;
}

.search-row {
  position: sticky;
  z-index: 2;
  top: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
  border: 1px solid rgb(38 46 60 / 8%);
  border-radius: 10px;
  background: rgb(255 255 255 / 94%);
  padding: 6px;
  box-shadow: 0 6px 18px rgb(37 47 63 / 6%);
  backdrop-filter: blur(16px);
}

.mode-switch {
  display: inline-flex;
  flex: none;
  overflow: hidden;
  border: 1px solid #d6e0ec;
  border-radius: 8px;
  background: #eef3f9;
  padding: 2px;
}

.mode-switch button {
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: #657083;
  padding: 6px 10px;
  font-size: 12px;
  font-weight: 750;
  cursor: pointer;
  white-space: nowrap;
}

.mode-switch button.active {
  background: #2f7fd3;
  color: #fff;
  box-shadow: 0 4px 10px rgb(47 127 211 / 18%);
}

.search-control {
  display: flex;
  min-width: 0;
  flex: 1;
  align-items: center;
  gap: 9px;
  border-radius: 7px;
  background: #f3f6fa;
  padding: 0 10px;
}

.search-control span {
  color: #7b8494;
  font-size: 12px;
  font-weight: 700;
}

.search-input {
  min-width: 0;
  flex: 1;
  border: 0;
  outline: 0;
  background: transparent;
  color: #18202c;
  padding: 8px 0;
  font-size: 13px;
}

.search-input:focus {
  box-shadow: none;
}

.result-count {
  border-radius: 999px;
  background: #eef3f9;
  padding: 5px 9px;
  color: #6b7484;
  font-size: 12px;
  font-weight: 650;
  white-space: nowrap;
}

.turn-list {
  display: grid;
  gap: 8px;
}

.time-group {
  overflow: hidden;
  border: 1px solid rgb(36 42 54 / 8%);
  border-radius: 14px;
  background: rgb(255 255 255 / 88%);
  box-shadow: 0 4px 14px rgb(37 47 63 / 5%);
}

.time-group.active {
  border-color: rgb(47 127 211 / 34%);
  box-shadow:
    0 0 0 2px rgb(47 127 211 / 12%),
    0 10px 24px rgb(47 127 211 / 10%);
}

.time-group-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  border-bottom: 1px solid rgb(36 42 54 / 7%);
  background: linear-gradient(180deg, #f8fafc, #f1f5fa);
  padding: 8px 12px;
}

.time-group-header div {
  display: flex;
  align-items: center;
  gap: 8px;
}

.time-group-header strong {
  border-radius: 999px;
  background: #1d2430;
  color: #fff;
  padding: 2px 8px;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  font-weight: 760;
}

.time-group-header span {
  color: #6b7484;
  font-size: 12px;
  font-weight: 650;
  white-space: nowrap;
}

.time-group-lines {
  display: grid;
  gap: 6px;
  padding: 8px;
}

.empty-state {
  display: flex;
  min-height: 220px;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  border: 1px dashed #c7ced8;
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
