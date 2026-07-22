<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'

type Project = Awaited<ReturnType<Window['annotationDesktop']['listProjects']>>[number]
type ApiKey = Awaited<ReturnType<Window['annotationDesktop']['listApiKeys']>>[number]
type ApiKeyProvider = ApiKey['provider']
type JsonHistoryItem = { id: string; projectName: string; filename: string; createdAt: string; type: 'draft' | 'commit' }
type ThemePreference = 'light' | 'dark' | 'system'
type FontSizePreference = 'small' | 'default' | 'large'

const emit = defineEmits<{ back: []; openProject: [id: string] }>()
const projects = ref<Project[]>([])
const keys = ref<ApiKey[]>([])
const storageLocation = ref('')
const storageError = ref('')
const keyName = ref('')
const keyValue = ref('')
const keyProvider = ref<ApiKeyProvider>('volcengine-asr')
const revealed = ref<Record<string, string>>({})
const message = ref('')
const deletingProjectIds = ref<Set<string>>(new Set())
const showKeyForm = ref(false)
const showAllProjects = ref(false)
const showAllJsonHistory = ref(false)
const showAllKeys = ref(false)
const themePreference = ref<ThemePreference>('system')
const fontSizePreference = ref<FontSizePreference>('default')
const initialProjectCount = 2
const visibleProjects = computed(() => showAllProjects.value ? projects.value : projects.value.slice(0, initialProjectCount))
const hiddenProjectCount = computed(() => Math.max(projects.value.length - initialProjectCount, 0))
const jsonHistory = computed<JsonHistoryItem[]>(() => projects.value.flatMap(project => project.artifacts
  .filter(artifact => artifact.type === 'draft' || artifact.type === 'commit')
  .map(artifact => ({ ...artifact, projectName: project.name, type: artifact.type as JsonHistoryItem['type'] })))
  .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()))
const visibleJsonHistory = computed(() => showAllJsonHistory.value ? jsonHistory.value : jsonHistory.value.slice(0, initialProjectCount))
const hiddenJsonHistoryCount = computed(() => Math.max(jsonHistory.value.length - initialProjectCount, 0))
const visibleKeys = computed(() => showAllKeys.value ? keys.value : keys.value.slice(0, initialProjectCount))
const hiddenKeyCount = computed(() => Math.max(keys.value.length - initialProjectCount, 0))
const providerLabels: Record<ApiKeyProvider, string> = {
  'volcengine-asr': '火山引擎 ASR',
  generic: '通用 / 未指定',
}
const fontSizeValues: Record<FontSizePreference, string> = { small: '14px', default: '15px', large: '17px' }
const systemThemeQuery = window.matchMedia('(prefers-color-scheme: dark)')

function applyAppearance() {
  const resolvedTheme = themePreference.value === 'system'
    ? (systemThemeQuery.matches ? 'dark' : 'light')
    : themePreference.value
  document.documentElement.dataset.theme = resolvedTheme
  document.documentElement.style.setProperty('--app-font-size', fontSizeValues[fontSizePreference.value])
  localStorage.setItem('annotation-tool:theme-preference', themePreference.value)
  localStorage.setItem('annotation-tool:font-size-preference', fontSizePreference.value)
}

function restoreAppearance() {
  const storedTheme = localStorage.getItem('annotation-tool:theme-preference')
  const storedFontSize = localStorage.getItem('annotation-tool:font-size-preference')
  if (storedTheme === 'light' || storedTheme === 'dark' || storedTheme === 'system') themePreference.value = storedTheme
  if (storedFontSize === 'small' || storedFontSize === 'default' || storedFontSize === 'large') fontSizePreference.value = storedFontSize
  applyAppearance()
}

function handleSystemThemeChange() {
  if (themePreference.value === 'system') applyAppearance()
}

async function refresh() {
  if (!window.annotationDesktop) {
    storageError.value = '当前处于浏览器模式，无法读取本地存储。请使用 npm run dev 启动 Electron 桌面版。'
    return
  }
  try {
    ;[projects.value, keys.value, storageLocation.value] = await Promise.all([
      window.annotationDesktop.listProjects(), window.annotationDesktop.listApiKeys(), window.annotationDesktop.getStorageLocation(),
    ])
  } catch (error) {
    storageError.value = error instanceof Error ? `读取本地存储失败：${error.message}` : '读取本地存储失败。'
  }
}
async function changeStorage() {
  message.value = '正在迁移项目数据，请勿关闭应用…'
  try {
    const selected = await window.annotationDesktop.pickStorageLocation()
    if (selected) {
      storageLocation.value = selected
      message.value = '存储位置已更改，项目数据迁移完成'
      await refresh()
    } else {
      message.value = ''
    }
  } catch (error) {
    message.value = error instanceof Error ? `迁移失败：${error.message}` : '迁移失败，原存储位置未改变'
  }
}

const statusText: Record<Project['status'], string> = {
  waiting_audio: '等待音频',
  waiting_json: '等待 JSON',
  downloading: '正在下载',
  processing: '正在处理',
  ready: '可打开',
  failed: '处理失败',
}
async function removeProject(project: Project) {
  if (deletingProjectIds.value.has(project.id)) return
  if (!window.confirm(`确定彻底删除历史记录「${project.name}」吗？项目中的音频、JSON、草稿和导出文件都会被永久删除，且无法恢复。`)) return
  deletingProjectIds.value = new Set(deletingProjectIds.value).add(project.id)
  try {
    const result = await window.annotationDesktop.removeProject(project.id)
    projects.value = result.projects
    message.value = result.success ? '历史记录及其本地文件已彻底删除' : `删除失败：${result.error}`
  } catch (error) {
    message.value = error instanceof Error ? `删除失败：${error.message}` : '删除失败，请重试'
    await refresh()
  } finally {
    const next = new Set(deletingProjectIds.value)
    next.delete(project.id)
    deletingProjectIds.value = next
  }
}
async function addKey() {
  try {
    keys.value = await window.annotationDesktop.addApiKey(keyName.value, keyValue.value, keyProvider.value)
    keyName.value = ''; keyValue.value = ''; message.value = 'API Key 已保存'
  } catch (error) { message.value = error instanceof Error ? error.message : '保存失败' }
}
async function openVolcengineApiKeyConsole() {
  try {
    await window.annotationDesktop.openVolcengineApiKeyConsole()
  } catch (error) {
    message.value = error instanceof Error ? `无法打开火山引擎控制台：${error.message}` : '无法打开火山引擎控制台'
  }
}
async function updateProvider(id: string, event: Event) {
  const target = event.target
  if (!(target instanceof HTMLSelectElement)) return
  keys.value = await window.annotationDesktop.updateApiKeyProvider(id, target.value as ApiKeyProvider)
  message.value = 'API Key 厂商已更新'
}
async function activate(id: string) {
  try {
    keys.value = await window.annotationDesktop.activateApiKey(id)
    message.value = 'API Key 已启用'
  } catch (error) {
    message.value = error instanceof Error ? `启用失败：${error.message}` : '启用失败，请重试'
  }
}
async function removeKey(key: ApiKey) {
  if (!window.confirm(`确定删除 API Key「${key.name}」吗？此操作无法恢复。`)) return
  try {
    keys.value = await window.annotationDesktop.removeApiKey(key.id)
    delete revealed.value[key.id]
    message.value = 'API Key 已删除'
  } catch (error) {
    message.value = error instanceof Error ? `删除失败：${error.message}` : '删除失败，请重试'
  }
}
async function toggleReveal(id: string) {
  if (revealed.value[id]) { delete revealed.value[id]; return }
  revealed.value[id] = await window.annotationDesktop.revealApiKey(id)
}
onMounted(() => {
  restoreAppearance()
  systemThemeQuery.addEventListener('change', handleSystemThemeChange)
  void refresh()
})
onBeforeUnmount(() => systemThemeQuery.removeEventListener('change', handleSystemThemeChange))
</script>

<template>
  <main class="profile-page">
    <button class="profile-back" type="button" @click="emit('back')"><span aria-hidden="true">←</span>返回标注工作台</button>
    <div class="profile-content">
    <header class="profile-header"><div><span>AnnotationTool</span><h1>个人中心</h1><p>本机项目、标注记录与 API Key 设置</p></div></header>
    <p v-if="message" class="message">{{ message }}</p>
    <section class="storage"><div><h2>本地存储位置</h2><code v-if="storageLocation">{{ storageLocation }}</code><p v-else class="storage-status">{{ storageError || '正在读取…' }}</p></div><button type="button" :disabled="Boolean(storageError)" @click="changeStorage">更改位置</button></section>
    <section class="appearance-settings">
      <div><h2>外观</h2><p class="appearance-description">主题和字体大小会应用到整个应用，并保存在本机。</p></div>
      <div class="appearance-controls">
        <label>应用主题<select v-model="themePreference" @change="applyAppearance"><option value="light">浅色</option><option value="dark">深色</option><option value="system">跟随系统</option></select></label>
        <label>默认字体大小<select v-model="fontSizePreference" @change="applyAppearance"><option value="small">小</option><option value="default">默认</option><option value="large">大</option></select></label>
      </div>
    </section>
    <section>
      <div class="section-heading"><div><h2>项目历史</h2><p v-if="projects.length > initialProjectCount && !showAllProjects" class="history-summary">本地上传与 LLM 生成项目统一显示；最近 {{ initialProjectCount }} 个项目之外还有 {{ hiddenProjectCount }} 个项目已收起</p></div><button v-if="projects.length > initialProjectCount" class="history-toggle" type="button" :aria-expanded="showAllProjects" @click="showAllProjects = !showAllProjects">{{ showAllProjects ? '收起历史项目' : '查看所有项目' }}</button></div>
        <div v-if="projects.length" class="project-history">
          <div class="record-grid"><article v-for="project in visibleProjects" :key="project.id"><div class="record-title"><strong>{{ project.name }}</strong><span class="project-origin" :class="`origin-${project.sourceType}`">{{ project.sourceType === 'url' ? 'LLM 生成' : '本地上传' }}</span><span class="project-status" :class="`status-${project.status}`">{{ statusText[project.status] }}</span></div><span>{{ project.jsonFilename || '尚未生成 JSON' }}</span><span>{{ project.audioFilename || '尚未上传音频' }}</span><span v-if="project.error" class="project-error">{{ project.error }}</span><time>{{ new Date(project.updatedAt).toLocaleString() }}</time><div class="record-actions"><button v-if="project.status === 'ready'" type="button" @click="emit('openProject', project.id)">打开项目</button><button class="delete-project-btn" type="button" :disabled="deletingProjectIds.has(project.id)" @click="removeProject(project)">{{ deletingProjectIds.has(project.id) ? '正在删除…' : '删除记录' }}</button></div></article></div>
        <div v-if="hiddenProjectCount && !showAllProjects" class="history-fade" aria-hidden="true"><span>还有 {{ hiddenProjectCount }} 个历史项目</span><i></i><i></i></div>
      </div>
      <p v-else class="empty">暂未保存项目。本地上传或 LLM 生成完成后会显示在这里。</p>
    </section>
    <section>
      <div class="section-heading"><div><h2>JSON 修改历史</h2><p v-if="hiddenJsonHistoryCount && !showAllJsonHistory" class="history-summary">显示最近 {{ initialProjectCount }} 条，另有 {{ hiddenJsonHistoryCount }} 条修改记录已收起</p></div><button v-if="hiddenJsonHistoryCount" class="history-toggle" type="button" :aria-expanded="showAllJsonHistory" @click="showAllJsonHistory = !showAllJsonHistory">{{ showAllJsonHistory ? '收起修改记录' : '查看所有记录' }}</button></div>
      <div v-if="jsonHistory.length" class="json-history-list"><article v-for="item in visibleJsonHistory" :key="item.id"><div><strong>{{ item.filename }}</strong><span>{{ item.projectName }}</span></div><span class="history-type" :class="`history-type-${item.type}`">{{ item.type === 'draft' ? '草稿' : '已提交' }}</span><time>{{ new Date(item.createdAt).toLocaleString() }}</time></article></div>
      <div v-if="hiddenJsonHistoryCount && !showAllJsonHistory" class="history-fade history-fade-compact" aria-hidden="true"><span>还有 {{ hiddenJsonHistoryCount }} 条修改记录</span><i></i><i></i></div>
      <p v-else-if="!jsonHistory.length" class="empty">保存草稿和提交修改后会在这里保留版本记录。</p>
    </section>
    <section class="history-columns"><div><h2>已导出的 JSON</h2><p class="empty">导出完成的 JSON 会在这里保留记录。</p></div></section>
    <section>
      <div class="section-heading"><div><h2>API Key 管理</h2><p v-if="hiddenKeyCount && !showAllKeys" class="history-summary">显示最近 {{ initialProjectCount }} 个，另有 {{ hiddenKeyCount }} 个 API Key 已收起</p></div><button v-if="hiddenKeyCount" class="history-toggle" type="button" :aria-expanded="showAllKeys" @click="showAllKeys = !showAllKeys">{{ showAllKeys ? '收起 API Key' : '查看所有 API Key' }}</button></div>
      <p class="api-key-help">使用火山引擎 ASR 前，请在 <button class="external-link" type="button" @click="openVolcengineApiKeyConsole">火山引擎 API Key 管理</button> 创建或复制 API Key。</p>
      <form class="key-form" @submit.prevent="addKey">
        <select v-model="keyProvider" aria-label="API Key 厂商"><option value="volcengine-asr">火山引擎 ASR</option><option value="generic">通用 / 未指定</option></select>
        <input v-model="keyName" required placeholder="名称，例如火山 ASR 主 Key">
        <input v-model="keyValue" required type="password" placeholder="粘贴 API Key">
        <button type="submit">保存 API Key</button>
      </form>
      <div v-if="keys.length" class="key-list">
        <article v-for="key in visibleKeys" :key="key.id">
          <div><strong>{{ key.name }}</strong><span class="key-provider">{{ providerLabels[key.provider] }}</span><small v-if="key.model">{{ key.model }}</small><code>{{ revealed[key.id] || key.maskedKey }}</code></div>
          <select class="key-provider-select" :value="key.provider" aria-label="更改 API Key 厂商" @change="updateProvider(key.id, $event)"><option value="volcengine-asr">火山引擎 ASR</option><option value="generic">通用 / 未指定</option></select>
          <button type="button" @click="toggleReveal(key.id)">{{ revealed[key.id] ? '隐藏' : '显示' }}</button>
          <button type="button" :disabled="key.active" @click="activate(key.id)">{{ key.active ? '当前启用' : '设为启用' }}</button>
          <button class="delete-key-btn" type="button" @click="removeKey(key)">删除</button>
        </article>
      </div>
      <div v-if="hiddenKeyCount && !showAllKeys" class="history-fade history-fade-compact" aria-hidden="true"><span>还有 {{ hiddenKeyCount }} 个 API Key</span><i></i><i></i></div><p v-else-if="!keys.length" class="empty">尚未添加 API Key。</p>
    </section>
    <section class="key-adder">
      <button v-if="!showKeyForm" class="add-key-btn" type="button" @click="showKeyForm = true">＋ 添加新的 API Key</button>
      <form v-else class="key-form" @submit.prevent="addKey">
        <select v-model="keyProvider" aria-label="API Key 厂商"><option value="volcengine-asr">火山引擎 ASR</option><option value="generic">通用 / 未指定</option></select>
        <input v-model="keyName" required placeholder="名称，例如火山 ASR 主 Key">
        <input v-model="keyValue" required type="password" placeholder="粘贴 API Key">
        <button type="submit">保存</button>
        <button class="cancel-btn" type="button" @click="showKeyForm = false">取消</button>
      </form>
    </section>
    </div>
  </main>
</template>

<style scoped>
.profile-page{min-height:100dvh;background:#f4ede2;color:#1d2430;padding:32px max(24px,calc((100vw - 1120px)/2));}.profile-header,.storage{display:flex;justify-content:space-between;gap:24px;align-items:center}.profile-header{margin-bottom:28px}.profile-header span{font-weight:800;color:#2f7fd3}.profile-header h1{margin:4px 0;font-size:30px}.profile-header p{margin:0;color:#737b8a}.profile-page section{margin:18px 0;border:1px solid #e3d9c9;border-radius:14px;background:#fff;padding:18px}.profile-page h2{margin:0 0 14px;font-size:16px}.profile-page button{border:0;border-radius:8px;background:#2f7fd3;color:white;cursor:pointer;padding:9px 13px;font-weight:700}.storage code,.key-list code{display:block;margin-top:5px;color:#657083;word-break:break-all}.record-grid,.history-columns{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}.record-grid article,.key-list article{display:grid;gap:5px;border-radius:9px;background:#faf5ec;padding:12px}.record-grid span,time,.empty{color:#737b8a;font-size:13px}.key-form{display:grid;grid-template-columns:1fr 1.5fr auto;gap:8px}.key-form input{border:1px solid #d7cdbd;border-radius:8px;padding:10px}.key-list{display:grid;gap:8px;margin-top:14px}.key-list article{grid-template-columns:1fr auto auto;align-items:center}.key-list button:disabled{background:#8d96a6;cursor:default}.message{background:#edf8f1;color:#167044;padding:9px 12px;border-radius:8px}@media(max-width:720px){.profile-page{padding:20px}.profile-header,.storage{align-items:flex-start;flex-direction:column}.record-grid,.history-columns,.key-form{grid-template-columns:1fr}.key-list article{grid-template-columns:1fr}}
.profile-page{min-height:100dvh;background:#f4ede2;color:#1d2430;padding:32px max(24px,calc((100vw - 1120px)/2));}.profile-header,.storage{display:flex;justify-content:space-between;gap:24px;align-items:center}.profile-header{margin-bottom:28px}.profile-header span{font-weight:800;color:#2f7fd3}.profile-header h1{margin:4px 0;font-size:30px}.profile-header p{margin:0;color:#737b8a}.profile-page section{margin:18px 0;border:1px solid #e3d9c9;border-radius:14px;background:#fff;padding:18px}.profile-page h2{margin:0 0 14px;font-size:16px}.profile-page button{border:0;border-radius:8px;background:#2f7fd3;color:white;cursor:pointer;padding:9px 13px;font-weight:700}.profile-page button:disabled{cursor:not-allowed;opacity:.55}.storage code,.key-list code{display:block;margin-top:5px;color:#657083;word-break:break-all}.storage-status{margin:5px 0 0;color:#b85c00;font-size:13px}.record-grid,.history-columns{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}.record-grid article,.key-list article{display:grid;gap:5px;border-radius:9px;background:#faf5ec;padding:12px}.record-grid span,time,.empty{color:#737b8a;font-size:13px}.key-form{display:grid;grid-template-columns:1fr 1.5fr auto auto;gap:8px}.key-form input{border:1px solid #d7cdbd;border-radius:8px;padding:10px}.key-list{display:grid;gap:8px;margin-top:14px}.key-list article{grid-template-columns:1fr auto auto;align-items:center}.add-key-btn{width:100%;border:1px dashed #9fc5f1!important;background:#f4f8fc!important;color:#2f7fd3!important;font-size:15px}.profile-page section:has(+.key-adder){margin-bottom:0;border-bottom-left-radius:0;border-bottom-right-radius:0}.key-adder{margin-top:0!important;border-top:0!important;border-top-left-radius:0!important;border-top-right-radius:0!important;padding:18px!important}.cancel-btn{background:#8d96a6!important}.message{background:#edf8f1;color:#167044;padding:9px 12px;border-radius:8px}@media(max-width:720px){.profile-page{padding:20px}.profile-header,.storage{align-items:flex-start;flex-direction:column}.record-grid,.history-columns,.key-form{grid-template-columns:1fr}.key-list article{grid-template-columns:1fr}}
.record-title{display:flex;align-items:center;justify-content:space-between;gap:8px}.project-status{border-radius:999px;background:#e8eef5;color:#45576b!important;padding:3px 7px;font-size:11px!important;font-weight:700}.project-status.status-ready{background:#e4f4eb;color:#167044!important}.project-status.status-failed{background:#fbe9e7;color:#a33a2b!important}.project-status.status-downloading,.project-status.status-processing{background:#e8f1fc;color:#245f9d!important}.project-error{color:#a33a2b!important}.record-grid article>button{justify-self:start;margin-top:4px}.record-grid article>button:active{transform:translateY(1px)}.section-heading{display:flex;align-items:start;justify-content:space-between;gap:16px}.section-heading h2{margin-bottom:4px}.history-summary{margin:0;color:#737b8a;font-size:13px}.history-toggle{flex:none;background:#eef5fd!important;color:#2467b1!important;border:1px solid #bdd7f3!important}.project-history{position:relative}.history-fade{display:grid;grid-template-columns:auto 1fr 1fr;align-items:center;gap:10px;height:38px;margin-top:-5px;padding:13px 12px 0;overflow:hidden;background:linear-gradient(180deg,rgba(255,255,255,0),#fff 72%);color:#737b8a;font-size:13px}.history-fade i{height:30px;border-radius:8px;background:linear-gradient(90deg,#faf5ec,#f2e9dd);opacity:.72}.history-fade-compact{margin-top:6px}.json-history-list{display:grid;gap:8px;margin-top:14px}.json-history-list article{display:grid;grid-template-columns:1fr auto;gap:4px 12px;align-items:center;border-radius:9px;background:#faf5ec;padding:12px}.json-history-list article>div{display:grid;gap:4px}.json-history-list article span:not(.history-type){color:#737b8a;font-size:13px}.json-history-list time{grid-column:1/-1}.history-type{border-radius:999px;background:#e8f1fc;color:#245f9d;padding:3px 7px;font-size:11px;font-weight:700}.history-type-commit{background:#e4f4eb;color:#167044}@media(max-width:720px){.section-heading{align-items:flex-start;flex-direction:column}.history-toggle{width:100%}}
.profile-page{position:relative;padding:18px 0 28px;background:var(--app-background);color:var(--app-text)}.profile-content{width:min(1060px,calc(100vw - 96px));margin:0 auto;padding-top:46px}.profile-back{position:absolute;top:18px;left:24px;display:inline-flex;align-items:center;gap:6px;background:#eef5fd!important;color:#2467b1!important;border:1px solid #bdd7f3!important;font-size:13px!important;padding:7px 10px!important}.profile-back span{font-size:17px;line-height:1}.profile-header{margin-bottom:20px}.profile-header h1{font-size:26px}.profile-header p{font-size:14px}.profile-page section{margin:14px 0;padding:15px;border-color:var(--app-border);background:var(--app-surface)}.profile-page h2{margin-bottom:10px;font-size:15px}.profile-page button{padding:8px 11px;font-size:13px}.record-grid,.history-columns{gap:8px}.record-grid article,.key-list article,.json-history-list article{gap:4px;padding:10px;background:color-mix(in srgb,var(--app-surface) 92%,var(--app-background))}.record-grid span,time,.empty,.history-summary,.appearance-description{font-size:12px;color:var(--app-muted)}.record-grid article>button{margin-top:2px}.key-form{gap:7px}.key-form input,.key-form select,.appearance-controls select{border:1px solid var(--app-border);border-radius:8px;padding:8px;background:var(--app-surface);color:var(--app-text);font-size:13px}.key-list{gap:7px;margin-top:10px}.json-history-list{gap:7px;margin-top:10px}.json-history-list article{gap:3px 10px;padding:10px}.history-fade{height:34px;padding-top:10px;background:linear-gradient(180deg,color-mix(in srgb,var(--app-surface) 0%,transparent),var(--app-surface) 72%)}.history-fade i{height:26px}.history-toggle{font-size:12px!important}.appearance-settings{display:flex;align-items:center;justify-content:space-between;gap:20px}.appearance-description{margin:0}.appearance-controls{display:flex;gap:12px}.appearance-controls label{display:grid;gap:5px;color:var(--app-muted);font-size:12px;font-weight:700}.appearance-controls select{min-width:112px}@media(max-width:720px){.profile-page{padding:16px 0 24px}.profile-back{top:12px;left:16px}.profile-content{width:calc(100vw - 40px);margin:0 auto;padding-top:42px}.appearance-settings,.appearance-controls{align-items:stretch;flex-direction:column}.appearance-controls select{width:100%}}
.api-key-help{margin:-2px 0 12px;color:#657083;font-size:13px}.external-link{display:inline!important;padding:0!important;border:0!important;border-radius:0!important;background:transparent!important;color:#2467b1!important;font:inherit!important;font-weight:700!important;text-decoration:underline;cursor:pointer}.external-link::after{content:' ↗';text-decoration:none}.key-form{grid-template-columns:minmax(150px,.8fr) 1fr 1.5fr auto auto}.key-form select,.key-provider-select{border:1px solid #d7cdbd;border-radius:8px;background:#fff;color:#1d2430;padding:8px;font-size:13px}.key-list article{grid-template-columns:minmax(0,1fr) auto auto auto auto}.key-list article>div{min-width:0}.key-provider{display:inline-block;margin-left:8px;color:#2467b1;font-size:11px;font-weight:700}.key-list small{display:block;margin-top:3px;color:#737b8a;font-size:11px}.delete-key-btn,.delete-project-btn{background:#b8463b!important}.record-actions{display:flex;gap:7px;justify-self:start;margin-top:4px}@media(max-width:720px){.key-form,.key-list article{grid-template-columns:1fr}.key-provider-select{width:100%}.record-actions{width:100%}.record-actions button{flex:1}}
.project-origin{margin-left:auto;border-radius:999px;background:#f1eadf;color:#74562e!important;padding:3px 7px;font-size:11px!important;font-weight:700}.project-origin.origin-url{background:#eee9fb;color:#6642a5!important}.record-title .project-status{margin-left:0}
</style>
