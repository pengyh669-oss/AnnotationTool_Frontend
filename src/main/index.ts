import { app, BrowserWindow, dialog, ipcMain, protocol } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs'
import { basename, extname, join, resolve } from 'node:path'
import { config as loadEnv } from 'dotenv'
import { randomUUID } from 'node:crypto'

type ApiKeyRecord = { id: string; name: string; key: string }
type ProjectMeta = { id: string; name: string; createdAt: string; updatedAt: string; jsonFilename: string; audioFilename: string }

const DEV_STORAGE_ROOT = resolve(process.cwd(), 'storage')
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

function projectsRoot() {
  return join(readSettings().storageRoot, 'projects')
}

function projectPath(id: string) {
  const path = resolve(projectsRoot(), id)
  if (!path.startsWith(projectsRoot())) throw new Error('Invalid project id')
  return path
}

function readProject(id: string): ProjectMeta {
  return JSON.parse(readFileSync(join(projectPath(id), 'meta.json'), 'utf8')) as ProjectMeta
}

function listProjects() {
  ensureDirectory(projectsRoot())
  return require('node:fs').readdirSync(projectsRoot(), { withFileTypes: true })
    .filter((entry: { isDirectory: () => boolean }) => entry.isDirectory())
    .flatMap((entry: { name: string }) => {
      try { return [readProject(entry.name)] } catch { return [] }
    })
    .sort((a: ProjectMeta, b: ProjectMeta) => b.updatedAt.localeCompare(a.updatedAt))
}

function revealKey(record: ApiKeyRecord) {
  return { id: record.id, name: record.name, maskedKey: record.key.length > 8 ? `${record.key.slice(0, 4)}${'•'.repeat(8)}${record.key.slice(-4)}` : '••••••••' }
}

function registerIpc() {
  ipcMain.handle('settings:get-storage', () => readSettings().storageRoot)
  ipcMain.handle('settings:pick-storage', async () => {
    const result = await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] })
    if (result.canceled || !result.filePaths[0]) return null
    writeSettings({ ANNOTATION_TOOL_STORAGE_ROOT: result.filePaths[0] })
    ensureDirectory(join(result.filePaths[0], 'projects'))
    return result.filePaths[0]
  })
  ipcMain.handle('projects:list', () => listProjects())
  ipcMain.handle('projects:pick-file', async (_event, kind: 'json' | 'audio') => {
    const filters = kind === 'json' ? [{ name: 'JSON', extensions: ['json'] }] : [{ name: 'Audio', extensions: ['wav', 'mp3', 'm4a', 'aac', 'ogg', 'flac', 'webm'] }]
    const result = await dialog.showOpenDialog({ properties: ['openFile'], filters })
    if (result.canceled || !result.filePaths[0]) return null
    return { path: result.filePaths[0], name: basename(result.filePaths[0]) }
  })
  ipcMain.handle('projects:create', (_event, jsonPath: string, audioPath: string) => {
    if (!jsonPath || !audioPath || extname(jsonPath).toLowerCase() !== '.json') throw new Error('请选择 JSON 和音频文件')
    JSON.parse(readFileSync(jsonPath, 'utf8'))
    const id = randomUUID()
    const root = projectPath(id)
    ensureDirectory(join(root, 'revisions'))
    ensureDirectory(join(root, 'exports'))
    const now = new Date().toISOString()
    const meta: ProjectMeta = { id, name: basename(jsonPath, '.json'), createdAt: now, updatedAt: now, jsonFilename: basename(jsonPath), audioFilename: basename(audioPath) }
    copyFileSync(jsonPath, join(root, 'source.json'))
    copyFileSync(audioPath, join(root, `audio${extname(audioPath).toLowerCase()}`))
    writeFileSync(join(root, 'meta.json'), JSON.stringify(meta, null, 2), 'utf8')
    return meta
  })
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
}

function createWindow() {
  const window = new BrowserWindow({ width: 1440, height: 960, minWidth: 1100, minHeight: 720, webPreferences: { preload: join(__dirname, '../preload/index.mjs'), contextIsolation: true, nodeIntegration: false } })
  if (process.env.ELECTRON_RENDERER_URL) window.loadURL(process.env.ELECTRON_RENDERER_URL)
  else window.loadFile(join(__dirname, '../renderer/index.html'))
}

app.whenReady().then(() => {
  protocol.registerFileProtocol('annotation-file', (request, callback) => callback({ path: decodeURIComponent(request.url.replace('annotation-file://', '')) }))
  registerIpc()
  createWindow()
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow() })
})

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
