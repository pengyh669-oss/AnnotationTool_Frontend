<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type AudioWaveformComponent from '@/components/AudioWaveform.vue'
import { useCorpusStore } from '@/stores/corpusStore'
import {
  defaultAnnotationSymbols,
  uniqueAnnotationSymbols,
} from '@/parsers/annotationSymbols'
import { formatTimepointCode } from '@/parsers/timeParser'
import {
  commitCorpusChanges,
  exportAnnotatedCorpus,
  fetchCorpusByPath,
  fetchCorpusFile,
  fetchCorpusSidecar,
  fetchUploadHistory,
  saveCorpusDraft,
} from '@/services/corpusApi'
import {
  commitUploadPair,
  generateAnnotationFromAudioUrl,
  uploadFiles,
} from '@/services/uploadApi'
import type { UploadResult } from '@/services/uploadApi'
import type { UploadHistoryItem } from '@/services/corpusApi'
import type { CorpusSidecar, ParsedCorpusTurn, RawCorpusInput } from '@/types/corpus'

type UploadedPayload = NonNullable<UploadResult['data']>
type DesktopProjectOpenResult = Awaited<ReturnType<Window['annotationDesktop']['openProject']>>
type StartupStatus = Awaited<ReturnType<Window['annotationDesktop']['getStartupStatus']>>

const AudioWaveform = defineAsyncComponent(() => import('@/components/AudioWaveform.vue'))
const CorpusPanel = defineAsyncComponent(() => import('@/components/CorpusPanel.vue'))
const PersonalCenter = defineAsyncComponent(() => import('@/components/PersonalCenter.vue'))

const corpusStore = useCorpusStore()
const isDesktopApp = Boolean(window.annotationDesktop)
const audioRef = ref<InstanceType<typeof AudioWaveformComponent> | null>(null)
const jsonUploadInputRef = ref<HTMLInputElement | null>(null)
const audioUploadInputRef = ref<HTMLInputElement | null>(null)
const warningCount = computed(() => corpusStore.allWarnings.length)
const dirtyCount = computed(() => corpusStore.pendingChangeCount)
const corpusQuery = ref('')
const interactionMode = ref<'play' | 'annotate'>('play')
const audioIsPlaying = ref(false)
const uploadHistory = ref<UploadHistoryItem[]>([])
const sourceError = ref('')
const exportMessage = ref('')
const uploadMessage = ref('')
const aiGenerationMessage = ref('')
const uploadBusy = ref<'json' | 'audio' | null>(null)
const aiGenerationBusy = ref(false)
const showHistory = ref(false)
const showShortcuts = ref(false)
const showPersonalCenter = ref(false)
const currentSource = ref('')
const currentJsonPath = ref('')
const currentAudioSource = ref('')
const currentAudioUrl = ref('')
const loadedSessionKey = ref(0)
const pendingJsonUpload = ref<UploadedPayload | null>(null)
const pendingAudioUpload = ref<UploadedPayload | null>(null)
const pendingDesktopImportId = ref('')
const showAiUrlForm = ref(false)
const aiAudioUrl = ref('')
const lastDraftLocation = ref<{ turnId: string; timeLabel: string; savedAt: string } | null>(null)
const draftSearchJumpTurnId = ref<string | null>(null)
const committedForExport = ref(false)
const currentDesktopProjectId = ref('')
const startupVisible = ref(true)
const startupStatus = ref<StartupStatus>({
  phase: 'starting',
  current: 0,
  total: 0,
  message: '正在启动 AnnotationTool…',
})
const startupProgress = computed(() => {
  if (startupStatus.value.phase === 'ready') return 100
  if (!startupStatus.value.total) return 8
  return Math.min(96, Math.max(8, Math.round((startupStatus.value.current / startupStatus.value.total) * 100)))
})
let stopStartupStatusListener: (() => void) | null = null
let workspaceInitialized = false
const startupShownAt = performance.now()

const appearanceThemeQuery = window.matchMedia('(prefers-color-scheme: dark)')

function applySavedAppearance() {
  const preference = localStorage.getItem('annotation-tool:theme-preference')
  const fontSize = localStorage.getItem('annotation-tool:font-size-preference')
  const theme = preference === 'dark' || preference === 'light'
    ? preference
    : (appearanceThemeQuery.matches ? 'dark' : 'light')
  const fontSizeValue = fontSize === 'small' ? '14px' : fontSize === 'large' ? '17px' : '15px'
  document.documentElement.dataset.theme = theme
  document.documentElement.style.setProperty('--app-font-size', fontSizeValue)
}

function syncSystemAppearance() {
  if (localStorage.getItem('annotation-tool:theme-preference') === 'system') applySavedAppearance()
}

function draftLocationStorageKey(sourcePath = currentJsonPath.value) {
  return `annotation-tool:last-draft-location:${sourcePath}`
}

function restoreLastDraftLocation(sourcePath: string) {
  lastDraftLocation.value = null
  if (!sourcePath) return

  try {
    const saved = localStorage.getItem(draftLocationStorageKey(sourcePath))
    if (!saved) return
    const parsed = JSON.parse(saved) as Partial<NonNullable<typeof lastDraftLocation.value>>
    const turnExists = corpusStore.turns.some(turn => turn.id === parsed.turnId)
    if (turnExists && parsed.turnId && parsed.timeLabel && parsed.savedAt) {
      lastDraftLocation.value = {
        turnId: parsed.turnId,
        timeLabel: parsed.timeLabel,
        savedAt: parsed.savedAt,
      }
    }
  } catch {
    localStorage.removeItem(draftLocationStorageKey(sourcePath))
  }
}

function rememberLastDraftLocation(turnId: string, draftPath = '') {
  const turn = corpusStore.turns.find(item => item.id === turnId)
  if (!turn) return

  const location = {
    turnId,
    timeLabel: turn.rawTime ?? formatTimepointCode(turn.line),
    savedAt: new Date().toISOString(),
  }
  lastDraftLocation.value = location

  for (const path of new Set([currentJsonPath.value, draftPath].filter(Boolean))) {
    localStorage.setItem(draftLocationStorageKey(path), JSON.stringify(location))
  }
}

async function jumpToDraftLocationFromSearch() {
  const location = lastDraftLocation.value
  if (
    !location ||
    draftSearchJumpTurnId.value !== location.turnId ||
    corpusQuery.value.trim() !== location.timeLabel
  ) {
    return
  }

  corpusStore.activeTurnId = null
  await nextTick()
  corpusStore.activeTurnId = location.turnId
}
function displayFilename(filename = '') {
  if (!filename) return ''

  const codes = Array.from(filename, char => char.charCodeAt(0))
  if (codes.some(code => code > 255)) return filename

  try {
    const decoded = new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(codes))
    return decoded || filename
  } catch {
    return filename
  }
}

const currentSourceDisplay = computed(() => displayFilename(currentSource.value))
const currentAudioSourceDisplay = computed(() => displayFilename(currentAudioSource.value))
const pendingUploadStatus = computed(() => {
  const jsonFile = displayFilename(pendingJsonUpload.value?.jsonFile)
  const audioFile = displayFilename(pendingAudioUpload.value?.audioFile)

  if (!jsonFile && !audioFile) return ''
  if (jsonFile && audioFile) return `已选择 JSON：${jsonFile}；已选择音频：${audioFile}`
  if (jsonFile) return `已上传 JSON：${jsonFile}，请继续上传对应音频`
  return `已上传音频：${audioFile}，请继续上传对应 JSON`
})
const enteredAnnotationSymbols = computed(() => {
  return uniqueAnnotationSymbols(
    corpusStore.turns.flatMap(turn => {
      return turn.tags.map(tag => ({
        symbol: tag.symbol,
        tagType: tag.type,
      }))
    }),
  )
})
const sidebarAnnotationSymbols = computed(() => {
  return uniqueAnnotationSymbols([
    ...corpusStore.recentAnnotationSymbols,
    ...enteredAnnotationSymbols.value,
    ...defaultAnnotationSymbols,
  ])
})
const floatingPanelStyle = {
  position: 'fixed',
  top: '56px',
  right: '18px',
  zIndex: '2147483647',
  width: 'min(640px, calc(100vw - 36px))',
  maxHeight: 'min(420px, calc(100vh - 76px))',
  overflow: 'auto',
  border: '1px solid rgb(36 42 54 / 10%)',
  borderRadius: '12px',
  background: '#fff',
  boxShadow: '0 18px 42px rgb(36 42 54 / 16%)',
}

function clearPendingUploads() {
  pendingJsonUpload.value = null
  pendingAudioUpload.value = null
  uploadMessage.value = ''
}

function closeExportedDesktopProject() {
  if (currentJsonPath.value) localStorage.removeItem(draftLocationStorageKey(currentJsonPath.value))
  currentDesktopProjectId.value = ''
  currentSource.value = ''
  currentJsonPath.value = ''
  currentAudioSource.value = ''
  currentAudioUrl.value = ''
  lastDraftLocation.value = null
  draftSearchJumpTurnId.value = null
  corpusQuery.value = ''
  committedForExport.value = false
  corpusStore.loadCorpus([])
  clearPendingUploads()
  loadedSessionKey.value += 1
}

function isJsonFile(file: File) {
  return file.name.toLowerCase().endsWith('.json')
}

function isAudioFile(file: File) {
  return file.type.startsWith('audio/') || /\.(wav|mp3|m4a|aac|ogg|flac|webm)$/i.test(file.name)
}

function serializeDesktopTurns() {
  return corpusStore.turns.map(turn => ({
    time: turn.rawTime,
    speaker: turn.speaker,
    text: turn.rawText,
    status: turn.status,
  }))
}

function serializeDesktopSavePayload(mode: 'draft' | 'commit') {
  return {
    turns: serializeDesktopTurns(),
    sidecar: corpusStore.buildSidecar(mode),
  }
}

function undoLastOperation() {
  if (corpusStore.editingTurnId) {
    corpusStore.requestUndo()
    return
  }
  corpusStore.undoLast()
}

async function exportAnnotatedJson() {
  if (
    !corpusStore.turns.length ||
    !committedForExport.value ||
    corpusStore.hasUnsavedChanges
  ) {
    return
  }

  exportMessage.value = ''
  sourceError.value = ''
  try {
    if (window.annotationDesktop) {
      if (!currentDesktopProjectId.value) {
        sourceError.value = '当前数据未关联桌面项目，请从个人中心重新打开项目后再导出'
        return
      }
      const result = await window.annotationDesktop.saveProjectJson(
        currentDesktopProjectId.value,
        'export',
      )
      if (!result.success) return
      closeExportedDesktopProject()
      exportMessage.value = `已导出 JSON：${result.filename}；相关项目记录已清理`
      return
    }

    const completedSourcePath = currentJsonPath.value
    const result = await exportAnnotatedCorpus(
      currentSource.value || 'corpus.json',
      completedSourcePath,
      corpusStore.turns,
    )
    if (!result.success || !result.filename) {
      sourceError.value = result.error || 'JSON export failed'
      return
    }

    for (const path of new Set([completedSourcePath, ...(result.removedHistoryPaths ?? [])])) {
      if (path) localStorage.removeItem(draftLocationStorageKey(path))
    }

    currentSource.value = result.filename
    currentJsonPath.value = result.path || currentJsonPath.value
    lastDraftLocation.value = null
    draftSearchJumpTurnId.value = null
    corpusQuery.value = ''
    committedForExport.value = false
    await refreshUploadHistory()
    exportMessage.value = `已导出最新 JSON：${result.filename}，相关历史记录已删除`
  } catch (err) {
    sourceError.value = err instanceof Error ? err.message : 'JSON export failed'
  }
}

async function saveDraftJson() {
  if (!corpusStore.hasUnsavedChanges || corpusStore.editingHasLocalHistory || !currentSource.value) return

  exportMessage.value = ''
  sourceError.value = ''
  try {
    if (window.annotationDesktop) {
      if (!currentDesktopProjectId.value) {
        sourceError.value = '当前数据未关联桌面项目，请从个人中心重新打开项目后再保存草稿'
        return
      }
      const result = await window.annotationDesktop.saveProjectJson(
        currentDesktopProjectId.value,
        'draft',
        serializeDesktopSavePayload('draft'),
      )
      if (corpusStore.lastModifiedTurnId) rememberLastDraftLocation(corpusStore.lastModifiedTurnId, result.path)
      committedForExport.value = false
      exportMessage.value = `草稿已保存：${result.filename}`
      return
    }

    const result = await saveCorpusDraft(
      currentSource.value,
      currentJsonPath.value,
      corpusStore.turns,
      corpusStore.buildSidecar('draft'),
    )
    if (!result.success || !result.filename) {
      sourceError.value = result.error || 'JSON draft save failed'
      return
    }

    if (corpusStore.lastModifiedTurnId) {
      rememberLastDraftLocation(corpusStore.lastModifiedTurnId, result.path)
    }
    committedForExport.value = false
    exportMessage.value = `草稿已保存并覆盖：${result.filename}，原 JSON 未修改`
  } catch (err) {
    sourceError.value = err instanceof Error ? err.message : 'JSON draft save failed'
  }
}

async function commitJsonChanges() {
  if (!corpusStore.hasUnsavedChanges || corpusStore.editingHasLocalHistory || !currentSource.value) return

  exportMessage.value = ''
  sourceError.value = ''
  try {
    if (window.annotationDesktop) {
      if (!currentDesktopProjectId.value) {
        sourceError.value = '当前数据未关联桌面项目，请从个人中心重新打开项目后再提交修改'
        return
      }
      const result = await window.annotationDesktop.saveProjectJson(
        currentDesktopProjectId.value,
        'commit',
        serializeDesktopSavePayload('commit'),
      )
      currentSource.value = result.filename
      currentJsonPath.value = result.path
      corpusStore.markChangesExported()
      committedForExport.value = true
      exportMessage.value = `修改已提交：${result.filename}`
      return
    }

    const result = await commitCorpusChanges(
      currentSource.value,
      currentJsonPath.value,
      corpusStore.turns,
      corpusStore.buildSidecar('commit'),
    )
    if (!result.success || !result.filename) {
      sourceError.value = result.error || 'JSON commit failed'
      return
    }

    currentSource.value = result.filename
    currentJsonPath.value = result.path || currentJsonPath.value
    corpusStore.markChangesExported()
    committedForExport.value = true
    exportMessage.value = `已用草稿提交并替换原 JSON：${result.filename}`
    await refreshUploadHistory()
  } catch (err) {
    sourceError.value = err instanceof Error ? err.message : 'JSON commit failed'
  }
}

async function finishStartup() {
  if (workspaceInitialized) return
  workspaceInitialized = true
  const remaining = Math.max(0, 900 - (performance.now() - startupShownAt))
  if (remaining) await new Promise(resolveDelay => window.setTimeout(resolveDelay, remaining))
  startupVisible.value = false
  await nextTick()
  if (window.annotationDesktop) await window.annotationDesktop.notifyStartupUiReady().catch(() => undefined)
  void refreshUploadHistory()
}

function handleStartupStatus(status: StartupStatus) {
  startupStatus.value = status
  if (status.phase === 'ready') void finishStartup()
}

onMounted(() => {
  applySavedAppearance()
  appearanceThemeQuery.addEventListener('change', syncSystemAppearance)
  if (!window.annotationDesktop) {
    void finishStartup()
    return
  }
  stopStartupStatusListener = window.annotationDesktop.onStartupStatus(handleStartupStatus)
  void window.annotationDesktop.getStartupStatus().then(handleStartupStatus).catch(() => finishStartup())
})

onBeforeUnmount(() => {
  appearanceThemeQuery.removeEventListener('change', syncSystemAppearance)
  stopStartupStatusListener?.()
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

function insertAnnotationSymbol(symbol: string) {
  if (interactionMode.value !== 'annotate') {
    interactionMode.value = 'annotate'
  }

  if (!corpusStore.editingTurnId && corpusStore.activeTurnId) {
    corpusStore.setEditingTurn(corpusStore.activeTurnId)
    requestAnimationFrame(() => {
      corpusStore.requestAnnotationSymbolInsert(symbol)
    })
    return
  }

  corpusStore.requestAnnotationSymbolInsert(symbol)
}

async function refreshUploadHistory() {
  if (window.annotationDesktop) {
    uploadHistory.value = []
    return
  }
  uploadHistory.value = await fetchUploadHistory()
}

function applyLoadedCorpus(
  data: RawCorpusInput,
  sourceName: string,
  sourcePath = '',
  audioPath = '',
  audioFilename = '',
  sidecar: CorpusSidecar | null = null,
  desktopProjectId = '',
) {
  corpusStore.loadCorpus(data, sidecar)
  currentSource.value = sourceName
  currentJsonPath.value = sourcePath || `/data/${encodeURIComponent(sourceName)}`
  currentAudioUrl.value = audioPath
  currentAudioSource.value = audioFilename
  corpusQuery.value = ''
  draftSearchJumpTurnId.value = null
  committedForExport.value = false
  currentDesktopProjectId.value = desktopProjectId
  corpusStore.activeTurnId = corpusStore.turns[0]?.id ?? null
  restoreLastDraftLocation(currentJsonPath.value)
  loadedSessionKey.value += 1
}

async function loadJsonSource(filename: string, audioPath = '', audioFilename = '') {
  sourceError.value = ''

  try {
    const sourcePath = `/data/${encodeURIComponent(filename)}`
    const [data, sidecar] = await Promise.all([
      fetchCorpusFile(filename),
      fetchCorpusSidecar(sourcePath),
    ])
    applyLoadedCorpus(data, filename, sourcePath, audioPath, audioFilename, sidecar)
    clearPendingUploads()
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
    const [data, sidecar] = await Promise.all([
      fetchCorpusByPath(item.path),
      fetchCorpusSidecar(item.path),
    ])
    const sourceName = item.variant === 'draft'
      ? item.sourceFilename || item.filename
      : item.filename
    const sourcePath = item.variant === 'draft'
      ? item.sourcePath || item.path
      : item.path
    applyLoadedCorpus(data, sourceName, sourcePath, item.audioPath, item.audioFilename, sidecar)
    committedForExport.value = Boolean(item.committedAt)
    if (item.variant === 'draft') {
      restoreLastDraftLocation(item.path)
    }
    if (item.variant === 'draft' && lastDraftLocation.value) {
      corpusQuery.value = lastDraftLocation.value.timeLabel
      draftSearchJumpTurnId.value = lastDraftLocation.value.turnId
    }
    clearPendingUploads()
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

    if (pairResult.data?.jsonPath) {
      jsonPayload.jsonPath = pairResult.data.jsonPath
    }
    if (pairResult.data?.audioPath) {
      audioPayload.audioPath = pairResult.data.audioPath
    }
    if (pairResult.data?.audioFile) {
      audioPayload.audioFile = pairResult.data.audioFile
    }
  } catch (err) {
    sourceError.value = err instanceof Error ? err.message : '保存 JSON 与音频对应关系失败'
    return
  }

  uploadMessage.value = 'JSON 和音频已上传，正在加载...'
  await loadJsonSource(jsonPayload.jsonFile, audioPayload.audioPath, audioPayload.audioFile)
  await refreshUploadHistory()
  uploadMessage.value = 'JSON 和音频已上传并加载完成'
}

async function handleJsonUploaded(payload: UploadedPayload) {
  if (!payload.jsonFile) {
    sourceError.value = 'JSON 上传结果无效'
    return
  }

  sourceError.value = ''
  pendingJsonUpload.value = payload
  if (!pendingAudioUpload.value) {
    uploadMessage.value = `JSON 已上传：${displayFilename(payload.jsonFile)}，请继续上传对应音频`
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
    uploadMessage.value = `音频已上传：${displayFilename(payload.audioFile)}，请继续上传对应 JSON`
  }
  await tryLoadUploadedPair()
}

function loadDesktopProject(result: DesktopProjectOpenResult) {
  const project = result.project
  applyLoadedCorpus(
    result.corpus as RawCorpusInput,
    project.jsonFilename || `${project.name}.json`,
    `annotation-project:${project.id}`,
    project.audioUrl || '',
    project.audioFilename || '',
    result.sidecar ?? null,
    project.id,
  )
  committedForExport.value = project.artifacts.some(artifact => artifact.type === 'commit')
  pendingDesktopImportId.value = ''
  clearPendingUploads()
}

async function stageDesktopFile(kind: 'json' | 'audio') {
  const selected = await window.annotationDesktop.pickProjectFile(kind)
  if (!selected) return

  uploadBusy.value = kind
  sourceError.value = ''
  try {
    const result = await window.annotationDesktop.stageProjectFile(
      kind,
      selected.path,
      pendingDesktopImportId.value || undefined,
    )
    if (result.opened) {
      loadDesktopProject(result.opened)
      uploadMessage.value = 'JSON 和音频已复制到个人中心存储位置并加载完成'
      return
    }
    if (result.pending) {
      pendingDesktopImportId.value = result.pending.id
      uploadMessage.value = result.pending.status === 'waiting_audio'
        ? `JSON 已保存：${selected.name}，请继续上传对应音频`
        : `音频已保存：${selected.name}，请继续上传对应 JSON`
    }
  } catch (error) {
    sourceError.value = error instanceof Error ? error.message : '保存上传文件失败'
  } finally {
    uploadBusy.value = null
  }
}

async function openJsonUploadPicker() {
  sourceError.value = ''
  exportMessage.value = ''
  showHistory.value = false
  showShortcuts.value = false
  if (window.annotationDesktop) {
    await stageDesktopFile('json')
    return
  }
  jsonUploadInputRef.value?.click()
}

async function openAudioUploadPicker() {
  sourceError.value = ''
  exportMessage.value = ''
  showHistory.value = false
  showShortcuts.value = false
  if (window.annotationDesktop) {
    await stageDesktopFile('audio')
    return
  }
  audioUploadInputRef.value?.click()
}

function toggleAiUrlForm() {
  sourceError.value = ''
  exportMessage.value = ''
  showHistory.value = false
  showShortcuts.value = false
  showAiUrlForm.value = !showAiUrlForm.value
}

async function handleJsonFileSelect(event: Event) {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  input.value = ''

  if (!files.length) return

  const jsonFiles = files.filter(isJsonFile)

  if (jsonFiles.length !== 1 || files.length !== 1) {
    sourceError.value = '请选择 1 个 JSON 文件'
    return
  }

  uploadBusy.value = 'json'
  sourceError.value = ''

  try {
    const jsonResult = await uploadFiles([jsonFiles[0]], undefined, 'json')
    if (!jsonResult.success || !jsonResult.data?.jsonFile) {
      sourceError.value = jsonResult.error || 'JSON 上传失败'
      return
    }

    await handleJsonUploaded(jsonResult.data)
  } catch (err) {
    sourceError.value = err instanceof Error ? err.message : 'JSON 上传失败，请检查开发服务是否正在运行'
  } finally {
    uploadBusy.value = null
  }
}

async function handleAudioFileSelect(event: Event) {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  input.value = ''

  if (!files.length) return

  const audioFiles = files.filter(isAudioFile)

  if (audioFiles.length !== 1 || files.length !== 1) {
    sourceError.value = '请选择 1 个音频文件'
    return
  }

  uploadBusy.value = 'audio'
  sourceError.value = ''

  try {
    const audioResult = await uploadFiles([audioFiles[0]], undefined, 'audio')
    if (!audioResult.success || !audioResult.data?.audioFile || !audioResult.data.audioPath) {
      sourceError.value = audioResult.error || '音频上传失败'
      return
    }

    await handleAudioUploaded(audioResult.data)
  } catch (err) {
    sourceError.value = err instanceof Error ? err.message : '音频上传失败，请检查开发服务是否正在运行'
  } finally {
    uploadBusy.value = null
  }
}

async function generateAnnotationFromUrl() {
  const audioUrl = aiAudioUrl.value.trim()

  try {
    const parsedUrl = new URL(audioUrl)
    if (!['http:', 'https:'].includes(parsedUrl.protocol)) throw new Error()
  } catch {
    sourceError.value = '请输入有效的 HTTP 或 HTTPS 音频 URL'
    return
  }

  sourceError.value = ''
  aiGenerationMessage.value = '后台正在获取音频并生成标注，请稍候...'
  aiGenerationBusy.value = true

  try {
    if (window.annotationDesktop) {
      const desktopResult = await window.annotationDesktop.downloadAudioUrl(audioUrl)
      if (!desktopResult.success) {
        aiGenerationMessage.value = ''
        sourceError.value = desktopResult.error
        return
      }

      aiGenerationMessage.value = desktopResult.reused ? '已找到已下载的项目，正在复用本地 JSON 与音频...' : 'AI 标注已生成，正在加载 JSON 与音频...'
      loadDesktopProject({ project: desktopResult.project, corpus: desktopResult.corpus })
      showAiUrlForm.value = false
      aiAudioUrl.value = ''
      aiGenerationMessage.value = desktopResult.reused
        ? `已复用本地项目：${desktopResult.project.jsonFilename || 'source.json'}`
        : `AI 标注已生成并加载：${desktopResult.project.jsonFilename || 'source.json'}`
      return
    }

    const result = await generateAnnotationFromAudioUrl(audioUrl)

    if (!result.success) {
      aiGenerationMessage.value = ''
      sourceError.value = result.error
      return
    }

    aiGenerationMessage.value = 'AI 标注已生成，正在加载 JSON 与音频...'

    const data = await fetchCorpusByPath(result.data.jsonPath)
    applyLoadedCorpus(
      data,
      result.data.jsonFile,
      result.data.jsonPath,
      result.data.audioPath,
      result.data.audioFile,
    )
    await refreshUploadHistory()
    showAiUrlForm.value = false
    aiAudioUrl.value = ''
    aiGenerationMessage.value = `AI 标注已生成并加载：${displayFilename(result.data.jsonFile)}`
  } catch (err) {
    aiGenerationMessage.value = ''
    sourceError.value = err instanceof Error ? err.message : 'AI 标注生成失败'
  } finally {
    aiGenerationBusy.value = false
  }
}

async function toggleHistory() {
  if (window.annotationDesktop) {
    showHistory.value = false
    showPersonalCenter.value = true
    return
  }
  showHistory.value = !showHistory.value
  if (showHistory.value) {
    await refreshUploadHistory()
  }
}

async function openDesktopProject(projectId: string) {
  sourceError.value = ''
  try {
    const result = await window.annotationDesktop.openProject(projectId)
    loadDesktopProject(result)
    showPersonalCenter.value = false
  } catch (error) {
    sourceError.value = error instanceof Error ? error.message : '打开项目失败'
  }
}
</script>

<template>
  <section v-if="startupVisible" class="startup-screen" aria-live="polite" aria-label="应用启动中">
    <img class="startup-image" src="/assets/startup-page.jpg" alt="AnnotationTool 华中师范大学数字标注平台">
    <div class="startup-status-panel">
      <div class="startup-status-copy">
        <strong>AnnotationTool</strong>
        <span>{{ startupStatus.message }}</span>
      </div>
      <div class="startup-progress-track" role="progressbar" :aria-valuenow="startupProgress" aria-valuemin="0" aria-valuemax="100">
        <i :style="{ width: `${startupProgress}%` }"></i>
      </div>
      <small>{{ startupProgress }}%</small>
    </div>
  </section>
  <template v-else>
    <PersonalCenter v-if="showPersonalCenter" @back="showPersonalCenter = false" @open-project="openDesktopProject" />
    <div v-else class="app">
    <header class="app-bar">
      <div class="title-group">
        <span class="product-mark">AnnotationTool</span>
        <div>
          <strong>语料标注工作台</strong>
          <span v-if="currentSource" class="source-label">数据源：{{ currentSourceDisplay }}</span>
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
          type="button"
          title="快捷键"
          @click.stop="showShortcuts = !showShortcuts"
        >
          ?
        </button>
        <button
          v-if="isDesktopApp"
          class="personal-center-btn"
          type="button"
          title="个人中心与项目历史"
          @click="showPersonalCenter = true"
        >
          个人中心
        </button>

        <button
          v-if="!isDesktopApp"
          class="history-toggle-btn"
          type="button"
          :class="{ active: showHistory }"
          title="历史上传文件"
          @click.stop="toggleHistory"
        >
          历史
        </button>

        <button
          class="upload-json-btn"
          type="button"
          :disabled="uploadBusy !== null"
          title="上传 JSON 标注文件"
          @click.stop="openJsonUploadPicker"
        >
          上传 JSON
        </button>
        <button
          class="upload-audio-btn"
          type="button"
          :disabled="uploadBusy !== null"
          title="上传对应音频文件"
          @click.stop="openAudioUploadPicker"
        >
          上传音频
        </button>
        <button
          class="ai-generate-btn"
          type="button"
          :class="{ active: showAiUrlForm }"
          :disabled="uploadBusy !== null || aiGenerationBusy"
          title="提交音频 URL，由后台获取音频并生成标注 JSON"
          @click.stop="toggleAiUrlForm"
        >
          {{ aiGenerationBusy ? 'AI 生成中...' : 'AI 生成标注' }}
        </button>
        <button
          v-if="interactionMode === 'annotate'"
          class="undo-json-btn"
          type="button"
          :disabled="!corpusStore.canUndo && !corpusStore.editingHasLocalHistory"
          title="撤销上一步操作；Ctrl+Z 仅撤销当前正文"
          @click="undoLastOperation"
        >
          撤销
        </button>
        <button
          class="draft-json-btn"
          type="button"
          :disabled="!corpusStore.hasUnsavedChanges || corpusStore.editingHasLocalHistory"
          :title="corpusStore.editingHasLocalHistory ? '请先保存当前文本块的标注' : '保存为草稿，不修改当前原 JSON'"
          @click="saveDraftJson"
        >
          保存为草稿
        </button>
        <button
          class="commit-json-btn"
          type="button"
          :disabled="!corpusStore.hasUnsavedChanges || corpusStore.editingHasLocalHistory"
          :title="corpusStore.editingHasLocalHistory ? '请先保存当前文本块的标注' : '提交修改并替换当前原 JSON'"
          @click="commitJsonChanges"
        >
          提交修改
        </button>
        <button
          class="export-json-btn"
          type="button"
          :disabled="!corpusStore.turns.length || !committedForExport || corpusStore.hasUnsavedChanges"
          :title="committedForExport && !corpusStore.hasUnsavedChanges ? '导出已提交的最新 JSON，并清理相关历史记录' : '请先提交修改后再导出'"
          @click="exportAnnotatedJson"
        >
          导出最新 JSON
        </button>
      </div>
    </header>

    <p v-if="exportMessage" class="export-message">{{ exportMessage }}</p>
    <input
      ref="jsonUploadInputRef"
      class="hidden-upload-input"
      type="file"
      accept=".json,application/json"
      @change="handleJsonFileSelect"
    >
    <input
      ref="audioUploadInputRef"
      class="hidden-upload-input"
      type="file"
      accept=".wav,.mp3,.m4a,.aac,.ogg,.flac,.webm,audio/*"
      @change="handleAudioFileSelect"
    >
    <form v-if="showAiUrlForm" class="ai-url-form" @submit.prevent="generateAnnotationFromUrl">
      <label for="ai-audio-url">音频 URL</label>
      <input
        id="ai-audio-url"
        v-model="aiAudioUrl"
        type="url"
        inputmode="url"
        autocomplete="url"
        placeholder="https://example.com/audio.wav"
        :disabled="aiGenerationBusy"
        required
      >
      <button type="submit" :disabled="aiGenerationBusy || !aiAudioUrl.trim()">
        {{ aiGenerationBusy ? '正在生成...' : '开始生成' }}
      </button>
      <button class="ai-url-cancel-btn" type="button" :disabled="aiGenerationBusy" @click="showAiUrlForm = false">
        取消
      </button>
    </form>
    <p v-if="uploadBusy" class="upload-status-message">
      {{ uploadBusy === 'json' ? '正在上传 JSON 文件...' : '正在上传音频文件...' }}
    </p>
    <p v-if="uploadMessage || pendingUploadStatus" class="upload-ready-message">
      {{ uploadMessage || pendingUploadStatus }}
    </p>
    <p v-if="aiGenerationMessage" class="ai-generation-message">
      {{ aiGenerationMessage }}
    </p>
    <p v-if="sourceError" class="source-error app-source-error">{{ sourceError }}</p>

    <Teleport to="body">
      <transition name="slide-down">
        <section v-if="showHistory" class="history-panel" :style="floatingPanelStyle">
          <div class="panel-inner">
            <div class="panel-header">
              <span class="panel-title">历史上传文件</span>
              <span class="panel-desc">点击历史记录同时加载 JSON 与音频</span>
              <button class="panel-close-btn" type="button" @click="showHistory = false">x</button>
            </div>
            <p v-if="sourceError" class="source-error">{{ sourceError }}</p>
            <div v-if="uploadHistory.length" class="upload-history">
              <button
                v-for="item in uploadHistory"
                :key="item.path"
                type="button"
                class="history-item"
                :class="{
                  incomplete: !item.audioPath,
                  draft: item.variant === 'draft',
                  committed: item.variant !== 'draft' && Boolean(item.committedAt),
                }"
                :disabled="!item.audioPath"
                :title="item.audioFilename ? `${item.variant === 'draft' ? '草稿' : item.committedAt ? '已提交未导出' : '原稿'}；音频：${displayFilename(item.audioFilename)}` : '缺少对应音频'"
                @click="loadHistorySource(item)"
              >
                <span>
                  <b>{{ item.variant === 'draft' ? '草稿' : item.committedAt ? '已提交' : '原稿' }}</b>
                  {{ displayFilename(item.filename) }}
                  <small v-if="item.audioFilename">{{ displayFilename(item.audioFilename) }}</small>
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
        <section v-if="showShortcuts" class="shortcut-panel" :style="floatingPanelStyle">
          <div class="panel-inner">
            <div class="panel-header">
              <span class="panel-title">键盘快捷键</span>
              <button class="panel-close-btn" type="button" @click="showShortcuts = false">x</button>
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
                <kbd>Ctrl + Z</kbd>
                <span>仅撤销当前输入段的正文修改</span>
              </div>
              <div class="shortcut-item">
                <kbd>Ctrl + A / X / C / V</kbd>
                <span>当前输入段全选、剪切、复制和粘贴</span>
              </div>
              <div class="shortcut-item">
                <kbd>双击</kbd>
                <span>进入标注编辑模式</span>
              </div>
            </div>
          </div>
        </section>
      </transition>
    </Teleport>

    <AudioWaveform
      v-if="currentAudioUrl"
      :key="`audio-${loadedSessionKey}`"
      ref="audioRef"
      class="media-deck"
      :audio-url="currentAudioUrl"
      :audio-name="currentAudioSourceDisplay"
      @playback-change="audioIsPlaying = $event"
    />
    <section v-else class="media-deck media-deck-placeholder" aria-label="音频尚未加载">
      <strong>音频尚未加载</strong>
      <span>选择或打开项目后才会读取音频并生成波形</span>
    </section>

    <main class="main-layout">
      <CorpusPanel
        :key="`corpus-${loadedSessionKey}`"
        :on-jump-to-turn="handleJumpToTurn"
        :query="corpusQuery"
        :interaction-mode="interactionMode"
        :audio-playing="audioIsPlaying"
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
              :title="draftSearchJumpTurnId ? '按 Enter 跳转到上次修改的文本块' : '搜索语料'"
              @keydown.enter.prevent="jumpToDraftLocationFromSearch"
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

        <div v-if="interactionMode === 'annotate'" class="side-control-section annotation-symbol-section">
          <span class="section-label">标注符号</span>
          <div class="annotation-symbol-grid">
            <button
              v-for="symbol in sidebarAnnotationSymbols"
              :key="symbol.symbol"
              type="button"
              class="annotation-symbol-btn"
              :class="`tag-${symbol.tagType}`"
              :title="`插入 ${symbol.symbol}`"
              @click="insertAnnotationSymbol(symbol.symbol)"
            >
              {{ symbol.symbol }}
            </button>
          </div>
        </div>
      </aside>
    </main>
    </div>
  </template>
</template>

<style scoped>
.startup-screen {
  position: fixed;
  inset: 0;
  z-index: 10000;
  display: grid;
  overflow: hidden;
  background: #0a3447;
}

.startup-image {
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: center;
  user-select: none;
}

.startup-status-panel {
  position: absolute;
  right: clamp(24px, 4vw, 64px);
  bottom: clamp(24px, 4vh, 48px);
  left: clamp(24px, 4vw, 64px);
  display: grid;
  grid-template-columns: 1fr auto;
  gap: 9px 18px;
  align-items: end;
  border: 1px solid rgb(179 240 255 / 45%);
  border-radius: 12px;
  background: rgb(6 33 46 / 76%);
  box-shadow: 0 14px 42px rgb(0 18 28 / 34%);
  color: #f4fbff;
  padding: 14px 18px;
  backdrop-filter: blur(12px);
}

.startup-status-copy {
  display: flex;
  min-width: 0;
  gap: 12px;
  align-items: baseline;
}

.startup-status-copy strong {
  flex: none;
  font-size: 15px;
  letter-spacing: .01em;
}

.startup-status-copy span,
.startup-status-panel small {
  color: rgb(226 246 255 / 86%);
  font-size: 12px;
}

.startup-status-copy span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.startup-progress-track {
  grid-column: 1 / -1;
  height: 4px;
  overflow: hidden;
  border-radius: 999px;
  background: rgb(199 242 255 / 18%);
}

.startup-progress-track i {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: #82eaf7;
  box-shadow: 0 0 14px rgb(95 235 255 / 75%);
  transition: width 240ms ease;
}

.app {
  display: flex;
  height: 100dvh;
  flex-direction: column;
  background: var(--app-background);
  color: var(--app-text);
  overflow: hidden;
}

.app-bar {
  position: relative;
  z-index: 10;
  display: grid;
  min-height: 46px;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  border-bottom: 1px solid rgb(36 42 54 / 8%);
  background: var(--app-surface);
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
.personal-center-btn,
.history-toggle-btn,
.upload-json-btn,
.upload-audio-btn,
.ai-generate-btn,
.undo-json-btn,
.draft-json-btn,
.commit-json-btn,
.export-json-btn {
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
.personal-center-btn:hover,
.history-toggle-btn:hover,
.upload-json-btn:hover:not(:disabled),
.upload-audio-btn:hover:not(:disabled),
.ai-generate-btn:hover:not(:disabled),
.undo-json-btn:hover:not(:disabled),
.draft-json-btn:hover:not(:disabled),
.commit-json-btn:hover:not(:disabled),
.export-json-btn:hover:not(:disabled) {
  background: #e3d9c9;
  color: #1d2430;
}

.history-toggle-btn.active {
  background: #2f7fd3;
  color: #fff;
}

.ai-generate-btn.active {
  background: #1f66b4;
  color: #fff;
}

.upload-json-btn,
.upload-audio-btn,
.ai-generate-btn,
.commit-json-btn {
  background: #2f7fd3;
  color: #fff;
}

.upload-json-btn:disabled,
.upload-audio-btn:disabled,
.ai-generate-btn:disabled,
.undo-json-btn:disabled,
.draft-json-btn:disabled,
.commit-json-btn:disabled,
.export-json-btn:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}

.export-message {
  margin: 0;
  border-bottom: 1px solid rgb(36 42 54 / 8%);
  background: #edf8f1;
  color: #167044;
  padding: 6px 18px;
  font-size: 12px;
  font-weight: 650;
}

.hidden-upload-input {
  display: none;
}

.ai-url-form {
  display: grid;
  grid-template-columns: auto minmax(260px, 1fr) auto auto;
  align-items: center;
  gap: 8px;
  border-bottom: 1px solid rgb(36 42 54 / 8%);
  background: #fff;
  padding: 9px 18px;
}

.ai-url-form label {
  color: #4f5b6b;
  font-size: 12px;
  font-weight: 700;
  white-space: nowrap;
}

.ai-url-form input {
  min-width: 0;
  border: 1px solid #d7cdbd;
  border-radius: 8px;
  background: #fff;
  color: #1d2430;
  padding: 8px 10px;
  font: inherit;
}

.ai-url-form input:focus {
  border-color: #2f7fd3;
  outline: 2px solid rgb(47 127 211 / 18%);
  outline-offset: 1px;
}

.ai-url-form button {
  border: 0;
  border-radius: 8px;
  background: #2f7fd3;
  color: #fff;
  cursor: pointer;
  padding: 8px 12px;
  font-weight: 700;
  white-space: nowrap;
}

.ai-url-form button:active:not(:disabled) {
  transform: translateY(1px);
}

.ai-url-form button:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}

.ai-url-form .ai-url-cancel-btn {
  background: #e3d9c9;
  color: #394454;
}

@media (max-width: 760px) {
  .ai-url-form {
    grid-template-columns: 1fr 1fr;
  }

  .ai-url-form label,
  .ai-url-form input {
    grid-column: 1 / -1;
  }
}

.upload-status-message,
.upload-ready-message,
.ai-generation-message,
.app-source-error {
  margin: 0;
  border-bottom: 1px solid rgb(36 42 54 / 8%);
  padding: 8px 18px;
  font-size: 12px;
  font-weight: 650;
}

.upload-status-message {
  background: #edf4ff;
  color: #2f5f9f;
}

.upload-ready-message {
  background: #edf8f1;
  color: #167044;
}

.ai-generation-message {
  background: #edf4ff;
  color: #2f5f9f;
}

.app-source-error {
  border-radius: 0;
}

.history-panel,
.shortcut-panel {
  position: fixed;
  top: 56px;
  right: 18px;
  z-index: 1000;
  width: min(640px, calc(100vw - 36px));
  max-height: min(420px, calc(100vh - 76px));
  overflow: auto;
  border: 1px solid rgb(36 42 54 / 10%);
  border-radius: 12px;
  background: #fff;
  box-shadow: 0 18px 42px rgb(36 42 54 / 16%);
}

.panel-inner {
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

.history-item.draft {
  border-color: rgb(47 127 211 / 32%);
  background: #f2f7fd;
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

.history-item b {
  width: fit-content;
  border-radius: 999px;
  background: #2f7fd3;
  color: #fff;
  padding: 1px 6px;
  font-size: 10px;
  font-weight: 760;
  line-height: 1.3;
}

.history-item:not(.draft) b {
  background: #8d96a6;
}

.history-item.committed b {
  background: #2f7fd3;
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

.media-deck-placeholder {
  display: flex;
  min-height: 86px;
  align-items: center;
  justify-content: center;
  flex-direction: column;
  gap: 5px;
  border-bottom: 1px solid var(--app-border);
  background: var(--app-surface);
  color: var(--app-muted);
}

.media-deck-placeholder strong {
  color: var(--app-text);
  font-size: 13px;
}

.media-deck-placeholder span {
  font-size: 12px;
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

.annotation-symbol-section {
  align-content: start;
}

.annotation-symbol-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-content: start;
  max-height: 310px;
  overflow-y: auto;
  border: 1px solid #e3d9c9;
  border-radius: 10px;
  background: #faf5ec;
  padding: 8px;
}

.annotation-symbol-btn {
  border: 0;
  border-radius: 6px;
  background: #8d96a6;
  color: #fff;
  cursor: pointer;
  padding: 6px 8px;
  font-size: 12px;
  font-weight: 760;
  line-height: 1.1;
  white-space: nowrap;
}

.annotation-symbol-btn:hover {
  filter: brightness(0.94);
  transform: translateY(-1px);
}

.annotation-symbol-btn.tag-overlap { background: #4dabf7; }
.annotation-symbol-btn.tag-latching { background: #20c997; }
.annotation-symbol-btn.tag-elongation { background: #f59f00; }
.annotation-symbol-btn.tag-microPause,
.annotation-symbol-btn.tag-shortPause,
.annotation-symbol-btn.tag-mediumPause,
.annotation-symbol-btn.tag-longPause,
.annotation-symbol-btn.tag-timedPause { background: #868e96; }
.annotation-symbol-btn.tag-prosody { background: #7950f2; }
.annotation-symbol-btn.tag-laughter { background: #e64980; }
.annotation-symbol-btn.tag-nonverbal { background: #51cf66; }
.annotation-symbol-btn.tag-breathing,
.annotation-symbol-btn.tag-cutoff { background: #15aabf; }
.annotation-symbol-btn.tag-glottalStop { background: #e64980; }
.annotation-symbol-btn.tag-uncertain { background: #f08c00; }
.annotation-symbol-btn.tag-unknown { background: #495057; }

@media (max-width: 1240px) {
  .app-bar {
    padding: 0 12px;
  }

  .header-right {
    gap: 6px;
  }

  .session-stats {
    display: none;
  }

  .history-toggle-btn,
  .upload-json-btn,
  .upload-audio-btn,
  .ai-generate-btn,
  .undo-json-btn,
  .draft-json-btn,
  .commit-json-btn,
  .export-json-btn {
    padding-right: 10px;
    padding-left: 10px;
  }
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
