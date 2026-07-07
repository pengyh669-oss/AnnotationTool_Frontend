<script setup lang="ts">
import { computed, ref } from 'vue'
import { uploadFiles } from '@/services/uploadApi'
import type { UploadResult } from '@/services/uploadApi'

type UploadedPayload = NonNullable<UploadResult['data']>

const emit = defineEmits<{
  jsonUploaded: [payload: UploadedPayload]
  audioUploaded: [payload: UploadedPayload]
}>()

const props = withDefaults(defineProps<{
  showSelectButton?: boolean
}>(), {
  showSelectButton: true,
})

type LocalFileItem = {
  id: string
  file: File
  name: string
  path: string
  selected: boolean
}

const fileItems = ref<LocalFileItem[]>([])
const uploading = ref(false)
const uploadingKind = ref<'json' | 'audio' | null>(null)
const uploadProgress = ref(0)
const uploadError = ref<string | null>(null)
const uploadSuccess = ref(false)
const uploadSuccessMessage = ref('')
const uploadedFilenames = ref<string[]>([])

const selectedItems = computed(() => fileItems.value.filter(item => item.selected))
const selectedJsonItems = computed(() => selectedItems.value.filter(item => isJsonFile(item.file)))
const selectedAudioItems = computed(() => selectedItems.value.filter(item => isAudioFile(item.file)))
const selectedUnsupportedItems = computed(() => selectedItems.value.filter(item => !isJsonFile(item.file) && !isAudioFile(item.file)))
const canUploadJson = computed(() => selectedJsonItems.value.length === 1 && !uploading.value)
const canUploadAudio = computed(() => selectedAudioItems.value.length === 1 && !uploading.value)
const allSelected = computed(() => fileItems.value.length > 0 && selectedItems.value.length === fileItems.value.length)
const selectedTotalSize = computed(() => selectedItems.value.reduce((total, item) => total + item.file.size, 0))
const uploadRequirementMessage = computed(() => {
  if (fileItems.value.length === 0 || uploading.value) return ''
  if (selectedJsonItems.value.length === 0 && selectedAudioItems.value.length === 0) return '请分别选择 JSON 文件和对应音频文件'
  if (selectedJsonItems.value.length === 0) return '还需要选择 1 个 JSON 文件；音频可先单独上传'
  if (selectedAudioItems.value.length === 0) return '还需要选择 1 个音频文件；JSON 可先单独上传'
  if (selectedJsonItems.value.length > 1) return '一次只能上传 1 个 JSON 文件'
  if (selectedAudioItems.value.length > 1) return '一次只能上传 1 个音频文件'
  if (selectedUnsupportedItems.value.length > 0) return '仅支持上传 JSON 和音频文件'
  return ''
})

function createFileInput(accept = '.json,.wav,.mp3,.m4a,.aac,.ogg,.flac,.webm,audio/*', multiple = true) {
  const input = document.createElement('input')
  input.type = 'file'
  input.multiple = multiple
  input.accept = accept
  input.style.display = 'none'

  return input
}

function createLocalFileItems(files: File[]) {
  return files.map((file, index) => {
    const path = file.webkitRelativePath || file.name

    return {
      id: `${path}-${file.size}-${file.lastModified}-${index}`,
      file,
      name: file.name,
      path,
      selected: true,
    }
  })
}

function applySelectedFiles(files: File[], replaceKind: 'json' | 'audio' | 'all' = 'all') {
  const nextItems = createLocalFileItems(files)

  if (replaceKind === 'json') {
    fileItems.value = [
      ...fileItems.value.filter(item => !isJsonFile(item.file)),
      ...nextItems,
    ]
  } else if (replaceKind === 'audio') {
    fileItems.value = [
      ...fileItems.value.filter(item => !isAudioFile(item.file)),
      ...nextItems,
    ]
  } else {
    fileItems.value = nextItems
  }

  uploadError.value = null
  uploadSuccess.value = false
  uploadSuccessMessage.value = ''
  uploadedFilenames.value = []
  uploadProgress.value = 0
}

function openFilePicker(accept?: string, multiple = true, replaceKind: 'json' | 'audio' | 'all' = 'all') {
  const input = createFileInput(accept, multiple)
  document.body.appendChild(input)

  const removeInput = () => {
    if (input.parentNode) {
      document.body.removeChild(input)
    }
  }

  input.addEventListener('change', () => {
    if (input.files && input.files.length > 0) {
      applySelectedFiles(Array.from(input.files), replaceKind)
    }

    removeInput()
  })

  input.addEventListener('cancel', removeInput)
  window.addEventListener('focus', () => window.setTimeout(removeInput, 1000), { once: true })

  input.click()
}

function handleFolderSelect() {
  openFilePicker()
}

function handleJsonSelect() {
  openFilePicker('.json,application/json', false, 'json')
}

function handleAudioSelect() {
  openFilePicker('.wav,.mp3,.m4a,.aac,.ogg,.flac,.webm,audio/*', false, 'audio')
}

defineExpose({
  openFilePicker,
  handleJsonSelect,
  handleAudioSelect,
})

function toggleSelectAll() {
  const nextValue = !allSelected.value
  fileItems.value = fileItems.value.map(item => ({
    ...item,
    selected: nextValue,
  }))
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function isJsonFile(file: File): boolean {
  return file.name.toLowerCase().endsWith('.json')
}

function isAudioFile(file: File): boolean {
  return file.type.startsWith('audio/') || /\.(wav|mp3|m4a|aac|ogg|flac|webm)$/i.test(file.name)
}

function getFileIcon(file: File): string {
  if (isAudioFile(file)) return '♪'
  if (isJsonFile(file)) return '{}'
  return '文件'
}

async function uploadSelectedJson() {
  const item = selectedJsonItems.value[0]
  if (!item || selectedJsonItems.value.length !== 1) {
    uploadError.value = '请选择 1 个 JSON 文件'
    return
  }

  uploading.value = true
  uploadingKind.value = 'json'
  uploadProgress.value = 0
  uploadError.value = null
  uploadSuccess.value = false
  uploadSuccessMessage.value = ''

  try {
    const result = await uploadFiles(
      [item.file],
      percent => {
        uploadProgress.value = percent
      },
      'json',
    )

    if (result.success && result.data?.jsonFile) {
      uploadedFilenames.value = result.data.files
      uploadSuccess.value = true
      uploadSuccessMessage.value = `JSON 已上传：${result.data.jsonFile}`
      uploadProgress.value = 100
      emit('jsonUploaded', result.data)
    } else {
      uploadError.value = result.error || '上传失败，请重试'
    }
  } catch (err: unknown) {
    uploadError.value = err instanceof Error ? err.message : '网络错误，请检查服务是否运行'
  } finally {
    uploading.value = false
    uploadingKind.value = null
  }
}

async function uploadSelectedAudio() {
  const item = selectedAudioItems.value[0]
  if (!item || selectedAudioItems.value.length !== 1) {
    uploadError.value = '请选择 1 个音频文件'
    return
  }

  uploading.value = true
  uploadingKind.value = 'audio'
  uploadProgress.value = 0
  uploadError.value = null
  uploadSuccess.value = false
  uploadSuccessMessage.value = ''

  try {
    const result = await uploadFiles(
      [item.file],
      percent => {
        uploadProgress.value = percent
      },
      'audio',
    )

    if (result.success && result.data?.audioFile) {
      uploadedFilenames.value = result.data.files
      uploadSuccess.value = true
      uploadSuccessMessage.value = `音频已上传：${result.data.audioFile}`
      uploadProgress.value = 100
      emit('audioUploaded', result.data)
    } else {
      uploadError.value = result.error || '上传失败，请重试'
    }
  } catch (err: unknown) {
    uploadError.value = err instanceof Error ? err.message : '网络错误，请检查服务是否运行'
  } finally {
    uploading.value = false
    uploadingKind.value = null
  }
}

function handleReset() {
  fileItems.value = []
  uploadError.value = null
  uploadSuccess.value = false
  uploadSuccessMessage.value = ''
  uploadedFilenames.value = []
  uploadProgress.value = 0
}
</script>

<template>
  <div class="file-uploader">
    <div class="upload-actions">
      <button
        v-if="props.showSelectButton"
        class="btn btn-select"
        :disabled="uploading"
        type="button"
        @click="handleFolderSelect"
      >
        <span class="btn-icon">📁</span>
        打开文件夹
      </button>

      <button
        class="btn btn-json"
        :disabled="uploading"
        type="button"
        @click="handleJsonSelect"
      >
        <span class="btn-icon">{}</span>
        选择 JSON
      </button>

      <button
        class="btn btn-audio"
        :disabled="uploading"
        type="button"
        @click="handleAudioSelect"
      >
        <span class="btn-icon">♪</span>
        选择音频
      </button>

      <button
        v-if="selectedJsonItems.length > 0"
        class="btn btn-upload"
        :disabled="!canUploadJson"
        type="button"
        @click="uploadSelectedJson"
      >
        上传 JSON
      </button>

      <button
        v-if="selectedAudioItems.length > 0"
        class="btn btn-upload"
        :disabled="!canUploadAudio"
        type="button"
        @click="uploadSelectedAudio"
      >
        上传音频
      </button>

      <button
        v-if="fileItems.length > 0 && !uploading"
        class="btn btn-reset"
        type="button"
        @click="handleReset"
      >
        清除
      </button>
    </div>

    <div v-if="fileItems.length > 0" class="selection-summary">
      <span>
        已选择 {{ selectedItems.length }} / {{ fileItems.length }} 个文件，{{ formatSize(selectedTotalSize) }}
      </span>
      <button
        class="select-all-btn"
        type="button"
        :disabled="uploading"
        @click="toggleSelectAll"
      >
        {{ allSelected ? '取消全选' : '全选' }}
      </button>
    </div>

    <div v-if="uploadRequirementMessage" class="upload-hint">
      {{ uploadRequirementMessage }}
    </div>

    <div v-if="uploading" class="progress-bar">
      <div class="progress-fill" :style="{ width: uploadProgress + '%' }"></div>
      <span class="progress-text">
        {{ uploadingKind === 'audio' ? '音频' : 'JSON' }} {{ uploadProgress }}%
      </span>
    </div>

    <div v-if="uploadError" class="upload-error">
      {{ uploadError }}
    </div>

    <div v-if="uploadSuccess" class="upload-success">
      {{ uploadSuccessMessage || `已成功上传 ${uploadedFilenames.length} 个文件` }}
    </div>

    <div v-if="fileItems.length > 0 && !uploading" class="file-list">
      <ul>
        <li
          v-for="item in fileItems"
          :key="item.id"
          class="file-item"
        >
          <label class="file-check">
            <input
              v-model="item.selected"
              type="checkbox"
            >
            <span class="file-icon">{{ getFileIcon(item.file) }}</span>
            <span class="file-name" :title="item.path">{{ item.path }}</span>
          </label>
          <span class="file-size">{{ formatSize(item.file.size) }}</span>
        </li>
      </ul>
    </div>
  </div>
</template>

<style scoped>
.file-uploader {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.upload-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  border: none;
  border-radius: 8px;
  padding: 7px 14px;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  transition: background 0.15s, opacity 0.15s;
}

.btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.btn-icon {
  font-size: 14px;
}

.btn-select {
  background: #ece2d2;
  color: #1d2430;
}

.btn-json,
.btn-audio {
  background: #ece2d2;
  color: #1d2430;
}

.btn-select:hover:not(:disabled),
.btn-json:hover:not(:disabled),
.btn-audio:hover:not(:disabled) {
  background: #e3d9c9;
}

.btn-upload {
  background: #2f7fd3;
  color: #fff;
}

.btn-upload:hover:not(:disabled) {
  background: #266bb5;
}

.btn-reset {
  background: transparent;
  color: #737b8a;
}

.btn-reset:hover:not(:disabled) {
  color: #4f5b6b;
  background: #f4ede1;
}

.selection-summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  color: #4f5b6b;
  font-size: 12px;
  font-weight: 600;
}

.select-all-btn {
  flex-shrink: 0;
  border: none;
  border-radius: 6px;
  background: #f4ede1;
  color: #2f7fd3;
  cursor: pointer;
  font-size: 12px;
  font-weight: 650;
  padding: 4px 8px;
}

.select-all-btn:hover:not(:disabled) {
  background: #ece2d2;
}

.select-all-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.progress-bar {
  position: relative;
  height: 6px;
  border-radius: 3px;
  background: #ece2d2;
  overflow: hidden;
}

.progress-fill {
  height: 100%;
  border-radius: 3px;
  background: #2f7fd3;
  transition: width 0.2s ease;
}

.progress-text {
  position: absolute;
  top: 9px;
  right: 0;
  color: #4f5b6b;
  font-size: 11px;
  font-weight: 600;
}

.upload-error {
  border-radius: 6px;
  background: #fef0f0;
  color: #c0392b;
  font-size: 13px;
  font-weight: 500;
  padding: 8px 12px;
}

.upload-hint {
  border-radius: 6px;
  background: #fff8e8;
  color: #9a6500;
  font-size: 12px;
  font-weight: 600;
  padding: 8px 12px;
}

.upload-success {
  border-radius: 6px;
  background: #edf7ee;
  color: #27ae60;
  font-size: 13px;
  font-weight: 500;
  padding: 8px 12px;
}

.file-list {
  overflow: hidden;
  border: 1px solid #e3d9c9;
  border-radius: 8px;
  background: #fff;
}

.file-list ul {
  overflow-y: auto;
  max-height: 190px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.file-item {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 34px;
  padding: 6px 12px;
  font-size: 13px;
}

.file-item + .file-item {
  border-top: 1px solid #fdfbf7;
}

.file-check {
  display: flex;
  min-width: 0;
  flex: 1;
  align-items: center;
  gap: 8px;
  cursor: pointer;
}

.file-check input {
  flex-shrink: 0;
}

.file-icon {
  display: inline-flex;
  width: 24px;
  height: 20px;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  border-radius: 5px;
  background: #f4ede1;
  color: #4f5b6b;
  font-size: 11px;
  font-weight: 760;
}

.file-name {
  min-width: 0;
  overflow: hidden;
  color: #1d2430;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.file-size {
  flex-shrink: 0;
  color: #8b95a5;
  font-size: 12px;
}
</style>
