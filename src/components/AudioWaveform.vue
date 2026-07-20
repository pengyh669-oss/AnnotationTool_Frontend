<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import WaveSurfer from 'wavesurfer.js'
import RegionsPlugin from 'wavesurfer.js/dist/plugins/regions.esm.js'
import { useCorpusStore } from '@/stores/corpusStore'
import { fetchAudioPeaks } from '@/services/corpusApi'
import type { ParsedCorpusTurn } from '@/types/corpus'

const waveformRef = ref<HTMLDivElement | null>(null)
const props = withDefaults(defineProps<{
  audioUrl?: string
  audioName?: string
}>(), {
  audioUrl: '',
  audioName: '',
})
const emit = defineEmits<{
  'playback-change': [playing: boolean]
}>()
const audioReady = ref(false)
const audioError = ref<string | null>(null)
const waveformState = ref<'processing' | 'ready' | 'failed'>('processing')
const waveformQuality = ref<'none' | 'coarse' | 'final'>('none')
const waveformError = ref<string | null>(null)
const isPlaying = ref(false)
const currentTime = ref(0)
const duration = ref(0)
const playbackRate = ref(1)
const skipStep = ref(2)
const hoverTime = ref(0)
const hoverPercent = ref(0)
const showHoverTime = ref(false)
const loopSelectionMode = ref(false)
const loopSelectionStart = ref<number | null>(null)
const loopSelectionEnd = ref<number | null>(null)
const loopSelectionAnchor = ref<number | null>(null)
const zoomSelectionMode = ref(false)
const isZoomed = ref(false)
const selectionStart = ref<number | null>(null)
const selectionEnd = ref<number | null>(null)
const selectionAnchor = ref<number | null>(null)
const corpusStore = useCorpusStore()

const ZOOM_WINDOW_SECONDS = 60

let wavesurfer: WaveSurfer | null = null
let mediaElement: HTMLAudioElement | null = null
let regions: ReturnType<typeof RegionsPlugin.create> | null = null
let unsubscribePeaksUpdated: (() => void) | null = null
let skipRepeatTimer: ReturnType<typeof window.setInterval> | null = null
let audioLoadToken = 0
let annotationLoop:
  | {
      turnId: string
      start: number
      end: number
      resumeOnStop: boolean
    }
  | null = null
const manualLoop = ref<{
  start: number
  end: number
} | null>(null)
let suppressNextSeekClick = false
let currentPeaksAudioId = ''

function setPlaying(playing: boolean) {
  isPlaying.value = playing
  emit('playback-change', playing)
}

const statusText = computed(() => {
  if (audioError.value) return audioError.value
  if (!props.audioUrl) return '请上传音频'
  if (!audioReady.value) return '正在加载音频'
  if (waveformState.value === 'failed') return '音频可播放，波形生成失败'
  if (waveformQuality.value === 'final') return '音频与波形已就绪'
  if (waveformQuality.value === 'coarse') return '粗波形已显示，正在优化'
  return '音频可播放，正在生成波形'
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

const canSkipBackward = computed(() => audioReady.value && currentTime.value > 0)
const canSkipForward = computed(() => audioReady.value && duration.value > 0 && currentTime.value < duration.value)
const canZoom = computed(() => audioReady.value && duration.value >= ZOOM_WINDOW_SECONDS)
const visibleRange = computed(() => {
  if (isZoomed.value && selectionStart.value !== null && selectionEnd.value !== null) {
    return { start: selectionStart.value, end: selectionEnd.value }
  }
  return { start: 0, end: duration.value }
})
const timeRulerTicks = computed(() => {
  const range = visibleRange.value
  const rangeDuration = range.end - range.start
  if (rangeDuration <= 0) return []

  const tickCount = isZoomed.value ? 6 : 5
  return Array.from({ length: tickCount }, (_, index) => {
    const ratio = index / (tickCount - 1)
    return { left: `${ratio * 100}%`, time: range.start + rangeDuration * ratio }
  })
})
const selectionStyle = computed(() => {
  if (selectionStart.value === null || selectionEnd.value === null || duration.value <= 0) return null
  const start = (selectionStart.value / duration.value) * 100
  const end = (selectionEnd.value / duration.value) * 100
  return { left: `${start}%`, width: `${end - start}%` }
})
const selectionDuration = computed(() => {
  if (selectionStart.value === null || selectionEnd.value === null) return 0
  return Math.max(0, selectionEnd.value - selectionStart.value)
})
const selectionEndLabel = computed(() => {
  if (selectionEnd.value === null) return ''
  return formatTime(selectionEnd.value)
})
const selectionMeetsMinimum = computed(() => selectionDuration.value >= ZOOM_WINDOW_SECONDS)
const zoomSelectionMeta = computed(() => {
  if (selectionStart.value === null || selectionEnd.value === null) return ''
  const status = selectionMeetsMinimum.value ? '已达到 1 分钟' : '不足 1 分钟'
  return `终点 ${selectionEndLabel.value} · 时长 ${formatTime(selectionDuration.value)} · ${status}`
})
const loopSelectionStyle = computed(() => {
  if (loopSelectionStart.value === null || loopSelectionEnd.value === null) return null
  const range = visibleRange.value
  const rangeDuration = range.end - range.start
  if (rangeDuration <= 0) return null

  const start = Math.max(loopSelectionStart.value, range.start)
  const end = Math.min(loopSelectionEnd.value, range.end)
  if (end <= start) return null

  return {
    left: `${((start - range.start) / rangeDuration) * 100}%`,
    width: `${((end - start) / rangeDuration) * 100}%`,
  }
})
const loopRangeLabel = computed(() => {
  if (loopSelectionStart.value === null || loopSelectionEnd.value === null) return ''
  return `${formatTime(loopSelectionStart.value)} - ${formatTime(loopSelectionEnd.value)}`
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

function getTimelineTime(event: MouseEvent) {
  const track = event.currentTarget as HTMLElement
  const rect = track.getBoundingClientRect()
  const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width))
  const range = visibleRange.value
  return range.start + ratio * (range.end - range.start)
}

function seekByClick(event: MouseEvent) {
  if (!wavesurfer || !audioReady.value) return
  if (loopSelectionMode.value || suppressNextSeekClick) {
    suppressNextSeekClick = false
    return
  }
  wavesurfer.setTime(getTimelineTime(event))
}

function updateHoverTime(event: MouseEvent) {
  if (!audioReady.value || duration.value <= 0) return

  const track = event.currentTarget as HTMLElement
  const rect = track.getBoundingClientRect()
  const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width))
  hoverPercent.value = ratio * 100
  hoverTime.value = getTimelineTime(event)
  showHoverTime.value = true
}

function hideHoverTime() {
  showHoverTime.value = false
}

function resetWaveformZoom() {
  if (wavesurfer?.getDecodedData()) {
    wavesurfer.zoom(0)
    wavesurfer.setScroll(0)
  }
  isZoomed.value = false
  selectionStart.value = null
  selectionEnd.value = null
}

function startZoomSelection() {
  if (!canZoom.value || !wavesurfer) return

  stopManualLoop(false)
  resetWaveformZoom()
  zoomSelectionMode.value = true
  wavesurfer.toggleInteraction(false)
}

function cancelZoomSelection() {
  zoomSelectionMode.value = false
  selectionAnchor.value = null
  selectionStart.value = null
  selectionEnd.value = null
  wavesurfer?.toggleInteraction(true)
}

function getSelectionTime(event: PointerEvent) {
  const track = event.currentTarget as HTMLElement
  const rect = track.getBoundingClientRect()
  const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width))
  return ratio * duration.value
}

function getLoopSelectionTime(event: PointerEvent) {
  const track = event.currentTarget as HTMLElement
  const rect = track.getBoundingClientRect()
  const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width))
  const range = visibleRange.value
  return range.start + ratio * (range.end - range.start)
}

function stopManualLoop(restartFromBeginning = false) {
  manualLoop.value = null
  loopSelectionMode.value = false
  loopSelectionAnchor.value = null
  loopSelectionStart.value = null
  loopSelectionEnd.value = null
  wavesurfer?.toggleInteraction(true)

  if (restartFromBeginning && wavesurfer && audioReady.value) {
    wavesurfer.setTime(0)
    void wavesurfer.play()
  }
}

function startManualLoopSelection() {
  if (!wavesurfer || !audioReady.value || duration.value <= 0) return

  annotationLoop = null
  if (zoomSelectionMode.value) {
    cancelZoomSelection()
  }
  manualLoop.value = null
  loopSelectionStart.value = null
  loopSelectionEnd.value = null
  loopSelectionAnchor.value = null
  loopSelectionMode.value = true
  wavesurfer.toggleInteraction(false)
}

function toggleManualLoopMode() {
  if (loopSelectionMode.value || manualLoop.value) {
    stopManualLoop(true)
    return
  }
  startManualLoopSelection()
}

function updateManualLoopSelection(event: PointerEvent) {
  if (!loopSelectionMode.value || loopSelectionAnchor.value === null) return

  const hoveredTime = getLoopSelectionTime(event)
  loopSelectionStart.value = Math.min(loopSelectionAnchor.value, hoveredTime)
  loopSelectionEnd.value = Math.max(loopSelectionAnchor.value, hoveredTime)
}

function beginManualLoopSelection(event: PointerEvent) {
  if (!loopSelectionMode.value || !audioReady.value) return

  event.preventDefault()
  suppressNextSeekClick = true
  const target = event.currentTarget as HTMLElement
  target.setPointerCapture(event.pointerId)
  const time = getLoopSelectionTime(event)
  loopSelectionAnchor.value = time
  loopSelectionStart.value = time
  loopSelectionEnd.value = time
}

function finishManualLoopSelection(event: PointerEvent) {
  if (!loopSelectionMode.value || loopSelectionAnchor.value === null || !wavesurfer) return
  updateManualLoopSelection(event)

  const rawStart = Math.min(loopSelectionAnchor.value, getLoopSelectionTime(event))
  const rawEnd = Math.max(loopSelectionAnchor.value, getLoopSelectionTime(event))
  loopSelectionAnchor.value = null

  if (rawEnd - rawStart < 0.1) return

  manualLoop.value = {
    start: rawStart,
    end: rawEnd,
  }
  loopSelectionStart.value = rawStart
  loopSelectionEnd.value = rawEnd
  wavesurfer.setTime(rawStart)
  void wavesurfer.play()
}

function updateZoomSelection(event: PointerEvent) {
  if (selectionAnchor.value === null) return

  const hoveredTime = getSelectionTime(event)
  selectionStart.value = Math.min(selectionAnchor.value, hoveredTime)
  selectionEnd.value = Math.max(selectionAnchor.value, hoveredTime)
}

function beginZoomSelection(event: PointerEvent) {
  if (!zoomSelectionMode.value || !canZoom.value) return
  event.preventDefault()
  const target = event.currentTarget as HTMLElement
  target.setPointerCapture(event.pointerId)
  const time = getSelectionTime(event)
  selectionAnchor.value = time
  selectionStart.value = time
  selectionEnd.value = time
}

function finishZoomSelection(event: PointerEvent) {
  if (!zoomSelectionMode.value || selectionAnchor.value === null || !wavesurfer) return
  updateZoomSelection(event)

  const start = Math.max(0, Math.min(selectionAnchor.value, getSelectionTime(event)))
  const end = Math.min(duration.value, Math.max(selectionAnchor.value, getSelectionTime(event)))
  const selectedDuration = end - start

  selectionStart.value = start
  selectionEnd.value = end
  selectionAnchor.value = null

  if (selectedDuration < ZOOM_WINDOW_SECONDS) {
    return
  }

  zoomSelectionMode.value = false
  isZoomed.value = true
  wavesurfer.toggleInteraction(true)
  wavesurfer.zoom(Math.max(1, wavesurfer.getWidth() / selectedDuration))
  window.requestAnimationFrame(() => wavesurfer?.setScrollTime(start))
}

function resetAudioState() {
  annotationLoop = null
  stopManualLoop(false)
  stopSkipRepeat()
  zoomSelectionMode.value = false
  selectionAnchor.value = null
  resetWaveformZoom()
  audioReady.value = false
  audioError.value = null
  waveformState.value = 'processing'
  waveformQuality.value = 'none'
  waveformError.value = null
  setPlaying(false)
  currentTime.value = 0
  duration.value = 0
}

function applyPeakSnapshot(
  snapshot: Awaited<ReturnType<Window['annotationDesktop']['getProjectAudioPeaks']>>,
  loadToken: number,
) {
  if (loadToken !== audioLoadToken || !wavesurfer) return
  currentPeaksAudioId = snapshot.audioId || currentPeaksAudioId
  waveformState.value = snapshot.state
  waveformQuality.value = snapshot.quality
  waveformError.value = snapshot.error ?? null
  if (snapshot.duration && Number.isFinite(snapshot.duration)) duration.value = snapshot.duration
  if (snapshot.peaks?.length && snapshot.duration) {
    wavesurfer.setOptions({ peaks: snapshot.peaks, duration: snapshot.duration })
    createRegions()
  }
}

function handleMediaMetadata() {
  if (!mediaElement) return
  const mediaDuration = mediaElement.duration
  if (Number.isFinite(mediaDuration) && mediaDuration > 0) duration.value = mediaDuration
  createRegions()
}

function handleMediaCanPlay() {
  audioReady.value = true
  audioError.value = null
  handleMediaMetadata()
}

function handleMediaError() {
  audioReady.value = false
  audioError.value = props.audioName ? `音频加载失败：${props.audioName}` : '音频加载失败，请重新上传'
}

async function loadAudioSource(audioUrl: string) {
  if (!wavesurfer || !mediaElement) return

  const loadToken = audioLoadToken + 1
  audioLoadToken = loadToken
  resetAudioState()
  currentPeaksAudioId = ''

  mediaElement.pause()
  mediaElement.removeAttribute('src')
  mediaElement.load()
  wavesurfer.empty()

  if (!audioUrl) {
    regions?.clearRegions()
    return
  }

  mediaElement.src = audioUrl
  mediaElement.load()

  const isDesktopAudio = audioUrl.startsWith('annotation-audio://') && Boolean(window.annotationDesktop?.getProjectAudioPeaks)

  try {
    const peakResult = await fetchAudioPeaks(audioUrl)
    if (loadToken !== audioLoadToken || !wavesurfer) return
    if (isDesktopAudio) {
      applyPeakSnapshot(peakResult as Awaited<ReturnType<Window['annotationDesktop']['getProjectAudioPeaks']>>, loadToken)
      return
    }
    if (peakResult.peaks?.length && peakResult.duration) {
      waveformState.value = 'ready'
      waveformQuality.value = 'final'
      wavesurfer.setOptions({ peaks: peakResult.peaks, duration: peakResult.duration })
      return
    }
  } catch (error) {
    if (isDesktopAudio) {
      console.warn('[audio] 波形数据加载失败，音频播放不受影响：', error)
      waveformState.value = 'failed'
      waveformQuality.value = 'none'
      waveformError.value = error instanceof Error ? error.message : '波形生成失败'
      return
    }
    console.warn('[audio] 波形数据加载失败，保留非桌面模式原有加载路径：', error)
  }

  if (loadToken !== audioLoadToken || !wavesurfer) return

  void wavesurfer.load(audioUrl).catch((error) => {
    console.error('[audio] 音频加载失败：', error)
    if (loadToken !== audioLoadToken) return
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
  stopManualLoop(false)
  wavesurfer.setTime(turn.startTime)
  void wavesurfer.play()
}

function startAnnotationLoop(turn: ParsedCorpusTurn) {
  if (!wavesurfer || turn.startTime === null || turn.endTime === null) return
  if (turn.endTime <= turn.startTime) return

  stopManualLoop(false)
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
    return
  }

  if (
    wavesurfer &&
    manualLoop.value &&
    currentTime.value >= manualLoop.value.end
  ) {
    wavesurfer.setTime(manualLoop.value.start)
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

  mediaElement = document.createElement('audio')
  mediaElement.preload = 'metadata'
  mediaElement.addEventListener('loadedmetadata', handleMediaMetadata)
  mediaElement.addEventListener('canplay', handleMediaCanPlay)
  mediaElement.addEventListener('error', handleMediaError)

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
    media: mediaElement,
    plugins: [regions],
  })

  wavesurfer.on('ready', () => {
    if (mediaElement && mediaElement.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA) handleMediaCanPlay()
    createRegions()
  })

  wavesurfer.on('error', error => {
    console.error('[audio] WaveSurfer 错误：', error)
    audioReady.value = false
    audioError.value = props.audioName ? `音频加载失败：${props.audioName}` : '音频加载失败，请重新上传'
  })

  wavesurfer.on('timeupdate', time => {
    updatePlaybackTime(time)
  })

  wavesurfer.on('audioprocess', time => {
    updatePlaybackTime(time)
  })

  wavesurfer.on('seeking', time => {
    updatePlaybackTime(time)
  })

  wavesurfer.on('play', () => {
    setPlaying(true)
  })

  wavesurfer.on('pause', () => {
    setPlaying(false)
  })

  wavesurfer.on('finish', () => {
    setPlaying(false)
  })

  regions.on('region-clicked', region => {
    corpusStore.activeTurnId = region.id
  })

  unsubscribePeaksUpdated = window.annotationDesktop?.onProjectAudioPeaksUpdated?.(({ audioId, snapshot }) => {
    if (!currentPeaksAudioId || audioId !== currentPeaksAudioId) return
    applyPeakSnapshot(snapshot, audioLoadToken)
  }) ?? null

  loadAudioSource(props.audioUrl)
  createRegions()
  document.addEventListener('keydown', handleKeyboard)
})

const timelineProgressPercent = computed(() => {
  const range = visibleRange.value
  const rangeDuration = range.end - range.start
  if (rangeDuration <= 0) return 0
  return Math.min(100, Math.max(0, ((currentTime.value - range.start) / rangeDuration) * 100))
})

const visibleProgressRegions = computed(() => {
  const range = visibleRange.value
  const rangeDuration = range.end - range.start
  if (rangeDuration <= 0) return []

  return corpusStore.turns
    .filter(t => t.startTime !== null && t.endTime !== null)
    .map(t => ({
      ...t,
      start: Math.max(t.startTime!, range.start),
      end: Math.min(t.endTime!, range.end),
    }))
    .filter(t => t.end > t.start)
    .map(t => ({
      id: t.id,
      left: (((t.start - range.start) / rangeDuration) * 100).toFixed(2) + '%',
      width: (((t.end - t.start) / rangeDuration) * 100).toFixed(2) + '%',
      label: t.rawTime || '',
    }))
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
  setPlaying(false)
  document.removeEventListener('keydown', handleKeyboard)
  stopSkipRepeat()
  unsubscribePeaksUpdated?.()
  unsubscribePeaksUpdated = null
  if (mediaElement) {
    mediaElement.removeEventListener('loadedmetadata', handleMediaMetadata)
    mediaElement.removeEventListener('canplay', handleMediaCanPlay)
    mediaElement.removeEventListener('error', handleMediaError)
    mediaElement.pause()
    mediaElement.removeAttribute('src')
    mediaElement.load()
  }
  wavesurfer?.destroy()
  mediaElement = null
})
</script>

<template>
  <section class="audio-waveform">
    <div class="waveform-card">
      <div class="waveform-header">
        <div class="header-left">
          <div class="deck-label">音频面板</div>
          <span class="audio-status" :class="{ error: audioError || waveformState === 'failed' }" :title="waveformError || undefined">{{ statusText }}</span>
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
        <div
          class="waveform-stage"
          @mousemove="updateHoverTime"
          @mouseleave="hideHoverTime"
        >
          <div class="waveform-bg-lines" aria-hidden="true">
            <span v-for="i in 9" :key="i" class="bg-line" :style="{ left: (i * 10) + '%' }"></span>
          </div>
          <div ref="waveformRef" class="waveform"></div>
          <div
            v-if="zoomSelectionMode"
            class="zoom-selection-layer"
            @pointerdown="beginZoomSelection"
            @pointermove="updateZoomSelection"
            @pointerup="finishZoomSelection"
            @pointercancel="cancelZoomSelection"
          >
            <div
              v-if="selectionStyle"
              class="zoom-selection-preview"
              :class="{ invalid: !selectionMeetsMinimum }"
              :style="selectionStyle"
            >
              <span>{{ zoomSelectionMeta }}</span>
            </div>
            <span v-else class="zoom-selection-hint">在波形上拖动，截取 1 分钟</span>
          </div>
          <div
            v-if="showHoverTime"
            class="waveform-tooltip"
            :style="{ left: hoverPercent + '%' }"
          >
            {{ formatTime(hoverTime) }}
          </div>
          <div
            v-if="loopSelectionMode"
            class="loop-selection-layer"
            @pointerdown="beginManualLoopSelection"
            @pointermove="updateManualLoopSelection"
            @pointerup="finishManualLoopSelection"
            @pointercancel="loopSelectionAnchor = null"
          >
            <div v-if="loopSelectionStyle" class="loop-selection-preview" :style="loopSelectionStyle">
              <span>{{ loopRangeLabel || '循环播放' }}</span>
            </div>
            <span v-else class="loop-selection-hint">按住拖动选择循环片段</span>
          </div>
        </div>
        <div
          class="progress-track"
          @click="seekByClick"
          @mousemove="updateHoverTime"
          @mouseleave="hideHoverTime"
          @pointerdown="beginManualLoopSelection"
          @pointermove="updateManualLoopSelection"
          @pointerup="finishManualLoopSelection"
          @pointercancel="loopSelectionAnchor = null"
        >
          <div class="progress-rail">
            <div class="progress-fill" :style="{ width: timelineProgressPercent + '%' }"></div>
            <div v-if="loopSelectionStyle" class="progress-loop-range" :style="loopSelectionStyle"></div>
            <div class="progress-regions" aria-hidden="true">
              <span
                v-for="region in visibleProgressRegions"
                :key="region.id"
                class="progress-region"
                :style="{ left: region.left, width: region.width }"
                :title="region.label"
              ></span>
            </div>
            <div class="progress-thumb" :style="{ left: timelineProgressPercent + '%' }"></div>
          </div>
        </div>
        <div class="time-ruler" :class="{ zoomed: isZoomed }" aria-label="波形时间刻度">
          <span
            v-for="tick in timeRulerTicks"
            :key="tick.left"
            class="time-ruler-tick"
            :style="{ left: tick.left }"
          >{{ formatTime(tick.time) }}</span>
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

        <button
          class="loop-btn"
          :class="{ active: loopSelectionMode || manualLoop }"
          type="button"
          :disabled="!audioReady"
          :title="loopSelectionMode || manualLoop ? '退出循环模式并从头播放' : '开启循环模式，拖动波形或进度条选择片段'"
          @click="toggleManualLoopMode"
        >
          <svg viewBox="0 0 16 16" width="14" height="14" fill="none" aria-hidden="true">
            <path d="M4 5h7.5a2.5 2.5 0 0 1 0 5H10" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
            <path d="M6 3 4 5l2 2M12 13l2-2-2-2" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
            <path d="M12 11H4.5a2.5 2.5 0 0 1 0-5H6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
          循环播放
        </button>

        <button
          class="zoom-btn"
          :class="{ active: zoomSelectionMode }"
          type="button"
          :disabled="!canZoom"
          :title="canZoom ? '在原始波形上拖动截取一段 1 分钟的音频细节' : '音频时长不足 1 分钟，无法放大截取'"
          @click="zoomSelectionMode ? cancelZoomSelection() : startZoomSelection()"
        >
          <svg viewBox="0 0 16 16" width="14" height="14" fill="none" aria-hidden="true">
            <circle cx="7" cy="7" r="4" stroke="currentColor" stroke-width="1.5"/>
            <path d="m10.2 10.2 3.1 3.1M7 5v4M5 7h4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
          </svg>
          {{ zoomSelectionMode ? '取消截取' : (isZoomed ? '重新截取' : '放大截取') }}
        </button>
        <button
          v-if="isZoomed"
          class="restore-zoom-btn"
          type="button"
          @click="resetWaveformZoom"
        >恢复全览</button>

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

.waveform-tooltip {
  position: absolute;
  bottom: calc(100% - 2px);
  z-index: 4;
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

.zoom-selection-layer {
  position: absolute;
  z-index: 3;
  inset: 6px 0 4px;
  cursor: crosshair;
  touch-action: none;
}

.zoom-selection-hint {
  position: absolute;
  top: 50%;
  left: 50%;
  border-radius: 999px;
  padding: 4px 9px;
  background: rgb(29 36 48 / 78%);
  color: #fff;
  font-size: 11px;
  font-weight: 650;
  pointer-events: none;
  transform: translate(-50%, -50%);
  white-space: nowrap;
}

.zoom-selection-preview {
  position: absolute;
  top: 0;
  bottom: 0;
  min-width: 2px;
  border: 1px solid #2f7fd3;
  background: rgb(47 127 211 / 22%);
  box-shadow: inset 0 0 0 1px rgb(255 255 255 / 35%);
  pointer-events: none;
}

.zoom-selection-preview.invalid {
  border-color: #d9842b;
  background: rgb(217 132 43 / 22%);
}

.zoom-selection-preview span {
  position: absolute;
  top: 5px;
  left: 50%;
  border-radius: 4px;
  padding: 2px 5px;
  background: #2f7fd3;
  color: #fff;
  font-size: 10px;
  font-weight: 700;
  transform: translateX(-50%);
  white-space: nowrap;
}

.zoom-selection-preview.invalid span {
  background: #9a5a1f;
}

.loop-selection-layer {
  position: absolute;
  z-index: 3;
  inset: 6px 0 4px;
  cursor: crosshair;
  touch-action: none;
}

.loop-selection-hint {
  position: absolute;
  top: 50%;
  left: 50%;
  border-radius: 999px;
  padding: 4px 9px;
  background: rgb(29 36 48 / 78%);
  color: #fff;
  font-size: 11px;
  font-weight: 650;
  pointer-events: none;
  transform: translate(-50%, -50%);
  white-space: nowrap;
}

.loop-selection-preview {
  position: absolute;
  top: 0;
  bottom: 0;
  min-width: 2px;
  border: 1px solid #2f7fd3;
  background: rgb(47 127 211 / 24%);
  box-shadow: inset 0 0 0 1px rgb(255 255 255 / 38%);
  pointer-events: none;
}

.loop-selection-preview span {
  position: absolute;
  top: 5px;
  left: 50%;
  border-radius: 4px;
  padding: 2px 5px;
  background: #1d2430;
  color: #fff;
  font-size: 10px;
  font-weight: 700;
  transform: translateX(-50%);
  white-space: nowrap;
}

.time-ruler {
  position: relative;
  height: 19px;
  margin-top: 1px;
  border-top: 1px solid rgb(36 42 54 / 8%);
  color: #8b95a5;
  font-size: 10px;
  font-variant-numeric: tabular-nums;
}

.time-ruler.zoomed {
  color: #2f7fd3;
}

.time-ruler-tick {
  position: absolute;
  top: 4px;
  transform: translateX(-50%);
  white-space: nowrap;
}

.time-ruler-tick:first-child {
  transform: none;
}

.time-ruler-tick:last-child {
  transform: translateX(-100%);
}

.waveform-footer {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 2px 14px 7px;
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
  width: 34px;
  height: 34px;
  flex-direction: column;
  gap: 1px;
}

.skip-label {
  font-size: 8px;
  font-weight: 760;
  line-height: 1;
  font-variant-numeric: tabular-nums;
}

.play-btn {
  width: 42px;
  height: 42px;
  background: #1d2430;
  color: #fff;
  padding-left: 2px;
}

.play-btn:hover:not(:disabled) {
  background: #2f7fd3;
  color: #fff;
}

.play-btn svg {
  width: 15px;
  height: 15px;
}

.skip-back svg,
.skip-forward svg,
.loop-btn svg,
.zoom-btn svg {
  width: 12px;
  height: 12px;
}

.skip-step-selector {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  height: 26px;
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
  min-width: 26px;
  height: 20px;
  padding: 0 6px;
  font-size: 9px;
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

.loop-btn,
.zoom-btn,
.restore-zoom-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  flex-shrink: 0;
  height: 26px;
  border: 1px solid #d9e7f7;
  border-radius: 999px;
  background: #f4f8fd;
  color: #2f7fd3;
  padding: 0 9px;
  font-size: 10px;
  font-weight: 700;
  cursor: pointer;
  transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease;
}

.loop-btn:hover:not(:disabled),
.loop-btn.active,
.zoom-btn:hover:not(:disabled),
.zoom-btn.active {
  border-color: #2f7fd3;
  background: #2f7fd3;
  color: #fff;
}

.loop-btn:disabled,
.zoom-btn:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}

.restore-zoom-btn {
  border-color: #eadfce;
  background: #faf5ec;
  color: #6d7684;
}

.restore-zoom-btn:hover {
  border-color: #cbb99f;
  background: #f4ede1;
  color: #1d2430;
}

.progress-track {
  width: 100%;
  height: 18px;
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

.progress-loop-range {
  position: absolute;
  top: -3px;
  bottom: -3px;
  z-index: 2;
  border: 1px solid #2f7fd3;
  border-radius: 999px;
  background: rgb(47 127 211 / 24%);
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

</style>
