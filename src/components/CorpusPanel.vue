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
      turn.annotationLabels.some(label => label.toLowerCase().includes(keyword)) ||
      turn.cleanText.toLowerCase().includes(keyword) ||
      turn.rawText.toLowerCase().includes(keyword) ||
      turn.resolvedSpeaker?.toLowerCase().includes(keyword)
    )
  })
})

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
  props.onJumpToTurn?.(turn)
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
      <div class="search-control">
        <span>搜索</span>
        <input
          v-model="query"
          class="search-input"
          type="search"
          placeholder="字幕、时间戳、说话人、标注"
        />
      </div>
      <span class="result-count">{{ filteredTurns.length }} / {{ corpusStore.turns.length }}</span>
    </div>

    <div v-if="corpusStore.turns.length === 0" class="empty-state">
      <strong>暂无语料</strong>
      <span>请将 JSON 复制到 src/data/data_complete/mockCorpus.json。</span>
    </div>

    <div v-else class="turn-list">
      <CorpusLine
        v-for="turn in filteredTurns"
        :key="turn.id"
        :turn="turn"
        :active="turn.id === corpusStore.activeTurnId"
        :editing="turn.id === corpusStore.editingTurnId"
        @jump="handleJump"
      />
    </div>
  </section>
</template>

<style scoped>
.corpus-panel {
  min-width: 0;
  flex: 1;
  overflow-y: auto;
  padding: 0 4px 12px;
  scrollbar-color: #b9c2cf transparent;
}

.search-row {
  position: sticky;
  z-index: 2;
  top: 0;
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 10px;
  border: 1px solid rgb(38 46 60 / 8%);
  border-radius: 12px;
  background: rgb(255 255 255 / 94%);
  padding: 8px;
  box-shadow: 0 8px 24px rgb(37 47 63 / 7%);
  backdrop-filter: blur(16px);
}

.search-control {
  display: flex;
  min-width: 0;
  flex: 1;
  align-items: center;
  gap: 9px;
  border-radius: 9px;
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
  padding: 10px 0;
  font-size: 14px;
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
  gap: 10px;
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
