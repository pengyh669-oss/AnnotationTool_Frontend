<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import AudioWaveform from '@/components/AudioWaveform.vue'
import CorpusPanel from '@/components/CorpusPanel.vue'
import { useCorpusStore } from '@/stores/corpusStore'
import rawCorpus from '@/data/data_complete/mock.json'
import type { ParsedCorpusTurn, RawCorpusInput } from '@/types/corpus'

const corpusStore = useCorpusStore()
const audioRef = ref<InstanceType<typeof AudioWaveform> | null>(null)
const warningCount = computed(() => corpusStore.allWarnings.length)
const dirtyCount = computed(() => corpusStore.dirtyIds.length)

onMounted(() => {
  corpusStore.loadCorpus(rawCorpus as RawCorpusInput)
})

watch(
  () => corpusStore.editingTurnId,
  turnId => {
    if (!turnId) {
      audioRef.value?.stopAnnotationLoop()
      return
    }

    const turn = corpusStore.turns.find(item => item.id === turnId)
    if (turn) {
      audioRef.value?.startAnnotationLoop(turn)
    }
  },
)

function handleJumpToTurn(turn: ParsedCorpusTurn) {
  audioRef.value?.jumpToTurn(turn)
}
</script>

<template>
  <div class="app">
    <header class="app-bar">
      <div class="title-group">
        <span class="product-mark">AnnotationTool</span>
        <div>
          <strong>语料标注工作台</strong>
          <span>音频联动标注与校对</span>
        </div>
      </div>
      <div class="session-stats" aria-label="当前语料状态">
        <span>{{ corpusStore.turns.length }} 条</span>
        <span>{{ warningCount }} 警告</span>
        <span>{{ dirtyCount }} 修改</span>
      </div>
    </header>

    <AudioWaveform ref="audioRef" class="media-deck" />

    <main class="main-layout">
      <CorpusPanel :on-jump-to-turn="handleJumpToTurn" />
    </main>
  </div>
</template>

<style scoped>
.app {
  display: flex;
  height: 100dvh;
  flex-direction: column;
  background:
    radial-gradient(circle at 16% -8%, rgb(47 127 211 / 10%), transparent 32rem),
    linear-gradient(180deg, #f8fafc 0%, #edf1f7 100%);
  color: #1d2430;
  overflow: hidden;
}

.app-bar {
  display: grid;
  min-height: 48px;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  border-bottom: 1px solid rgb(36 42 54 / 10%);
  background: rgb(255 255 255 / 92%);
  padding: 0 20px;
  box-shadow: 0 1px 0 rgb(255 255 255 / 80%);
  backdrop-filter: blur(20px);
}

.title-group {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 10px;
  line-height: 1.12;
}

.product-mark {
  display: inline-flex;
  align-items: center;
  border-radius: 999px;
  padding: 5px 9px;
  background: #1d2430;
  color: #fff;
  font-size: 12px;
  font-weight: 760;
  letter-spacing: 0;
}

.title-group strong {
  display: block;
  overflow: hidden;
  max-width: 100%;
  color: #151922;
  font-size: 16px;
  font-weight: 760;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.title-group span {
  display: block;
  margin-top: 2px;
  color: #737b8a;
  font-size: 11px;
}

.session-stats {
  display: flex;
  justify-content: flex-end;
  gap: 6px;
}

.session-stats span {
  border-radius: 999px;
  padding: 5px 9px;
  background: #f1f4f8;
  color: #4f5b6b;
  font-size: 12px;
  font-weight: 650;
  white-space: nowrap;
}

.media-deck {
  flex-shrink: 0;
}

.main-layout {
  display: flex;
  min-height: 0;
  flex: 1;
  overflow: hidden;
  padding: 10px;
  gap: 10px;
}

@media (max-width: 900px) {
  .app {
    overflow: auto;
  }

  .main-layout {
    flex-direction: column;
    overflow: visible;
    padding: 10px;
  }

  .app-bar {
    grid-template-columns: minmax(0, 1fr);
    padding: 0 10px;
  }

  .session-stats {
    display: none;
  }
}
</style>
