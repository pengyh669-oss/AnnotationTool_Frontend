import { app, BrowserWindow, dialog, ipcMain, protocol } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { config as loadEnv } from 'dotenv'
import { randomUUID } from 'node:crypto'
import { ProjectStorage } from './projectStorage'

type ApiKeyRecord = { id: string; name: string; key: string }

const DEV_STORAGE_ROOT = resolve(process.cwd(), 'storage')
protocol.registerSchemesAsPrivileged([
  { scheme: 'annotation-audio', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
])
const configRoot = () => app.isPackaged ? app.getPath('userData') : DEV_STORAGE_ROOT
const configPath = () => join(configRoot(), '.env')

function ensureDirectory(path: string) {
  if (!existsSync(path)) mkdirSync(path, { recursive: true })
}

function readSettings() {
  ensureDirectory(configRoot())
  loadEnv({ path: configPath(), override: true })
  const storageRoot = process.env.ANNOTATION_TOOL_STORAGE_ROOT || configRoot()
  ensureDirectory(join(storageRoot, 'projects'))
  return { storageRoot }
}

function writeSettings(values: Record<string, string>) {
  ensureDirectory(configRoot())
  const current = existsSync(configPath()) ? readFileSync(configPath(), 'utf8').split(/\r?\n/) : []
  const next = current.filter(line => !Object.keys(values).some(key => line.startsWith(`${key}=`)))
  for (const [key, value] of Object.entries(values)) next.push(`${key}=${JSON.stringify(value)}`)
  writeFileSync(configPath(), `${next.filter(Boolean).join('\n')}\n`, 'utf8')
  loadEnv({ path: configPath(), override: true })
}

const projectStorage = new ProjectStorage(() => readSettings().storageRoot)

function revealKey(record: ApiKeyRecord) {
  return { id: record.id, name: record.name, maskedKey: record.key.length > 8 ? `${record.key.slice(0, 4)}${'•'.repeat(8)}${record.key.slice(-4)}` : '••••••••', active: process.env.ANNOTATION_TOOL_ACTIVE_KEY_ID === record.id }
}

function registerIpc() {
  ipcMain.handle('settings:get-storage', () => readSettings().storageRoot)
  ipcMain.handle('settings:pick-storage', async () => {
    const result = await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] })
    if (result.canceled || !result.filePaths[0]) return null
    const previousRoot = readSettings().storageRoot
    const migratedRoot = projectStorage.migrateStorage(result.filePaths[0])
    writeSettings({ ANNOTATION_TOOL_STORAGE_ROOT: migratedRoot })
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
  ipcMain.handle('projects:save-json', (_event, id: string, type: 'draft' | 'commit' | 'export', turns: unknown) => projectStorage.saveJson(id, type, turns))
  ipcMain.handle('projects:download-url', (_event, audioUrl: string) => projectStorage.downloadFromUrl(audioUrl))
  ipcMain.handle('keys:list', () => {
    readSettings()
    try { return (JSON.parse(process.env.ANNOTATION_TOOL_API_KEYS_JSON || '[]') as ApiKeyRecord[]).map(revealKey) } catch { return [] }
  })
  ipcMain.handle('keys:add', (_event, name: string, key: string) => {
    const safeName = name.trim()
    if (!safeName || !key.trim() || /[\r\n]/.test(key)) throw new Error('请输入有效的名称和 API Key')
    readSettings()
    const keys = JSON.parse(process.env.ANNOTATION_TOOL_API_KEYS_JSON || '[]') as ApiKeyRecord[]
    if (keys.some(item => item.name === safeName)) throw new Error('API Key 名称不能重复')
    keys.push({ id: randomUUID(), name: safeName, key: key.trim() })
    writeSettings({ ANNOTATION_TOOL_API_KEYS_JSON: JSON.stringify(keys) })
    return keys.map(revealKey)
  })
  ipcMain.handle('keys:activate', (_event, id: string) => {
    readSettings()
    const keys = JSON.parse(process.env.ANNOTATION_TOOL_API_KEYS_JSON || '[]') as ApiKeyRecord[]
    if (!keys.some(item => item.id === id)) throw new Error('未找到该 API Key')
    writeSettings({ ANNOTATION_TOOL_ACTIVE_KEY_ID: id })
    return keys.map(revealKey)
  })
  ipcMain.handle('keys:reveal', (_event, id: string) => {
    readSettings()
    const keys = JSON.parse(process.env.ANNOTATION_TOOL_API_KEYS_JSON || '[]') as ApiKeyRecord[]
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
    webPreferences: {
      preload: join(__dirname, '../preload/index.mjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  })
  if (process.env.ELECTRON_RENDERER_URL) window.loadURL(process.env.ELECTRON_RENDERER_URL)
  else window.loadFile(join(__dirname, '../renderer/index.html'))
}

app.whenReady().then(() => {
  // Create the configured local workspace at startup so users can find it
  // immediately during development, before they upload their first project.
  readSettings()
  protocol.registerFileProtocol('annotation-audio', (request, callback) => {
    try {
      const url = new URL(request.url)
      if (url.hostname !== 'project') throw new Error('Invalid audio URL')
      callback({ path: projectStorage.audioPath(url.pathname.replace(/^\//, '')) })
    } catch (error) {
      callback({ error: -6 })
    }
  })
  registerIpc()
  createWindow()
  setImmediate(() => {
    try {
      const result = projectStorage.migrateLegacyPublicData(process.cwd())
      if (result.importedProjects || result.importedPending) console.info('[storage] 旧数据迁移完成', result)
    } catch (error) {
      console.error('[storage] 旧数据迁移失败', error)
    }
  })
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow() })
})

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
