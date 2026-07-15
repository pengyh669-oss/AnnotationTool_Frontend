<script setup lang="ts">
import { onMounted, ref } from 'vue'

type Project = Awaited<ReturnType<Window['annotationDesktop']['listProjects']>>[number]
type ApiKey = { id: string; name: string; maskedKey: string; active: boolean }

const emit = defineEmits<{ back: []; openProject: [id: string] }>()
const projects = ref<Project[]>([])
const keys = ref<ApiKey[]>([])
const storageLocation = ref('')
const storageError = ref('')
const keyName = ref('')
const keyValue = ref('')
const revealed = ref<Record<string, string>>({})
const message = ref('')
const showKeyForm = ref(false)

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
async function addKey() {
  try {
    keys.value = await window.annotationDesktop.addApiKey(keyName.value, keyValue.value)
    keyName.value = ''; keyValue.value = ''; message.value = 'API Key 已保存'
  } catch (error) { message.value = error instanceof Error ? error.message : '保存失败' }
}
async function activate(id: string) { keys.value = await window.annotationDesktop.activateApiKey(id) }
async function toggleReveal(id: string) {
  if (revealed.value[id]) { delete revealed.value[id]; return }
  revealed.value[id] = await window.annotationDesktop.revealApiKey(id)
}
onMounted(() => { void refresh() })
</script>

<template>
  <main class="profile-page">
    <header class="profile-header"><div><span>AnnotationTool</span><h1>个人中心</h1><p>本机项目、标注记录与 API Key 设置</p></div><button type="button" @click="emit('back')">返回标注工作台</button></header>
    <p v-if="message" class="message">{{ message }}</p>
    <section class="storage"><div><h2>本地存储位置</h2><code v-if="storageLocation">{{ storageLocation }}</code><p v-else class="storage-status">{{ storageError || '正在读取…' }}</p></div><button type="button" :disabled="Boolean(storageError)" @click="changeStorage">更改位置</button></section>
    <section><h2>用户上传历史</h2><div v-if="projects.length" class="record-grid"><article v-for="project in projects" :key="project.id"><div class="record-title"><strong>{{ project.name }}</strong><span class="project-status" :class="`status-${project.status}`">{{ statusText[project.status] }}</span></div><span>{{ project.jsonFilename || '尚未生成 JSON' }}</span><span>{{ project.audioFilename || '尚未上传音频' }}</span><span v-if="project.error" class="project-error">{{ project.error }}</span><time>{{ new Date(project.updatedAt).toLocaleString() }}</time><button v-if="project.status === 'ready'" type="button" @click="emit('openProject', project.id)">打开项目</button></article></div><p v-else class="empty">暂未保存本地项目。上传一组 JSON 与音频后会显示在这里。</p></section>
    <section class="history-columns"><div><h2>JSON 修改历史</h2><p class="empty">保存草稿和提交修改后会在这里保留版本记录。</p></div><div><h2>已导出的 JSON</h2><p class="empty">导出完成的 JSON 会在这里保留记录。</p></div></section>
    <section><h2>API Key 管理</h2><form class="key-form" @submit.prevent="addKey"><input v-model="keyName" required placeholder="名称，例如 OpenAI 主 Key"><input v-model="keyValue" required type="password" placeholder="粘贴 API Key"><button type="submit">保存 API Key</button></form><div v-if="keys.length" class="key-list"><article v-for="key in keys" :key="key.id"><div><strong>{{ key.name }}</strong><code>{{ revealed[key.id] || key.maskedKey }}</code></div><button type="button" @click="toggleReveal(key.id)">{{ revealed[key.id] ? '隐藏' : '显示' }}</button><button type="button" :disabled="key.active" @click="activate(key.id)">{{ key.active ? '当前启用' : '设为启用' }}</button></article></div><p v-else class="empty">尚未添加 API Key。</p></section>
    <section class="key-adder">
      <button v-if="!showKeyForm" class="add-key-btn" type="button" @click="showKeyForm = true">＋ 添加新的 API Key</button>
      <form v-else class="key-form" @submit.prevent="addKey">
        <input v-model="keyName" required placeholder="名称，例如 OpenAI 主 Key">
        <input v-model="keyValue" required type="password" placeholder="粘贴 API Key">
        <button type="submit">保存</button>
        <button class="cancel-btn" type="button" @click="showKeyForm = false">取消</button>
      </form>
    </section>
  </main>
</template>

<style scoped>
.profile-page{min-height:100dvh;background:#f4ede2;color:#1d2430;padding:32px max(24px,calc((100vw - 1120px)/2));}.profile-header,.storage{display:flex;justify-content:space-between;gap:24px;align-items:center}.profile-header{margin-bottom:28px}.profile-header span{font-weight:800;color:#2f7fd3}.profile-header h1{margin:4px 0;font-size:30px}.profile-header p{margin:0;color:#737b8a}.profile-page section{margin:18px 0;border:1px solid #e3d9c9;border-radius:14px;background:#fff;padding:18px}.profile-page h2{margin:0 0 14px;font-size:16px}.profile-page button{border:0;border-radius:8px;background:#2f7fd3;color:white;cursor:pointer;padding:9px 13px;font-weight:700}.storage code,.key-list code{display:block;margin-top:5px;color:#657083;word-break:break-all}.record-grid,.history-columns{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}.record-grid article,.key-list article{display:grid;gap:5px;border-radius:9px;background:#faf5ec;padding:12px}.record-grid span,time,.empty{color:#737b8a;font-size:13px}.key-form{display:grid;grid-template-columns:1fr 1.5fr auto;gap:8px}.key-form input{border:1px solid #d7cdbd;border-radius:8px;padding:10px}.key-list{display:grid;gap:8px;margin-top:14px}.key-list article{grid-template-columns:1fr auto auto;align-items:center}.key-list button:disabled{background:#8d96a6;cursor:default}.message{background:#edf8f1;color:#167044;padding:9px 12px;border-radius:8px}@media(max-width:720px){.profile-page{padding:20px}.profile-header,.storage{align-items:flex-start;flex-direction:column}.record-grid,.history-columns,.key-form{grid-template-columns:1fr}.key-list article{grid-template-columns:1fr}}
.profile-page{min-height:100dvh;background:#f4ede2;color:#1d2430;padding:32px max(24px,calc((100vw - 1120px)/2));}.profile-header,.storage{display:flex;justify-content:space-between;gap:24px;align-items:center}.profile-header{margin-bottom:28px}.profile-header span{font-weight:800;color:#2f7fd3}.profile-header h1{margin:4px 0;font-size:30px}.profile-header p{margin:0;color:#737b8a}.profile-page section{margin:18px 0;border:1px solid #e3d9c9;border-radius:14px;background:#fff;padding:18px}.profile-page h2{margin:0 0 14px;font-size:16px}.profile-page button{border:0;border-radius:8px;background:#2f7fd3;color:white;cursor:pointer;padding:9px 13px;font-weight:700}.profile-page button:disabled{cursor:not-allowed;opacity:.55}.storage code,.key-list code{display:block;margin-top:5px;color:#657083;word-break:break-all}.storage-status{margin:5px 0 0;color:#b85c00;font-size:13px}.record-grid,.history-columns{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}.record-grid article,.key-list article{display:grid;gap:5px;border-radius:9px;background:#faf5ec;padding:12px}.record-grid span,time,.empty{color:#737b8a;font-size:13px}.key-form{display:grid;grid-template-columns:1fr 1.5fr auto auto;gap:8px}.key-form input{border:1px solid #d7cdbd;border-radius:8px;padding:10px}.key-list{display:grid;gap:8px;margin-top:14px}.key-list article{grid-template-columns:1fr auto auto;align-items:center}.add-key-btn{width:100%;border:1px dashed #9fc5f1!important;background:#f4f8fc!important;color:#2f7fd3!important;font-size:15px}.profile-page section:has(+.key-adder){margin-bottom:0;border-bottom-left-radius:0;border-bottom-right-radius:0}.key-adder{margin-top:0!important;border-top:0!important;border-top-left-radius:0!important;border-top-right-radius:0!important;padding:18px!important}.cancel-btn{background:#8d96a6!important}.message{background:#edf8f1;color:#167044;padding:9px 12px;border-radius:8px}@media(max-width:720px){.profile-page{padding:20px}.profile-header,.storage{align-items:flex-start;flex-direction:column}.record-grid,.history-columns,.key-form{grid-template-columns:1fr}.key-list article{grid-template-columns:1fr}}
.record-title{display:flex;align-items:center;justify-content:space-between;gap:8px}.project-status{border-radius:999px;background:#e8eef5;color:#45576b!important;padding:3px 7px;font-size:11px!important;font-weight:700}.project-status.status-ready{background:#e4f4eb;color:#167044!important}.project-status.status-failed{background:#fbe9e7;color:#a33a2b!important}.project-status.status-downloading,.project-status.status-processing{background:#e8f1fc;color:#245f9d!important}.project-error{color:#a33a2b!important}.record-grid article>button{justify-self:start;margin-top:4px}.record-grid article>button:active{transform:translateY(1px)}
</style>
