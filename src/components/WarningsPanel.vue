<script setup lang="ts">
import { computed } from 'vue'
import { useCorpusStore } from '@/stores/corpusStore'
import { formatTimepointCode } from '@/parsers/timeParser'

const corpusStore = useCorpusStore()
const warnings = computed(() => corpusStore.allWarnings)

function getWarningTimeLabel(timepoint: number) {
  const turn = corpusStore.turns.find(item => item.line === timepoint)
  return turn?.rawTime ?? formatTimepointCode(timepoint)
}

function jumpToTimepoint(timepoint: number) {
  const turn = corpusStore.turns.find(item => item.line === timepoint)
  if (!turn) return

  corpusStore.activeTurnId = turn.id

  requestAnimationFrame(() => {
    const el = document.querySelector(`[data-turn-id="${turn.id}"]`)
    el?.scrollIntoView({
      behavior: 'smooth',
      block: 'center',
    })
  })
}
</script>

<template>
  <aside class="warnings-panel">
    <div class="panel-heading">
      <div>
        <h2>语料检查</h2>
        <p>时间、区间与标注结构</p>
      </div>
      <span>{{ warnings.length }}</span>
    </div>

    <p v-if="warnings.length === 0" class="empty">
      暂无警告
    </p>

    <button
      v-for="warning in warnings"
      :key="warning.id"
      class="warning-item"
      type="button"
      @click="jumpToTimepoint(warning.line)"
    >
      <strong>时间点 {{ getWarningTimeLabel(warning.line) }}</strong>
      <span>{{ warning.message }}</span>
    </button>
  </aside>
</template>

<style scoped>
.warnings-panel {
  width: 310px;
  overflow-y: auto;
  border: 1px solid rgb(36 42 54 / 10%);
  border-radius: 16px;
  background: rgb(255 255 255 / 88%);
  padding: 14px;
  box-shadow: 0 14px 34px rgb(37 47 63 / 8%);
  backdrop-filter: blur(18px);
}

.panel-heading {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 14px;
}

.panel-heading h2 {
  margin: 0;
  color: #18202c;
  font-size: 16px;
  font-weight: 780;
}

.panel-heading p {
  margin: 4px 0 0;
  color: #7b8494;
  font-size: 12px;
}

.panel-heading span {
  min-width: 32px;
  border-radius: 999px;
  padding: 0 8px;
  background: #18202c;
  color: #fff;
  font-size: 12px;
  font-weight: 760;
  line-height: 24px;
  text-align: center;
}

.warning-item {
  display: block;
  width: 100%;
  margin-bottom: 9px;
  border: 1px solid #ffd8a8;
  border-radius: 12px;
  padding: 10px;
  background: linear-gradient(180deg, #fff9db, #fff4cc);
  color: #212529;
  cursor: pointer;
  text-align: left;
  transition:
    border-color 180ms ease,
    transform 180ms ease,
    box-shadow 180ms ease;
}

.warning-item:hover {
  border-color: #f59f00;
  box-shadow: 0 10px 24px rgb(245 159 0 / 16%);
  transform: translateY(-1px);
}

.warning-item strong {
  display: block;
  margin-bottom: 5px;
  color: #7a4600;
  font-size: 13px;
}

.warning-item span {
  color: #4d535f;
  font-size: 12px;
  line-height: 1.5;
}

.empty {
  border-radius: 12px;
  background: #f3f6fa;
  color: #798292;
  margin: 0;
  padding: 14px;
  font-size: 13px;
}

@media (max-width: 900px) {
  .warnings-panel {
    width: 100%;
    max-height: 230px;
  }
}
</style>
