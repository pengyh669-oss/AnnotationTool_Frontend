<script setup lang="ts">
import { computed, ref } from 'vue'
import { useCorpusStore } from '@/stores/corpusStore'
import { formatTimepointCode } from '@/parsers/timeParser'

const corpusStore = useCorpusStore()
const warnings = computed(() => corpusStore.allWarnings)
const collapsed = ref(false)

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
  <aside class="warnings-panel" :class="{ collapsed }">
    <div class="panel-heading">
      <button
        v-if="collapsed"
        class="expand-btn"
        type="button"
        title="展开警告面板"
        @click="collapsed = false"
      >
        <span class="collapsed-count">{{ warnings.length }}</span>
        <span class="expand-icon">&#x25C0;</span>
      </button>
      <template v-else>
        <div>
          <h2>语料检查</h2>
          <p>时间、区间与标注结构</p>
        </div>
        <div class="heading-right">
          <span>{{ warnings.length }}</span>
          <button
            class="collapse-btn"
            type="button"
            title="折叠面板"
            @click="collapsed = true"
          >
            &#x25B6;
          </button>
        </div>
      </template>
    </div>

    <template v-if="!collapsed">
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
    </template>
  </aside>
</template>

<style scoped>
.warnings-panel {
  width: 280px;
  overflow-y: auto;
  border: 1px solid rgb(36 42 54 / 10%);
  border-radius: 12px;
  background: #fff;
  padding: 14px;
  box-shadow: 0 1px 4px rgb(36 42 54 / 4%);
  flex-shrink: 0;
}

.panel-heading {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 14px;
}

.heading-right {
  display: flex;
  align-items: center;
  gap: 6px;
}

.collapse-btn,
.expand-btn {
  border: none;
  background: #f4ede1;
  border-radius: 6px;
  padding: 2px 8px;
  font-size: 11px;
  color: #6b7484;
  cursor: pointer;
  transition: background 0.15s ease, color 0.15s ease;
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.collapse-btn:hover,
.expand-btn:hover {
  background: #e3d9c9;
  color: #1d2430;
}

.expand-btn {
  flex-direction: row-reverse;
}

.collapsed-count {
  min-width: 20px;
  border-radius: 999px;
  background: #1d2430;
  color: #fff;
  font-size: 12px;
  font-weight: 700;
  line-height: 20px;
  text-align: center;
  padding: 0 6px;
}

.expand-icon {
  font-size: 10px;
}

.warnings-panel.collapsed {
  width: auto;
  min-width: unset;
  padding: 10px;
  overflow: visible;
}

.warnings-panel.collapsed .panel-heading {
  margin-bottom: 0;
}

.panel-heading h2 {
  margin: 0;
  color: #1d2430;
  font-size: 15px;
  font-weight: 700;
}

.panel-heading p {
  margin: 4px 0 0;
  color: #8b95a5;
  font-size: 12px;
}

.panel-heading span {
  min-width: 32px;
  border-radius: 999px;
  padding: 0 8px;
  background: #1d2430;
  color: #fff;
  font-size: 12px;
  font-weight: 700;
  line-height: 24px;
  text-align: center;
}

.warning-item {
  display: block;
  width: 100%;
  margin-bottom: 6px;
  border: 1px solid rgb(36 42 54 / 8%);
  border-left: 3px solid #f59f00;
  border-radius: 0 10px 10px 0;
  padding: 8px 10px;
  background: #fff;
  color: #1d2430;
  cursor: pointer;
  text-align: left;
  transition: border-color 0.15s ease, box-shadow 0.15s ease, background 0.15s ease;
}

.warning-item:hover {
  border-color: #f59f00;
  box-shadow: 0 2px 8px rgb(245 159 0 / 10%);
  background: #fffbeb;
}

.warning-item strong {
  display: block;
  margin-bottom: 4px;
  color: #b86e00;
  font-size: 12px;
  font-weight: 700;
}

.warning-item span {
  color: #4f5b6b;
  font-size: 12px;
  line-height: 1.5;
}

.empty {
  border-radius: 10px;
  background: #f4ede2;
  color: #8b95a5;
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
