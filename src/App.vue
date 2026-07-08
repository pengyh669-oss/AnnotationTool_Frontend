<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import AudioWaveform from '@/components/AudioWaveform.vue'
import CorpusPanel from '@/components/CorpusPanel.vue'
import FileUploader from '@/components/FileUploader.vue'
import { useCorpusStore } from '@/stores/corpusStore'
import { fetchCorpusByPath, fetchCorpusFile, fetchUploadHistory } from '@/services/corpusApi'
import { commitUploadPair } from '@/services/uploadApi'
import type { UploadResult } from '@/services/uploadApi'
import type { UploadHistoryItem } from '@/services/corpusApi'
import type { ParsedCorpusTurn } from '@/types/corpus'

type UploadedPayload = NonNullable<UploadResult['data']>

const corpusStore = useCorpusStore()
const audioRef = ref<InstanceType<typeof AudioWaveform> | null>(null)
const warningCount = computed(() => corpusStore.allWarnings.length)
const dirtyCount = computed(() => corpusStore.dirtyIds.length)
const corpusQuery = ref('')
const interactionMode = ref<'play' | 'annotate'>('play')
const uploadHistory = ref<UploadHistoryItem[]>([])
const sourceError = ref('')
const showUploader = ref(false)
const showHistory = ref(false)
const showShortcuts = ref(false)
const currentSource = ref('')
const currentAudioSource = ref('')
const currentAudioUrl = ref('')
const pendingJsonUpload = ref<UploadedPayload | null>(null)
const pendingAudioUpload = ref<UploadedPayload | null>(null)

function clearPendingUploads() {
  pendingJsonUpload.value = null
  pendingAudioUpload.value = null
}

onMounted(() => {
  void refreshUploadHistory()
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

watch(interactionMode, mode => {
  if (mode === 'play') {
    corpusStore.setEditingTurn(null)
  }
})

function handleJumpToTurn(turn: ParsedCorpusTurn) {
  audioRef.value?.jumpToTurn(turn)
}

async function refreshUploadHistory() {
  uploadHistory.value = await fetchUploadHistory()
}

async function loadJsonSource(filename: string, audioPath = '', audioFilename = '') {
  sourceError.value = ''

  try {
    const data = await fetchCorpusFile(filename)
    corpusStore.loadCorpus(data)
    currentSource.value = filename
    currentAudioUrl.value = audioPath
    currentAudioSource.value = audioFilename
    clearPendingUploads()
    showUploader.value = false
    showHistory.value = false
  } catch (err) {
    sourceError.value = err instanceof Error ? err.message : '加载 JSON 失败'
    console.error('加载语料文件失败:', err)
  }
}

async function loadHistorySource(item: UploadHistoryItem) {
  sourceError.value = ''

  if (!item.audioPath || !item.audioFilename) {
    sourceError.value = '该历史记录缺少对应音频，请重新分别上传 JSON 和音频'
    return
  }

  try {
    const data = await fetchCorpusByPath(item.path)
    corpusStore.loadCorpus(data)
    currentSource.value = item.filename
    currentAudioUrl.value = item.audioPath
    currentAudioSource.value = item.audioFilename
    clearPendingUploads()
    showUploader.value = false
    showHistory.value = false
  } catch (err) {
    sourceError.value = err instanceof Error ? err.message : '加载 JSON 失败'
    console.error('加载历史语料文件失败:', err)
  }
}

async function tryLoadUploadedPair() {
  const jsonPayload = pendingJsonUpload.value
  const audioPayload = pendingAudioUpload.value

  if (!jsonPayload?.jsonFile || !audioPayload?.audioFile || !audioPayload.audioPath) {
    return
  }

  try {
    const pairResult = await commitUploadPair(jsonPayload.jsonFile, audioPayload.audioFile)
    if (!pairResult.success) {
      sourceError.value = pairResult.error || '保存 JSON 与音频对应关系失败'
      return
    }
  } catch (err) {
    sourceError.value = err instanceof Error ? err.message : '保存 JSON 与音频对应关系失败'
    return
  }

  await loadJsonSource(jsonPayload.jsonFile, audioPayload.audioPath, audioPayload.audioFile)
  await refreshUploadHistory()
}

async function handleJsonUploaded(payload: UploadedPayload) {
  if (!payload.jsonFile) {
    sourceError.value = 'JSON 上传结果无效'
    return
  }

  sourceError.value = ''
  pendingJsonUpload.value = payload
  if (!pendingAudioUpload.value) {
    sourceError.value = 'JSON 已上传，请继续上传对应音频'
  }
  await tryLoadUploadedPair()
}

async function handleAudioUploaded(payload: UploadedPayload) {
  if (!payload.audioFile || !payload.audioPath) {
    sourceError.value = '音频上传结果无效'
    return
  }

  sourceError.value = ''
  pendingAudioUpload.value = payload
  if (!pendingJsonUpload.value) {
    sourceError.value = '音频已上传，请继续上传对应 JSON'
  }
  await tryLoadUploadedPair()
}

function openUploadPicker() {
  clearPendingUploads()
  sourceError.value = ''
  showUploader.value = true
  showHistory.value = false
}

async function toggleHistory() {
  showHistory.value = !showHistory.value
  showUploader.value = false
  if (showHistory.value) {
    await refreshUploadHistory()
  }
}
</script>

<template>
  <div class="app">
    <header class="app-bar">
      <div class="title-group">
        <span class="product-mark">AnnotationTool</span>
        <div>
          <strong>语料标注工作台</strong>
          <span v-if="currentSource" class="source-label">数据源：{{ currentSource }}</span>
          <span v-else>音频联动标注与校对</span>
        </div>
      </div>

      <div class="header-right">
        <div class="session-stats" aria-label="当前语料状态">
          <span class="stat-item">
            <span class="stat-value">{{ corpusStore.turns.length }}</span>
            <span class="stat-label">条数</span>
          </span>
          <span class="stat-item stat-warning">
            <span class="stat-value">{{ warningCount }}</span>
            <span class="stat-label">警告</span>
          </span>
          <span class="stat-item stat-dirty">
            <span class="stat-value">{{ dirtyCount }}</span>
            <span class="stat-label">修改</span>
          </span>
        </div>

        <button
          class="shortcut-btn"
          title="快捷键"
          @click="showShortcuts = !showShortcuts"
        >
          ?
        </button>

        <button
          class="history-toggle-btn"
          :class="{ active: showHistory }"
          title="历史上传文件"
          @click="toggleHistory"
        >
          历史
        </button>

        <button
          class="upload-toggle-btn"
          :class="{ active: showUploader }"
          title="上传本地语料文件"
          @click="openUploadPicker"
        >
          上传
        </button>
      </div>
    </header>

    <transition name="slide-down">
      <section v-if="showUploader" class="upload-panel">
        <div class="panel-inner">
          <div class="panel-header">
            <span class="panel-title">上传本地语料文件</span>
            <span class="panel-desc">JSON 与音频分别上传，两项完成后自动载入</span>
            <button class="panel-close-btn" @click="showUploader = false">x</button>
          </div>
          <FileUploader
            :show-select-button="false"
            @json-uploaded="handleJsonUploaded"
            @audio-uploaded="handleAudioUploaded"
          />
          <p v-if="sourceError" class="source-error">{{ sourceError }}</p>
        </div>
      </section>
    </transition>

    <transition name="slide-down">
      <section v-if="showHistory" class="history-panel">
        <div class="panel-inner">
          <div class="panel-header">
            <span class="panel-title">历史上传文件</span>
            <span class="panel-desc">点击历史记录同时加载 JSON 与音频</span>
            <button class="panel-close-btn" @click="showHistory = false">x</button>
          </div>
          <p v-if="sourceError" class="source-error">{{ sourceError }}</p>
          <div v-if="uploadHistory.length" class="upload-history">
            <button
              v-for="item in uploadHistory"
              :key="item.filename"
              type="button"
              class="history-item"
              :class="{ incomplete: !item.audioPath }"
              :disabled="!item.audioPath"
              :title="item.audioFilename ? `音频：${item.audioFilename}` : '缺少对应音频'"
              @click="loadHistorySource(item)"
            >
              <span>
                {{ item.filename }}
                <small v-if="item.audioFilename">{{ item.audioFilename }}</small>
                <small v-else>缺少对应音频</small>
              </span>
              <time>{{ new Date(item.uploadedAt).toLocaleString() }}</time>
            </button>
          </div>
          <p v-else class="history-empty">暂无历史上传记录</p>
        </div>
      </section>
    </transition>

    <transition name="slide-down">
      <section v-if="showShortcuts" class="shortcut-panel">
        <div class="panel-inner">
          <div class="panel-header">
            <span class="panel-title">键盘快捷键</span>
            <button class="panel-close-btn" @click="showShortcuts = false">x</button>
          </div>
          <div class="shortcut-grid">
            <div class="shortcut-item">
              <kbd>Space</kbd>
              <span>播放 / 暂停音频</span>
            </div>
            <div class="shortcut-item">
              <kbd>Esc</kbd>
              <span>取消标注编辑</span>
            </div>
            <div class="shortcut-item">
              <kbd>Ctrl + Enter</kbd>
              <span>保存标注</span>
            </div>
            <div class="shortcut-item">
              <kbd>双击</kbd>
              <span>进入标注编辑模式</span>
            </div>
          </div>
        </div>
      </section>
    </transition>

    <AudioWaveform
      ref="audioRef"
      class="media-deck"
      :audio-url="currentAudioUrl"
      :audio-name="currentAudioSource"
    />

    <main class="main-layout">
      <CorpusPanel
        :on-jump-to-turn="handleJumpToTurn"
        :query="corpusQuery"
        :interaction-mode="interactionMode"
      />
      <aside class="side-control-panel">
        <header class="side-control-header">
          <div>
            <h2>语料控制</h2>
            <p>搜索、播放与标注</p>
          </div>
          <span>{{ corpusStore.turns.length }}</span>
        </header>

        <div class="side-control-section">
          <label class="side-search">
            <span>搜索语料</span>
            <input
              v-model="corpusQuery"
              type="search"
              placeholder="字幕、时间戳、说话人、标注"
            >
          </label>
        </div>

        <div class="side-control-section">
          <span class="section-label">工作模式</span>
          <div class="side-mode-switch">
            <button
              type="button"
              :class="{ active: interactionMode === 'play' }"
              @click="interactionMode = 'play'"
            >
              播放模式
            </button>
            <button
              type="button"
              :class="{ active: interactionMode === 'annotate' }"
              @click="interactionMode = 'annotate'"
            >
              标注模式
            </button>
          </div>
        </div>
      </aside>
    </main>
  </div>
</template>

<style scoped>
.app {
  display: flex;
  height: 100dvh;
  flex-direction: column;
  background: #f4ede2;
  color: #1d2430;
  overflow: hidden;
}

.app-bar {
  z-index: 10;
  display: grid;
  min-height: 46px;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  border-bottom: 1px solid rgb(36 42 54 / 8%);
  background: #fff;
  padding: 0 18px;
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
  background: #1d2430;
  color: #fff;
  padding: 5px 9px;
  font-size: 12px;
  font-weight: 760;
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

.source-label {
  color: #2f7fd3 !important;
  font-weight: 600 !important;
}

.header-right,
.session-stats {
  display: flex;
  align-items: center;
  gap: 8px;
}

.session-stats {
  gap: 4px;
}

.stat-item {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  border-radius: 999px;
  background: #f4ede1;
  padding: 4px 8px;
  font-size: 11px;
  font-weight: 650;
  white-space: nowrap;
}

.stat-value {
  color: #1d2430;
  font-weight: 760;
}

.stat-label {
  color: #737b8a;
  font-weight: 500;
}

.stat-warning .stat-value {
  color: #b85c00;
}

.stat-dirty .stat-value {
  color: #2f7fd3;
}

.shortcut-btn,
.history-toggle-btn,
.upload-toggle-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: 999px;
  background: #f4ede1;
  color: #4f5b6b;
  cursor: pointer;
  padding: 5px 12px;
  font-size: 12px;
  font-weight: 700;
  white-space: nowrap;
}

.shortcut-btn {
  width: 28px;
  height: 28px;
  padding: 0;
  border: 1px solid rgb(36 42 54 / 15%);
  font-size: 14px;
}

.shortcut-btn:hover,
.history-toggle-btn:hover,
.upload-toggle-btn:hover {
  background: #e3d9c9;
  color: #1d2430;
}

.history-toggle-btn.active,
.upload-toggle-btn.active {
  background: #2f7fd3;
  color: #fff;
}

.upload-panel,
.history-panel,
.shortcut-panel {
  flex-shrink: 0;
  overflow: hidden;
  border-bottom: 1px solid rgb(36 42 54 / 8%);
  background: #fff;
}

.panel-inner {
  max-width: 640px;
  margin: 0 auto;
  padding: 16px 20px;
}

.panel-header {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 10px;
  margin-bottom: 12px;
}

.panel-title {
  color: #151922;
  font-size: 14px;
  font-weight: 700;
}

.panel-desc {
  flex: 1;
  color: #8b95a5;
  font-size: 12px;
}

.panel-close-btn {
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: #8b95a5;
  cursor: pointer;
  padding: 2px 6px;
  font-size: 14px;
}

.panel-close-btn:hover {
  background: #f4ede1;
  color: #1d2430;
}

.source-error {
  margin: 10px 0 0;
  border-radius: 6px;
  background: #fff1f0;
  color: #c92a2a;
  padding: 8px 10px;
  font-size: 12px;
  font-weight: 600;
}

.upload-history {
  display: grid;
  gap: 6px;
}

.history-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  border: 1px solid #e3d9c9;
  border-radius: 7px;
  background: #faf5ec;
  color: #1d2430;
  cursor: pointer;
  padding: 7px 10px;
  text-align: left;
}

.history-item:hover {
  border-color: #b9d5f4;
  background: #f2f7fd;
}

.history-item:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.history-item.incomplete {
  border-style: dashed;
}

.history-item span {
  display: grid;
  gap: 2px;
  min-width: 0;
  overflow: hidden;
  font-size: 12px;
  font-weight: 650;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.history-item small {
  overflow: hidden;
  color: #737b8a;
  font-size: 11px;
  font-weight: 500;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.history-item time {
  flex-shrink: 0;
  color: #8b95a5;
  font-size: 11px;
}

.history-empty {
  margin: 0;
  border-radius: 10px;
  background: #faf5ec;
  color: #8b95a5;
  padding: 14px;
  font-size: 13px;
}

.shortcut-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
  gap: 8px;
}

.shortcut-item {
  display: flex;
  align-items: center;
  gap: 10px;
  border: 1px solid rgb(36 42 54 / 6%);
  border-radius: 8px;
  background: #faf5ec;
  padding: 6px 10px;
}

.shortcut-item kbd {
  display: inline-flex;
  min-width: 28px;
  height: 22px;
  align-items: center;
  justify-content: center;
  border: 1px solid rgb(36 42 54 / 20%);
  border-radius: 5px;
  background: #fff;
  color: #1d2430;
  padding: 0 6px;
  font-family: monospace;
  font-size: 11px;
  font-weight: 700;
}

.shortcut-item span {
  color: #4f5b6b;
  font-size: 12px;
  font-weight: 500;
}

.slide-down-enter-active,
.slide-down-leave-active {
  transition: all 0.2s ease;
}

.slide-down-enter-from,
.slide-down-leave-to {
  opacity: 0;
  max-height: 0;
  padding-top: 0;
  padding-bottom: 0;
}

.slide-down-enter-to,
.slide-down-leave-from {
  opacity: 1;
  max-height: 400px;
}

.media-deck {
  flex-shrink: 0;
}

.main-layout {
  display: flex;
  min-height: 0;
  flex: 1;
  gap: 6px;
  overflow: hidden;
  padding: 6px;
}

.side-control-panel {
  width: 280px;
  flex-shrink: 0;
  overflow-y: auto;
  border: 1px solid rgb(36 42 54 / 10%);
  border-radius: 12px;
  background: #fff;
  padding: 18px 16px;
  box-shadow: 0 1px 4px rgb(36 42 54 / 4%);
}

.side-control-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 18px;
}

.side-control-header h2 {
  margin: 0;
  color: #1d2430;
  font-size: 15px;
  font-weight: 760;
}

.side-control-header p {
  margin: 5px 0 0;
  color: #8b95a5;
  font-size: 12px;
}

.side-control-header > span {
  min-width: 34px;
  border-radius: 999px;
  background: #1d2430;
  color: #fff;
  padding: 0 9px;
  font-size: 12px;
  font-weight: 760;
  line-height: 26px;
  text-align: center;
}

.side-control-section {
  display: grid;
  gap: 8px;
  margin-bottom: 16px;
}

.section-label,
.side-search span {
  color: #6b7484;
  font-size: 12px;
  font-weight: 700;
}

.side-search {
  display: grid;
  gap: 8px;
}

.side-search input {
  width: 100%;
  border: 1px solid #e3d9c9;
  border-radius: 10px;
  outline: 0;
  background: #faf5ec;
  color: #18202c;
  padding: 10px 12px;
  font-size: 13px;
}

.side-search input:focus {
  border-color: #9fc5f1;
  background: #fff;
  box-shadow: 0 0 0 3px rgb(47 127 211 / 14%);
}

.side-mode-switch {
  display: grid;
  grid-template-columns: 1fr 1fr;
  overflow: hidden;
  border: 1px solid #e3d9c9;
  border-radius: 10px;
  background: #f4ede1;
  padding: 3px;
}

.side-mode-switch button {
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: #657083;
  cursor: pointer;
  padding: 8px 6px;
  font-size: 12px;
  font-weight: 700;
}

.side-mode-switch button.active {
  background: #2f7fd3;
  color: #fff;
  box-shadow: 0 2px 6px rgb(47 127 211 / 16%);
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

  .side-control-panel {
    width: 100%;
    order: -1;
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
