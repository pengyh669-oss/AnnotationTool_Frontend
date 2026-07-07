<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import WaveSurfer from 'wavesurfer.js'
import RegionsPlugin from 'wavesurfer.js/dist/plugins/regions.esm.js'
import { useCorpusStore } from '@/stores/corpusStore'
import type { ParsedCorpusTurn } from '@/types/corpus'

const waveformRef = ref<HTMLDivElement | null>(null)
const props = withDefaults(defineProps<{
  audioUrl?: string
  audioName?: string
}>(), {
  audioUrl: '',
  audioName: '',
})
const audioReady = ref(false)
const audioError = ref<string | null>(null)
const isPlaying = ref(false)
const currentTime = ref(0)
const duration = ref(0)
const playbackRate = ref(1)
const skipStep = ref(2)
const hoverTime = ref(0)
const hoverPercent = ref(0)
const showHoverTime = ref(false)
const corpusStore = useCorpusStore()

let wavesurfer: WaveSurfer | null = null
let regions: ReturnType<typeof RegionsPlugin.create> | null = null
let skipRepeatTimer: ReturnType<typeof window.setInterval> | null = null
let annotationLoop:
  | {
      turnId: string
      start: number
      end: number
      resumeOnStop: boolean
    }
  | null = null

const statusText = computed(() => {
  if (audioError.value) return audioError.value
  if (!props.audioUrl) return '请上传音频'
  if (audioReady.value) return '音频已就绪'
  return '正在加载音频'
})

const currentTurn = computed(() => {
  if (!corpusStore.activeTurnId) return null
  return corpusStore.turns.find(t => t.id === corpusStore.activeTurnId) ?? null
})

const currentTurnPreview = computed(() => {
  if (!currentTurn.value) return ''
  const speaker = currentTurn.value.resolvedSpeaker || '未标注'
  const text = (currentTurn.value.cleanText || '').slice(0, 60)
  return `${speaker}: ${text}${text.length >= 60 ? '...' : ''}`
})

const availableRates = [0.5, 0.75, 1, 1.25, 1.5, 2]
const skipOptions = [2, 5, 10]

const progressPercent = computed(() => {
  if (duration.value <= 0) return 0
  return Math.min((currentTime.value / duration.value) * 100, 100)
})

const canSkipBackward = computed(() => audioReady.value && currentTime.value > 0)
const canSkipForward = computed(() => audioReady.value && duration.value > 0 && currentTime.value < duration.value)

const progressRegions = computed(() => {
  if (duration.value <= 0) return []
  return corpusStore.turns
    .filter(t => t.startTime !== null && t.endTime !== null)
    .map(t => ({
      id: t.id,
      left: ((t.startTime! / duration.value) * 100).toFixed(2) + '%',
      width: (((t.endTime! - t.startTime!) / duration.value) * 100).toFixed(2) + '%',
      label: t.rawTime || '',
    }))
})

const speakerColors: Record<string, string> = {
  'P': '#2f7fd3',
  'C': '#27ae60',
  '男2': '#e67e22',
} as const;

function setPlaybackRate(rate: number) {
  playbackRate.value = rate
  wavesurfer?.setPlaybackRate(rate)
}

function setSkipStep(step: number) {
  skipStep.value = step
}

function seekByDelta(delta: number) {
  if (!wavesurfer || !audioReady.value) return
  const target = Math.max(0, Math.min(duration.value, currentTime.value + delta))
  wavesurfer.setTime(target)
}

function skipBackward() {
  seekByDelta(-skipStep.value)
}

function skipForward() {
  seekByDelta(skipStep.value)
}

function stopSkipRepeat() {
  if (!skipRepeatTimer) return
  window.clearInterval(skipRepeatTimer)
  skipRepeatTimer = null
}

function startSkipRepeat(direction: -1 | 1) {
  if (!audioReady.value) return

  stopSkipRepeat()
  seekByDelta(direction * skipStep.value)
  skipRepeatTimer = window.setInterval(() => {
    seekByDelta(direction * skipStep.value)
  }, 280)
}

function seekByClick(event: MouseEvent) {
  if (!wavesurfer || !audioReady.value) return
  const track = event.currentTarget as HTMLElement
  const rect = track.getBoundingClientRect()
  const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width))
  const time = ratio * duration.value
  wavesurfer.setTime(time)
}

function updateHoverTime(event: MouseEvent) {
  if (!audioReady.value || duration.value <= 0) return

  const track = event.currentTarget as HTMLElement
  const rect = track.getBoundingClientRect()
  const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width))
  hoverPercent.value = ratio * 100
  hoverTime.value = ratio * duration.value
  showHoverTime.value = true
}

function hideHoverTime() {
  showHoverTime.value = false
}

function resetAudioState() {
  annotationLoop = null
  stopSkipRepeat()
  audioReady.value = false
  audioError.value = null
  isPlaying.value = false
  currentTime.value = 0
  duration.value = 0
}

function loadAudioSource(audioUrl: string) {
  if (!wavesurfer) return

  resetAudioState()

  if (!audioUrl) {
    wavesurfer.empty()
    regions?.clearRegions()
    return
  }

  void wavesurfer.load(audioUrl).catch(() => {
    audioReady.value = false
    audioError.value = props.audioName ? `音频加载失败：${props.audioName}` : '音频加载失败，请重新上传'
  })
}

function handleKeyboard(event: KeyboardEvent) {
  if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return
  if (event.key === ' ') {
    event.preventDefault()
    togglePlayback()
    return
  }
  if (event.key === 'ArrowLeft') {
    event.preventDefault()
    skipBackward()
    return
  }
  if (event.key === 'ArrowRight') {
    event.preventDefault()
    skipForward()
  }
}

function formatTime(value: number) {
  const safeValue = Number.isFinite(value) ? Math.max(0, value) : 0
  const minutes = Math.floor(safeValue / 60)
  const seconds = Math.floor(safeValue % 60)
  return `${minutes}:${String(seconds).padStart(2, '0')}`
}

function createRegions() {
  if (!regions) return

  regions.clearRegions()

  for (const turn of corpusStore.turns) {
    if (turn.startTime === null || turn.endTime === null) continue
    if (turn.endTime <= turn.startTime) continue

    const speaker = turn.resolvedSpeaker || 'unknown'
    const color = speakerColors[speaker] ?? '#8b95a5'

    regions.addRegion({
      id: turn.id,
      start: turn.startTime,
      end: turn.endTime,
      drag: false,
      resize: false,
      color: color + '18',
    })
  }
}

function jumpToTurn(turn: ParsedCorpusTurn) {
  if (!wavesurfer || turn.startTime === null) return

  annotationLoop = null
  wavesurfer.setTime(turn.startTime)
  void wavesurfer.play()
}

function startAnnotationLoop(turn: ParsedCorpusTurn) {
  if (!wavesurfer || turn.startTime === null || turn.endTime === null) return
  if (turn.endTime <= turn.startTime) return

  annotationLoop = {
    turnId: turn.id,
    start: turn.startTime,
    end: turn.endTime,
    resumeOnStop: true,
  }

  wavesurfer.setTime(turn.startTime)
  void wavesurfer.play()
}

function stopAnnotationLoop() {
  if (!wavesurfer || !annotationLoop) return

  const loop = annotationLoop
  annotationLoop = null

  if (loop.resumeOnStop) {
    wavesurfer.setTime(loop.end)
    void wavesurfer.play()
  }
}

function togglePlayback() {
  if (!wavesurfer || !audioReady.value) return
  if (annotationLoop && isPlaying.value) {
    annotationLoop.resumeOnStop = false
  } else if (annotationLoop) {
    annotationLoop.resumeOnStop = true
    wavesurfer.setTime(annotationLoop.start)
  }
  wavesurfer.playPause()
}

function updatePlaybackTime(time: number) {
  const safeTime = Number.isFinite(time) ? Math.max(0, time) : 0
  const safeDuration = wavesurfer?.getDuration() ?? duration.value
  duration.value = Number.isFinite(safeDuration) ? safeDuration : 0
  currentTime.value = duration.value > 0 ? Math.min(safeTime, duration.value) : safeTime
  corpusStore.setActiveTurnByTime(currentTime.value)

  if (
    wavesurfer &&
    annotationLoop &&
    currentTime.value >= annotationLoop.end
  ) {
    wavesurfer.setTime(annotationLoop.start)
    void wavesurfer.play()
  }
}

defineExpose({
  jumpToTurn,
  startAnnotationLoop,
  stopAnnotationLoop,
})

onMounted(() => {
  if (!waveformRef.value) return

  regions = RegionsPlugin.create()

  wavesurfer = WaveSurfer.create({
    container: waveformRef.value,
    waveColor: '#cdc3b5',
    progressColor: '#2f7fd3',
    cursorColor: 'transparent',
    height: 62,
    barGap: 1,
    barWidth: 2,
    barRadius: 2,
    normalize: true,
    plugins: [regions],
  })

  wavesurfer.on('ready', () => {
    audioReady.value = true
    audioError.value = null
    duration.value = wavesurfer?.getDuration() ?? 0
    createRegions()
  })

  wavesurfer.on('error', () => {
    audioReady.value = false
    audioError.value = props.audioName ? `音频加载失败：${props.audioName}` : '音频加载失败，请重新上传'
  })

  wavesurfer.on('timeupdate', time => {
    audioReady.value = true
    audioError.value = null
    updatePlaybackTime(time)
  })

  wavesurfer.on('audioprocess', time => {
    updatePlaybackTime(time)
  })

  wavesurfer.on('seeking', time => {
    updatePlaybackTime(time)
  })

  wavesurfer.on('play', () => {
    isPlaying.value = true
  })

  wavesurfer.on('pause', () => {
    isPlaying.value = false
  })

  wavesurfer.on('finish', () => {
    isPlaying.value = false
  })

  regions.on('region-clicked', region => {
    corpusStore.activeTurnId = region.id
  })

  loadAudioSource(props.audioUrl)
  createRegions()
  document.addEventListener('keydown', handleKeyboard)
})

watch(
  () => props.audioUrl,
  audioUrl => {
    loadAudioSource(audioUrl)
  },
)

watch(
  () => corpusStore.turns,
  () => {
    createRegions()
  },
  { deep: true },
)

onBeforeUnmount(() => {
  document.removeEventListener('keydown', handleKeyboard)
  stopSkipRepeat()
  wavesurfer?.destroy()
})
</script>

<template>
  <section class="audio-waveform">
    <div class="waveform-card">
      <div class="waveform-header">
        <div class="header-left">
          <div class="deck-label">音频面板</div>
          <span class="audio-status" :class="{ error: audioError }">{{ statusText }}</span>
        </div>
        <div class="header-right">
          <span class="time-display">
            <span class="time-current">{{ formatTime(currentTime) }}</span>
            <span class="time-sep">/</span>
            <span class="time-total">{{ formatTime(duration) }}</span>
          </span>
          <div class="rate-selector">
            <select
              class="rate-select"
              :value="playbackRate"
              :disabled="!audioReady"
              @change="setPlaybackRate(Number(($event.target as HTMLSelectElement).value))"
            >
              <option v-for="rate in availableRates" :key="rate" :value="rate">
                {{ rate }}x
              </option>
            </select>
          </div>
        </div>
      </div>

      <div
        v-if="currentTurn"
        class="current-turn-bar"
        :class="{ muted: !audioReady }"
      >
        <span class="turn-badge">{{ currentTurn.resolvedSpeaker || '未标注' }}</span>
        <span class="turn-text">{{ currentTurnPreview }}</span>
      </div>

      <div class="waveform-body">
        <div class="waveform-stage">
          <div class="waveform-bg-lines" aria-hidden="true">
            <span v-for="i in 9" :key="i" class="bg-line" :style="{ left: (i * 10) + '%' }"></span>
          </div>
          <div ref="waveformRef" class="waveform"></div>
        </div>
      </div>

      <div class="waveform-footer">
        <button
          class="transport-btn skip-back"
          type="button"
          :disabled="!canSkipBackward"
          :aria-label="`后退 ${skipStep} 秒`"
          :title="`后退 ${skipStep} 秒`"
          @mousedown="startSkipRepeat(-1)"
          @mouseup="stopSkipRepeat"
          @mouseleave="stopSkipRepeat"
          @touchstart.prevent="startSkipRepeat(-1)"
          @touchend="stopSkipRepeat"
          @touchcancel="stopSkipRepeat"
        >
          <svg viewBox="0 0 16 16" width="14" height="14" fill="none">
            <path d="M2 4v8M5 4l7-3v14L5 4z" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
          <span class="skip-label">{{ skipStep }}s</span>
        </button>
        <button
          class="transport-btn play-btn"
          type="button"
          :disabled="!audioReady"
          :title="isPlaying ? '暂停' : '播放'"
          @click="togglePlayback"
        >
          <svg v-if="isPlaying" viewBox="0 0 16 16" width="18" height="18" fill="currentColor">
            <rect x="3" y="2" width="3" height="12" rx="1"/>
            <rect x="10" y="2" width="3" height="12" rx="1"/>
          </svg>
          <svg v-else viewBox="0 0 16 16" width="18" height="18" fill="currentColor">
            <path d="M4 2.5v11l9-5.5z"/>
          </svg>
        </button>
        <button
          class="transport-btn skip-forward"
          type="button"
          :disabled="!canSkipForward"
          :aria-label="`快进 ${skipStep} 秒`"
          :title="`快进 ${skipStep} 秒`"
          @mousedown="startSkipRepeat(1)"
          @mouseup="stopSkipRepeat"
          @mouseleave="stopSkipRepeat"
          @touchstart.prevent="startSkipRepeat(1)"
          @touchend="stopSkipRepeat"
          @touchcancel="stopSkipRepeat"
        >
          <svg viewBox="0 0 16 16" width="14" height="14" fill="none">
            <path d="M14 4v8M11 4l-7-3v14l7-3z" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
          <span class="skip-label">{{ skipStep }}s</span>
        </button>

        <div class="skip-step-selector" title="快退/快进步长">
          <button
            v-for="step in skipOptions"
            :key="step"
            class="skip-step-btn"
            :class="{ active: skipStep === step }"
            :disabled="!audioReady"
            type="button"
            @click="setSkipStep(step)"
          >
            {{ step }}s
          </button>
        </div>

        <div
          class="progress-track"
          @click="seekByClick"
          @mousemove="updateHoverTime"
          @mouseleave="hideHoverTime"
        >
          <div class="progress-rail">
            <div class="progress-fill" :style="{ width: progressPercent + '%' }"></div>
            <div class="progress-regions" aria-hidden="true">
              <span
                v-for="region in progressRegions"
                :key="region.id"
                class="progress-region"
                :style="{ left: region.left, width: region.width }"
                :title="region.label"
              ></span>
            </div>
            <div class="progress-thumb" :style="{ left: progressPercent + '%' }"></div>
            <div
              v-if="showHoverTime"
              class="progress-tooltip"
              :style="{ left: hoverPercent + '%' }"
            >
              {{ formatTime(hoverTime) }}
            </div>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.audio-waveform {
  width: 100%;
  padding: 8px 8px 0;
  background: transparent;
}

.waveform-card {
  background: #fff;
  border: 1px solid rgb(36 42 54 / 10%);
  border-radius: 12px;
  overflow: hidden;
  box-shadow: 0 1px 4px rgb(36 42 54 / 4%);
}

.waveform-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 16px 8px;
  border-bottom: 1px solid rgb(36 42 54 / 5%);
}

.header-left {
  display: flex;
  align-items: center;
  gap: 8px;
}

.deck-label {
  font-size: 12px;
  font-weight: 700;
  color: #1d2430;
  letter-spacing: 0.3px;
}

.audio-status {
  border-radius: 999px;
  padding: 2px 8px;
  background: #eaf4ed;
  color: #4a7c59;
  font-size: 10px;
  font-weight: 650;
  white-space: nowrap;
}

.audio-status.error {
  background: #fff1f0;
  color: #c92a2a;
}

.header-right {
  display: flex;
  align-items: center;
  gap: 10px;
}

.time-display {
  display: flex;
  align-items: baseline;
  gap: 2px;
  font-variant-numeric: tabular-nums;
}

.time-current {
  font-size: 14px;
  font-weight: 700;
  color: #1d2430;
}

.time-sep {
  font-size: 12px;
  color: #bcc3ce;
  margin: 0 3px;
}

.time-total {
  font-size: 12px;
  font-weight: 500;
  color: #8b95a5;
}

.rate-selector {
  display: flex;
  align-items: center;
}

.rate-select {
  border: 1px solid #e8ddcd;
  border-radius: 6px;
  background: #faf5ec;
  color: #4f5b6b;
  padding: 3px 6px;
  font-size: 11px;
  font-weight: 650;
  cursor: pointer;
  outline: none;
  appearance: auto;
}

.rate-select:focus {
  border-color: #a3c4f0;
  box-shadow: 0 0 0 2px rgb(47 127 211 / 12%);
}

.rate-select:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.current-turn-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 8px 16px;
  padding: 5px 10px;
  border-radius: 10px;
  background: linear-gradient(135deg, rgb(47 127 211 / 8%), rgb(47 127 211 / 4%));
  border: 1px solid rgb(47 127 211 / 14%);
  overflow: hidden;
  transition: opacity 0.2s ease;
}

.current-turn-bar.muted {
  opacity: 0.3;
}

.turn-badge {
  flex-shrink: 0;
  border-radius: 999px;
  background: #2f7fd3;
  color: #fff;
  padding: 2px 8px;
  font-size: 10px;
  font-weight: 760;
  white-space: nowrap;
}

.turn-text {
  min-width: 0;
  overflow: hidden;
  color: #1d2430;
  font-size: 12px;
  font-weight: 500;
  text-overflow: ellipsis;
  white-space: nowrap;
  line-height: 1.4;
}

.waveform-body {
  position: relative;
  padding: 0 16px;
}

.waveform-stage {
  position: relative;
  min-height: 72px;
  overflow: visible;
  padding: 6px 0 4px;
}

.waveform-bg-lines {
  position: absolute;
  inset: 10px 0 4px;
  z-index: 0;
  pointer-events: none;
}

.bg-line {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 1px;
  background: rgb(36 42 54 / 5%);
}

.waveform {
  position: relative;
  z-index: 1;
  width: 100%;
  min-height: 62px;
  padding: 0;
}

.waveform-footer {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 5px 16px 12px;
  flex-wrap: wrap;
}

.transport-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  border: none;
  border-radius: 999px;
  background: #f4ede1;
  color: #4f5b6b;
  cursor: pointer;
  transition: background 0.15s ease, color 0.15s ease, transform 0.12s ease;
  padding: 0;
  user-select: none;
  -webkit-tap-highlight-color: transparent;
}

.transport-btn:hover:not(:disabled) {
  background: #eae0d0;
  color: #1d2430;
}

.transport-btn:active:not(:disabled) {
  transform: scale(0.94);
}

.transport-btn:disabled {
  opacity: 0.3;
  cursor: not-allowed;
}

.skip-back,
.skip-forward {
  width: 42px;
  height: 42px;
  flex-direction: column;
  gap: 1px;
}

.skip-label {
  font-size: 9px;
  font-weight: 760;
  line-height: 1;
  font-variant-numeric: tabular-nums;
}

.play-btn {
  width: 52px;
  height: 52px;
  background: #1d2430;
  color: #fff;
  padding-left: 2px;
}

.play-btn:hover:not(:disabled) {
  background: #2f7fd3;
  color: #fff;
}

.skip-step-selector {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  height: 30px;
  padding: 2px;
  border-radius: 999px;
  background: #f7f1e8;
  border: 1px solid #eadfce;
}

.skip-step-btn {
  border: none;
  border-radius: 999px;
  background: transparent;
  color: #6d7684;
  min-width: 30px;
  height: 24px;
  padding: 0 7px;
  font-size: 10px;
  font-weight: 760;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
  transition: background 0.15s ease, color 0.15s ease, box-shadow 0.15s ease;
}

.skip-step-btn:hover:not(:disabled) {
  color: #1d2430;
}

.skip-step-btn.active {
  background: #fff;
  color: #1d2430;
  box-shadow: 0 1px 4px rgb(36 42 54 / 10%);
}

.skip-step-btn:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}

.progress-track {
  flex: 1;
  min-width: 220px;
  height: 28px;
  display: flex;
  align-items: center;
  cursor: pointer;
  position: relative;
}

.progress-rail {
  width: 100%;
  height: 5px;
  border-radius: 3px;
  background: #ece2d2;
  position: relative;
  overflow: visible;
  transition: height 0.12s ease;
}

.progress-track:hover .progress-rail {
  height: 7px;
}

.progress-fill {
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  border-radius: 3px;
  background: #2f7fd3;
  transition: width 0.1s linear;
  pointer-events: none;
}

.progress-regions {
  position: absolute;
  inset: 0;
  pointer-events: none;
}

.progress-region {
  position: absolute;
  top: 0;
  bottom: 0;
  border-radius: 3px;
  background: rgb(47 127 211 / 18%);
  border-left: 1px solid rgb(47 127 211 / 30%);
  border-right: 1px solid rgb(47 127 211 / 30%);
}

.progress-thumb {
  position: absolute;
  top: 50%;
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: #2f7fd3;
  border: 2px solid #fff;
  transform: translate(-50%, -50%);
  box-shadow: 0 1px 4px rgb(0 0 0 / 18%);
  pointer-events: none;
  transition: left 0.1s linear;
  opacity: 0;
}

.progress-track:hover .progress-thumb {
  opacity: 1;
}

.progress-tooltip {
  position: absolute;
  bottom: 14px;
  z-index: 3;
  border-radius: 6px;
  background: #1d2430;
  color: #fff;
  padding: 3px 6px;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  font-weight: 700;
  line-height: 1.2;
  pointer-events: none;
  transform: translateX(-50%);
  white-space: nowrap;
  box-shadow: 0 4px 10px rgb(36 42 54 / 18%);
}
</style>
