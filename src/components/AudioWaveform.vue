<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import WaveSurfer from 'wavesurfer.js'
import RegionsPlugin from 'wavesurfer.js/dist/plugins/regions.esm.js'
import { useCorpusStore } from '@/stores/corpusStore'
import { formatTimepointCode } from '@/parsers/timeParser'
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

const audioUrl = '/audio/mock.WAV'
const statusText = computed(() => {
  if (audioError.value) return audioError.value
  if (audioReady.value) return '音频已就绪'
  return '等待音频'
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
      content: turn.rawTime ?? formatTimepointCode(turn.line),
      drag: false,
      resize: false,
    })
  }
}

function jumpToTurn(turn: ParsedCorpusTurn) {
  if (!wavesurfer || turn.startTime === null) return

  wavesurfer.setTime(turn.startTime)
  void wavesurfer.play()
}

function togglePlayback() {
  if (!wavesurfer || !audioReady.value) return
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
}

defineExpose({
  jumpToTurn,
})

onMounted(() => {
  if (!waveformRef.value) return

  regions = RegionsPlugin.create()

  wavesurfer = WaveSurfer.create({
    container: waveformRef.value,
    waveColor: '#080808',
    progressColor: '#2f7fd3',
    cursorColor: 'transparent',
    height: 58,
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
    <div class="media-preview" aria-label="媒体预览">
      <div class="media-room">
        <div class="frame frame-left"></div>
        <div class="frame frame-right"></div>
        <div class="table-line"></div>
        <div class="speaker speaker-left">
          <span></span>
        </div>
        <div class="speaker speaker-right">
          <span></span>
        </div>
      </div>
    </div>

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
      <div ref="waveformRef" class="waveform"></div>
    </div>
  </section>
</template>

<style scoped>
.audio-waveform {
  width: 100%;
  overflow: hidden;
  border-bottom: 1px solid rgb(36 42 54 / 12%);
  background: #fff;
  padding: 0;
  box-shadow: 0 8px 20px rgb(36 42 54 / 7%);
}

.media-preview {
  display: flex;
  height: clamp(190px, 27vh, 310px);
  align-items: stretch;
  justify-content: center;
  overflow: hidden;
  border-bottom: 1px solid rgb(36 42 54 / 16%);
  background:
    linear-gradient(90deg, rgb(0 0 0 / 8%), transparent 14%, transparent 86%, rgb(0 0 0 / 8%)),
    #eef0ec;
}

.media-room {
  position: relative;
  width: min(840px, 100%);
  height: 100%;
  overflow: hidden;
  background:
    linear-gradient(180deg, rgb(255 255 255 / 48%), transparent 55%),
    linear-gradient(90deg, #e9ece6, #f6f5ef 47%, #e3e8e0);
}

.frame {
  position: absolute;
  top: 18px;
  width: 94px;
  height: 84px;
  border: 8px solid #6c5a3d;
  background:
    linear-gradient(135deg, rgb(58 86 63 / 28%), transparent 42%),
    #d7d3bd;
  box-shadow: inset 0 0 0 2px rgb(255 255 255 / 34%), 0 5px 14px rgb(42 36 24 / 20%);
}

.frame-left {
  left: 20%;
}

.frame-right {
  right: 23%;
}

.table-line {
  position: absolute;
  right: -4%;
  bottom: 5%;
  left: -4%;
  height: 24%;
  border-top: 3px solid #d5d4cc;
  background: linear-gradient(180deg, #faf9f2, #efeee5);
}

.speaker {
  position: absolute;
  bottom: 12%;
  width: 148px;
  height: 166px;
  border-radius: 70px 70px 18px 18px;
  background:
    radial-gradient(circle at 50% 28%, #242832 0 26px, transparent 27px),
    linear-gradient(180deg, #d9ded6 0 46%, #c7cec5 47% 100%);
  filter: contrast(92%) saturate(86%);
}

.speaker span {
  position: absolute;
  top: 64px;
  left: 28px;
  width: 92px;
  height: 96px;
  border-radius: 24px 24px 14px 14px;
  background: #d7dcd3;
}

.speaker-left {
  left: 26%;
  transform: translateX(-50%);
}

.speaker-right {
  right: 26%;
  transform: translateX(50%) scaleX(-1);
  background:
    radial-gradient(circle at 50% 28%, #20242b 0 25px, transparent 26px),
    linear-gradient(180deg, #bec7d5 0 46%, #aeb9ca 47% 100%);
}

.waveform-shell {
  position: relative;
  width: 100%;
  overflow: hidden;
  border-top: 1px solid #eef0f3;
  background: #fff;
}

.transport-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 9px 14px 0;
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
  width: calc(100% - 28px);
  height: 6px;
  margin: 8px 14px 3px;
  accent-color: #2f7fd3;
  cursor: pointer;
}

.progress-slider:disabled {
  cursor: not-allowed;
  opacity: 0.45;
}

.waveform {
  width: 100%;
  min-height: 58px;
  padding: 2px 0 0;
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

@media (max-width: 700px) {
  .media-preview {
    height: 220px;
  }

  .frame-left {
    left: 18%;
  }

  .frame-right {
    right: 18%;
  }

  .speaker-left {
    left: 30%;
  }

  .speaker-right {
    right: 24%;
  }
}
</style>
