<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import WaveSurfer from 'wavesurfer.js'
import RegionsPlugin from 'wavesurfer.js/dist/plugins/regions.esm.js'
import { useCorpusStore } from '@/stores/corpusStore'
import type { ParsedCorpusTurn } from '@/types/corpus'

const waveformRef = ref<HTMLDivElement | null>(null)
const audioReady = ref(false)
const audioError = ref<string | null>(null)
const isPlaying = ref(false)
const currentTime = ref(0)
const duration = ref(0)
const corpusStore = useCorpusStore()

let wavesurfer: WaveSurfer | null = null
let regions: ReturnType<typeof RegionsPlugin.create> | null = null
let annotationLoop:
  | {
      turnId: string
      start: number
      end: number
      resumeOnStop: boolean
    }
  | null = null

const audioUrl = '/audio/mock.WAV'
const statusText = computed(() => {
  if (audioError.value) return audioError.value
  if (audioReady.value) return '音频已就绪'
  return '等待音频'
})
const waveformMarkers = computed(() => {
  if (duration.value <= 0) return []

  const seen = new Set<string>()

  return corpusStore.turns.flatMap(turn => {
    if (turn.startTime === null) return []

    const label = turn.rawTime ?? formatTime(turn.startTime)
    if (seen.has(label)) return []
    seen.add(label)

    const ratio = Math.min(Math.max(turn.startTime / duration.value, 0), 1)

    return {
      id: `${label}-${turn.line}`,
      label,
      left: `${ratio * 100}%`,
      edge: ratio < 0.04 ? 'start' : ratio > 0.96 ? 'end' : 'middle',
      lane: seen.size % 2 === 0 ? 'bottom' : 'top',
    }
  })
})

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

    regions.addRegion({
      id: turn.id,
      start: turn.startTime,
      end: turn.endTime,
      drag: false,
      resize: false,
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

function seekToProgress(event: Event) {
  if (!wavesurfer || !audioReady.value) return

  const input = event.target as HTMLInputElement
  const nextTime = Number(input.value)
  if (!Number.isFinite(nextTime)) return

  wavesurfer.setTime(nextTime)
  updatePlaybackTime(nextTime)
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
    waveColor: '#080808',
    progressColor: '#2f7fd3',
    cursorColor: 'transparent',
    height: 72,
    barGap: 0,
    barWidth: 1,
    barRadius: 0,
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
    audioError.value = '未找到 public/audio/mock.WAV'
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

  void wavesurfer.load(audioUrl)
  createRegions()
})

watch(
  () => corpusStore.turns,
  () => {
    createRegions()
  },
  { deep: true },
)

onBeforeUnmount(() => {
  wavesurfer?.destroy()
})
</script>

<template>
  <section class="audio-waveform">
    <div class="waveform-shell">
      <div class="transport-row">
        <div class="transport-main">
          <button
            class="play-button"
            type="button"
            :disabled="!audioReady"
            @click="togglePlayback"
          >
            {{ isPlaying ? '暂停' : '播放' }}
          </button>
          <span class="time-readout">
            {{ formatTime(currentTime) }} / {{ formatTime(duration) }}
          </span>
        </div>
        <span class="audio-status" :class="{ error: audioError }">{{ statusText }}</span>
      </div>

      <input
        class="progress-slider"
        type="range"
        min="0"
        :max="duration || 0"
        step="0.01"
        :value="currentTime"
        :disabled="!audioReady"
        aria-label="音频时间进度"
        @input="seekToProgress"
      />

      <div class="waveform-stage">
        <div ref="waveformRef" class="waveform"></div>
        <div v-if="waveformMarkers.length" class="waveform-markers" aria-hidden="true">
          <span
            v-for="marker in waveformMarkers"
            :key="marker.id"
            class="waveform-marker"
            :class="[marker.edge, marker.lane]"
            :style="{ left: marker.left }"
          >
            {{ marker.label }}
          </span>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.audio-waveform {
  width: 100%;
  border-bottom: 1px solid rgb(36 42 54 / 12%);
  background: #fff;
  box-shadow: 0 8px 20px rgb(36 42 54 / 7%);
}

.waveform-shell {
  position: relative;
  width: 100%;
  background: #fff;
}

.transport-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 16px 0;
}

.transport-main {
  display: flex;
  align-items: center;
  gap: 10px;
}

.play-button {
  border-radius: 999px;
  padding: 6px 14px;
  background: #1d2430;
  color: #fff;
  cursor: pointer;
  font-size: 13px;
  font-weight: 720;
  line-height: 1.4;
}

.play-button:disabled {
  background: #c8d0dc;
  cursor: not-allowed;
}

.time-readout {
  color: #596273;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.progress-slider {
  display: block;
  width: calc(100% - 32px);
  height: 5px;
  margin: 8px 16px 2px;
  accent-color: #2f7fd3;
  cursor: pointer;
}

.progress-slider:disabled {
  cursor: not-allowed;
  opacity: 0.45;
}

.waveform-stage {
  position: relative;
  min-height: 112px;
  overflow: visible;
  padding: 20px 0;
}

.waveform {
  position: relative;
  z-index: 1;
  width: 100%;
  min-height: 72px;
  padding: 0;
}

.waveform-markers {
  position: absolute;
  inset: 0;
  z-index: 2;
  pointer-events: none;
}

.waveform-marker {
  position: absolute;
  max-width: 52px;
  overflow: hidden;
  border-radius: 6px;
  padding: 1px 4px;
  background: rgb(255 255 255 / 88%);
  color: #2f3541;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  line-height: 1.2;
  text-overflow: ellipsis;
  white-space: nowrap;
  transform: translateX(-50%);
}

.waveform-marker.top {
  top: 2px;
}

.waveform-marker.bottom {
  bottom: 2px;
}

.waveform-marker.start {
  transform: translateX(0);
}

.waveform-marker.end {
  transform: translateX(-100%);
}

.audio-status {
  border-radius: 999px;
  padding: 2px 8px;
  background: #edf7f0;
  color: #5c6570;
  font-size: 11px;
  line-height: 1.5;
  white-space: nowrap;
}

.audio-status.error {
  background: #fff1f0;
  color: #c92a2a;
}
</style>
