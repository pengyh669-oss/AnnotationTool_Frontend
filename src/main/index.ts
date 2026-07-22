import { app, BrowserWindow, dialog, ipcMain, protocol, shell } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { config as loadEnv } from 'dotenv'
import { randomUUID } from 'node:crypto'
import { ProjectStorage } from './projectStorage'
import { AsrBackend, AsrBackendError } from './asrBackend'
import { AudioPeaksService, type AudioPeaksSnapshot } from './audioPeaks'
import { createAudioFileResponse } from './audioProtocol'
import { migrateDevelopmentStorage } from './storageBootstrap'

type ApiKeyProvider = 'volcengine-asr' | 'generic'
type ApiKeyRecord = { id: string; name: string; key: string; provider: ApiKeyProvider; model?: string }
type StartupStatus = {
  phase: 'starting' | 'migrating' | 'ready'
  current: number
  total: number
  message: string
}

const VOLC_ASR_MODEL = 'volc.seedasr.auc'
const VOLCENGINE_API_KEY_URL = 'https://console.volcengine.com/speech/new/setting/apikeys?projectName=default'

const LEGACY_DEV_STORAGE_ROOT = resolve(process.cwd(), 'storage')
protocol.registerSchemesAsPrivileged([
  { scheme: 'annotation-audio', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
])
const configRoot = () => app.getPath('userData')
const defaultStorageRoot = () => app.isPackaged ? configRoot() : join(configRoot(), 'development-storage')
const configPath = () => join(configRoot(), app.isPackaged ? '.env' : '.env.development')

function ensureDirectory(path: string) {
  if (!existsSync(path)) mkdirSync(path, { recursive: true })
}

function readSettings() {
  ensureDirectory(configRoot())
  loadEnv({ path: configPath(), override: true, quiet: true })
  const storageRoot = process.env.ANNOTATION_TOOL_STORAGE_ROOT || defaultStorageRoot()
  ensureDirectory(join(storageRoot, 'projects'))
  return { storageRoot }
}

function writeSettings(values: Record<string, string | undefined>) {
  ensureDirectory(configRoot())
  const current = existsSync(configPath()) ? readFileSync(configPath(), 'utf8').split(/\r?\n/) : []
  const next = current.filter(line => !Object.keys(values).some(key => line.startsWith(`${key}=`)))
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined) next.push(`${key}=${JSON.stringify(value)}`)
  }
  writeFileSync(configPath(), `${next.filter(Boolean).join('\n')}\n`, 'utf8')
  loadEnv({ path: configPath(), override: true, quiet: true })
}

function audioToolPaths() {
  const root = app.isPackaged
    ? join(process.resourcesPath, 'ffmpeg')
    : resolve(process.cwd(), 'vendor', 'ffmpeg')
  return {
    ffmpeg: join(root, 'ffmpeg.exe'),
    ffprobe: join(root, 'ffprobe.exe'),
  }
}

const audioPeaksService = new AudioPeaksService(() => readSettings().storageRoot, audioToolPaths)
const projectStorage = new ProjectStorage(() => readSettings().storageRoot, audioPeaksService)
const asrBackend = new AsrBackend()
let mainWindow: BrowserWindow | null = null
let splashWindow: BrowserWindow | null = null
let startupStatus: StartupStatus = {
  phase: 'starting',
  current: 0,
  total: 0,
  message: '正在准备本地工作区…',
}

audioPeaksService.on('updated', (audioId: string, snapshot: AudioPeaksSnapshot) => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('projects:audio-peaks-updated', { audioId, snapshot })
  }
})

function updateStartupStatus(next: StartupStatus) {
  startupStatus = next
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('startup:status', startupStatus)
  if (splashWindow && !splashWindow.isDestroyed()) splashWindow.webContents.send('startup:status', startupStatus)
}

function revealMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return
  mainWindow.show()
  mainWindow.focus()
  if (splashWindow && !splashWindow.isDestroyed()) splashWindow.close()
  splashWindow = null
}

function normalizeProvider(provider: unknown): ApiKeyProvider {
  return provider === 'volcengine-asr' ? 'volcengine-asr' : 'generic'
}

function readApiKeys() {
  readSettings()
  try {
    const encoded = process.env.ANNOTATION_TOOL_API_KEYS_BASE64
    const legacy = process.env.ANNOTATION_TOOL_API_KEYS_JSON || '[]'
    // Older versions stored JSON inside a quoted .env value. dotenv preserves
    // its escaped quotes, so accept that legacy representation while migrating.
    const raw = encoded
      ? Buffer.from(encoded, 'base64').toString('utf8')
      : legacy.replace(/\\"/g, '"')
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.flatMap((value): ApiKeyRecord[] => {
      if (!value || typeof value !== 'object') return []
      const item = value as Partial<ApiKeyRecord>
      if (typeof item.id !== 'string' || typeof item.name !== 'string' || typeof item.key !== 'string') return []
      const provider = normalizeProvider(item.provider)
      return [{
        id: item.id,
        name: item.name,
        key: item.key,
        provider,
        model: provider === 'volcengine-asr' ? VOLC_ASR_MODEL : undefined,
      }]
    })
  } catch {
    return []
  }
}

function writeApiKeys(keys: ApiKeyRecord[]) {
  writeSettings({
    ANNOTATION_TOOL_API_KEYS_BASE64: Buffer.from(JSON.stringify(keys), 'utf8').toString('base64'),
    ANNOTATION_TOOL_API_KEYS_JSON: undefined,
  })
}

function revealKey(record: ApiKeyRecord) {
  return {
    id: record.id,
    name: record.name,
    provider: record.provider,
    model: record.model,
    maskedKey: record.key.length > 8 ? `${record.key.slice(0, 4)}${'•'.repeat(8)}${record.key.slice(-4)}` : '••••••••',
    active: process.env.ANNOTATION_TOOL_ACTIVE_KEY_ID === record.id,
  }
}

function activeVolcAsrKey() {
  const key = readApiKeys().find(item => item.id === process.env.ANNOTATION_TOOL_ACTIVE_KEY_ID)
  if (!key) throw new AsrBackendError('ASR_KEY_NOT_CONFIGURED', '请先在个人中心添加并启用火山引擎 ASR API Key')
  if (key.provider !== 'volcengine-asr') throw new AsrBackendError('ASR_KEY_PROVIDER_MISMATCH', '当前启用的 API Key 不是火山引擎 ASR 类型')
  return key.key
}

function registerIpc() {
  ipcMain.handle('startup:get-status', () => startupStatus)
  ipcMain.handle('startup:ui-ready', () => revealMainWindow())
  ipcMain.handle('keys:open-volcengine-console', () => shell.openExternal(VOLCENGINE_API_KEY_URL))
  ipcMain.handle('settings:get-storage', () => readSettings().storageRoot)
  ipcMain.handle('settings:pick-storage', async () => {
    const result = await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] })
    if (result.canceled || !result.filePaths[0]) return null
    await audioPeaksService.cancelAll()
    const previousRoot = readSettings().storageRoot
    const migratedRoot = projectStorage.migrateStorage(result.filePaths[0])
    writeSettings({ ANNOTATION_TOOL_STORAGE_ROOT: migratedRoot })
    audioPeaksService.cleanupTemporaryFiles()
    if (resolve(previousRoot) !== resolve(migratedRoot)) projectStorage.removeManagedData(previousRoot)
    return migratedRoot
  })
  ipcMain.handle('projects:list', () => projectStorage.list())
  ipcMain.handle('projects:pick-file', async (_event, kind: 'json' | 'audio') => {
    const filters = kind === 'json' ? [{ name: 'JSON', extensions: ['json'] }] : [{ name: 'Audio', extensions: ['wav', 'mp3', 'm4a', 'aac', 'ogg', 'flac', 'webm'] }]
    const result = await dialog.showOpenDialog({ properties: ['openFile'], filters })
    if (result.canceled || !result.filePaths[0]) return null
    return { path: result.filePaths[0], name: basename(result.filePaths[0]) }
  })
  ipcMain.handle('projects:stage-file', (_event, kind: 'json' | 'audio', sourcePath: string, pendingId?: string) => projectStorage.stageFile(kind, sourcePath, pendingId))
  ipcMain.handle('projects:open', (_event, id: string) => projectStorage.open(id))
  ipcMain.handle('projects:audio-peaks', async (_event, audioUrl: string) => {
    const url = new URL(audioUrl)
    if (url.protocol !== 'annotation-audio:' || url.hostname !== 'project') throw new Error('无效的项目音频地址')
    const id = url.pathname.replace(/^\//, '')
    const result = await projectStorage.audioPeaks(id)
    return { success: true, ...result }
  })
  ipcMain.handle('projects:remove', (_event, id: string) => {
    try {
      projectStorage.remove(id)
      return { success: true as const, projects: projectStorage.list() }
    } catch (error) {
      return {
        success: false as const,
        error: error instanceof Error ? error.message : '删除历史记录失败',
        projects: projectStorage.list(),
      }
    }
  })
  ipcMain.handle('projects:save-json', async (_event, id: string, type: 'draft' | 'commit' | 'export', payload?: unknown) => {
    if (type !== 'export') return projectStorage.saveJson(id, type, payload)
    const options = {
      title: '导出标注 JSON',
      defaultPath: join(app.getPath('documents'), projectStorage.suggestedExportFilename(id)),
      filters: [{ name: 'JSON 文件', extensions: ['json'] }],
      properties: ['showOverwriteConfirmation', 'createDirectory'] as Array<'showOverwriteConfirmation' | 'createDirectory'>,
    }
    const result = mainWindow && !mainWindow.isDestroyed()
      ? await dialog.showSaveDialog(mainWindow, options)
      : await dialog.showSaveDialog(options)
    if (result.canceled || !result.filePath) return { success: false as const, canceled: true as const }
    return { ...projectStorage.exportJsonAndRemove(id, result.filePath), projects: projectStorage.list() }
  })
  ipcMain.handle('projects:download-url', (_event, audioUrl: string) => projectStorage.downloadFromUrl(
    audioUrl,
    url => asrBackend.recognize(activeVolcAsrKey(), url),
  ))
  ipcMain.handle('keys:list', () => {
    return readApiKeys().map(revealKey)
  })
  ipcMain.handle('keys:add', (_event, name: string, key: string, provider: ApiKeyProvider) => {
    const safeName = name.trim()
    if (!safeName || !key.trim() || /[\r\n]/.test(key)) throw new Error('请输入有效的名称和 API Key')
    if (provider !== 'volcengine-asr' && provider !== 'generic') throw new Error('请选择有效的 API Key 厂商')
    const keys = readApiKeys()
    if (keys.some(item => item.name === safeName)) throw new Error('API Key 名称不能重复')
    keys.push({ id: randomUUID(), name: safeName, key: key.trim(), provider, model: provider === 'volcengine-asr' ? VOLC_ASR_MODEL : undefined })
    writeApiKeys(keys)
    return keys.map(revealKey)
  })
  ipcMain.handle('keys:update-provider', (_event, id: string, provider: ApiKeyProvider) => {
    if (provider !== 'volcengine-asr' && provider !== 'generic') throw new Error('请选择有效的 API Key 厂商')
    const keys = readApiKeys()
    const key = keys.find(item => item.id === id)
    if (!key) throw new Error('未找到该 API Key')
    key.provider = provider
    key.model = provider === 'volcengine-asr' ? VOLC_ASR_MODEL : undefined
    writeApiKeys(keys)
    return keys.map(revealKey)
  })
  ipcMain.handle('keys:activate', (_event, id: string) => {
    const keys = readApiKeys()
    if (!keys.some(item => item.id === id)) throw new Error('未找到该 API Key')
    writeApiKeys(keys)
    writeSettings({ ANNOTATION_TOOL_ACTIVE_KEY_ID: id })
    return keys.map(revealKey)
  })
  ipcMain.handle('keys:remove', (_event, id: string) => {
    const keys = readApiKeys()
    if (!keys.some(item => item.id === id)) throw new Error('未找到该 API Key')
    const remaining = keys.filter(item => item.id !== id)
    writeApiKeys(remaining)
    if (process.env.ANNOTATION_TOOL_ACTIVE_KEY_ID === id) {
      writeSettings({ ANNOTATION_TOOL_ACTIVE_KEY_ID: undefined })
    }
    return remaining.map(revealKey)
  })
  ipcMain.handle('keys:reveal', (_event, id: string) => {
    const keys = readApiKeys()
    const key = keys.find(item => item.id === id)
    if (!key) throw new Error('未找到该 API Key')
    return key.key
  })
}

function createWindow() {
  const window = new BrowserWindow({
    width: 1440,
    height: 960,
    minWidth: 1100,
    minHeight: 720,
    show: false,
    backgroundColor: '#0a3447',
    webPreferences: {
      preload: join(__dirname, '../preload/index.mjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  })
  mainWindow = window
  window.on('closed', () => {
    if (mainWindow === window) mainWindow = null
  })
  window.webContents.on('did-finish-load', () => window.webContents.send('startup:status', startupStatus))
  if (process.env.ELECTRON_RENDERER_URL) window.loadURL(process.env.ELECTRON_RENDERER_URL)
  else window.loadFile(join(__dirname, '../renderer/index.html'))
}

function createSplashWindow() {
  const window = new BrowserWindow({
    width: 1200,
    height: 675,
    minWidth: 800,
    minHeight: 450,
    frame: false,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    show: false,
    backgroundColor: '#0a3447',
    webPreferences: {
      preload: join(__dirname, '../preload/index.mjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  })
  splashWindow = window
  window.on('closed', () => {
    if (splashWindow === window) splashWindow = null
  })
  window.once('ready-to-show', () => window.show())
  if (process.env.ELECTRON_RENDERER_URL) {
    window.loadURL(new URL('startup.html', process.env.ELECTRON_RENDERER_URL).toString())
  } else {
    window.loadFile(join(__dirname, '../renderer/startup.html'))
  }
}

app.whenReady().then(() => {
  if (!app.isPackaged) {
    const migration = migrateDevelopmentStorage(
      LEGACY_DEV_STORAGE_ROOT,
      defaultStorageRoot(),
      join(LEGACY_DEV_STORAGE_ROOT, '.env'),
      configPath(),
    )
    if (migration.migrated) {
      console.info(`[storage] migrated ${migration.projects} projects and ${migration.files} files to AppData; skipped ${migration.skipped} inaccessible entries`)
    }
  }
  readSettings()
  audioPeaksService.cleanupTemporaryFiles()
  protocol.handle('annotation-audio', request => {
    try {
      const url = new URL(request.url)
      if (url.hostname !== 'project') throw new Error('Invalid audio URL')
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } })
      }
      return createAudioFileResponse(request, projectStorage.audioPath(url.pathname.replace(/^\//, '')))
    } catch {
      return new Response('Audio not found', { status: 404 })
    }
  })
  registerIpc()
  createSplashWindow()
  createWindow()
  setImmediate(() => {
    void (async () => {
      updateStartupStatus({ phase: 'migrating', current: 0, total: 0, message: '正在整理本地与 LLM 项目目录…' })
      const migratedProjects = projectStorage.migrateProjectSourceFolders()
      if (migratedProjects) console.info(`[storage] 已按来源整理 ${migratedProjects} 个项目目录`)
      updateStartupStatus({ phase: 'migrating', current: 0, total: 0, message: '正在检查共享音频库…' })
      const migratedAudio = await projectStorage.migrateAudioLibrary(progress => {
        updateStartupStatus({
          phase: 'migrating',
          current: progress.current,
          total: progress.total,
          message: progress.total ? `正在整理音频：${progress.projectName}` : '正在检查共享音频库…',
        })
      })
      if (migratedAudio) console.info(`[storage] 已迁移 ${migratedAudio} 个项目到共享音频库`)
      const recovered = projectStorage.recoverInterruptedProjects()
      if (recovered) console.info(`[storage] 已将 ${recovered} 个中断任务标记为失败`)
      updateStartupStatus({ phase: 'ready', current: 1, total: 1, message: '工作区已准备完成' })
    })().catch(error => {
      console.warn('[startup] 后台初始化失败：', error instanceof Error ? error.message : error)
      updateStartupStatus({ phase: 'ready', current: 1, total: 1, message: '工作区已打开，部分后台整理稍后重试' })
    })
  })
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length !== 0) return
    createSplashWindow()
    createWindow()
  })
})

app.on('before-quit', () => {
  audioPeaksService.shutdown()
  asrBackend.stop()
})
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
