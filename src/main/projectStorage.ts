import {
  copyFileSync,
  closeSync,
  cpSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  openSync,
  readSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { basename, extname, join, resolve, sep } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'

export type ProjectStatus =
  | 'waiting_audio'
  | 'waiting_json'
  | 'downloading'
  | 'processing'
  | 'ready'
  | 'failed'

export type Artifact = {
  id: string
  type: 'draft' | 'commit' | 'export'
  filename: string
  createdAt: string
}

export type ProjectMeta = {
  id: string
  name: string
  sourceType: 'local' | 'url'
  status: ProjectStatus
  createdAt: string
  updatedAt: string
  jsonFilename?: string
  audioFilename?: string
  sourceUrl?: string
  error?: string
  artifacts: Artifact[]
}

export type ProjectDescriptor = ProjectMeta & { audioUrl?: string }

type PendingMeta = {
  id: string
  status: 'waiting_audio' | 'waiting_json'
  createdAt: string
  updatedAt: string
  jsonFilename?: string
  audioFilename?: string
}

export type StageResult = {
  pending?: ProjectDescriptor
  opened?: { project: ProjectDescriptor; corpus: unknown }
}

const AUDIO_EXTENSIONS = new Set(['.wav', '.mp3', '.m4a', '.aac', '.ogg', '.flac', '.webm'])
const MAX_REMOTE_AUDIO_BYTES = 2 * 1024 * 1024 * 1024

function ensureDirectory(path: string) {
  if (!existsSync(path)) mkdirSync(path, { recursive: true })
}

function safeId(id: string) {
  if (!/^[a-f0-9-]{20,}$/i.test(id)) throw new Error('无效的项目 ID')
  return id
}

function hashFile(path: string) {
  const hash = createHash('sha256')
  const buffer = Buffer.allocUnsafe(1024 * 1024)
  const file = openSync(path, 'r')
  try {
    let bytesRead = 0
    do {
      bytesRead = readSync(file, buffer, 0, buffer.length, null)
      if (bytesRead) hash.update(buffer.subarray(0, bytesRead))
    } while (bytesRead)
  } finally {
    closeSync(file)
  }
  return hash.digest('hex')
}

function verifiedCopy(source: string, target: string) {
  ensureDirectory(resolve(target, '..'))
  copyFileSync(source, target)
  const sourceStat = statSync(source)
  const targetStat = statSync(target)
  if (sourceStat.size !== targetStat.size || hashFile(source) !== hashFile(target)) {
    rmSync(target, { force: true })
    throw new Error(`文件复制校验失败：${basename(source)}`)
  }
}

function listFiles(root: string, prefix = ''): string[] {
  if (!existsSync(root)) return []
  return readdirSync(root, { withFileTypes: true }).flatMap(entry => {
    const relative = join(prefix, entry.name)
    return entry.isDirectory() ? listFiles(join(root, entry.name), relative) : [relative]
  })
}

function verifyTree(source: string, target: string) {
  const sourceFiles = listFiles(source).sort()
  const targetFiles = listFiles(target).sort()
  if (JSON.stringify(sourceFiles) !== JSON.stringify(targetFiles)) throw new Error('迁移文件清单校验失败')
  for (const relative of sourceFiles) {
    const sourceFile = join(source, relative)
    const targetFile = join(target, relative)
    if (statSync(sourceFile).size !== statSync(targetFile).size || hashFile(sourceFile) !== hashFile(targetFile)) {
      throw new Error(`迁移文件校验失败：${relative}`)
    }
  }
}

function audioExtensionFromUrl(url: URL, contentType: string) {
  const urlExtension = extname(url.pathname).toLowerCase()
  if (AUDIO_EXTENSIONS.has(urlExtension)) return urlExtension
  const typeMap: Record<string, string> = {
    'audio/wav': '.wav',
    'audio/x-wav': '.wav',
    'audio/mpeg': '.mp3',
    'audio/mp4': '.m4a',
    'audio/aac': '.aac',
    'audio/ogg': '.ogg',
    'audio/flac': '.flac',
    'audio/webm': '.webm',
  }
  return typeMap[contentType.split(';')[0].trim().toLowerCase()] || '.audio'
}

export class ProjectStorage {
  constructor(private readonly getStorageRoot: () => string) {}

  private projectsRoot() {
    const root = join(this.getStorageRoot(), 'projects')
    ensureDirectory(root)
    return root
  }

  private pendingRoot() {
    const root = join(this.getStorageRoot(), 'pending')
    ensureDirectory(root)
    return root
  }

  private projectRoot(id: string) {
    return join(this.projectsRoot(), safeId(id))
  }

  private pendingPath(id: string) {
    return join(this.pendingRoot(), safeId(id))
  }

  private writeProject(meta: ProjectMeta) {
    meta.updatedAt = new Date().toISOString()
    writeFileSync(join(this.projectRoot(meta.id), 'meta.json'), JSON.stringify(meta, null, 2), 'utf8')
  }

  private readProject(id: string): ProjectMeta {
    const parsed = JSON.parse(readFileSync(join(this.projectRoot(id), 'meta.json'), 'utf8')) as Partial<ProjectMeta> & Pick<ProjectMeta, 'id' | 'name' | 'createdAt' | 'updatedAt'>
    return {
      ...parsed,
      sourceType: parsed.sourceType || 'local',
      status: parsed.status || 'ready',
      artifacts: Array.isArray(parsed.artifacts) ? parsed.artifacts : [],
    }
  }

  private descriptor(meta: ProjectMeta): ProjectDescriptor {
    return {
      ...meta,
      audioUrl: meta.audioFilename ? `annotation-audio://project/${meta.id}` : undefined,
    }
  }

  private createProjectFromFiles(jsonPath: string, audioPath: string, sourceType: 'local' | 'url' = 'local') {
    const corpus = JSON.parse(readFileSync(jsonPath, 'utf8')) as unknown
    const audioExtension = extname(audioPath).toLowerCase()
    if (!AUDIO_EXTENSIONS.has(audioExtension)) throw new Error('不支持该音频格式')

    const id = randomUUID()
    const root = this.projectRoot(id)
    ensureDirectory(join(root, 'revisions'))
    ensureDirectory(join(root, 'exports'))
    verifiedCopy(jsonPath, join(root, 'source.json'))
    verifiedCopy(audioPath, join(root, `audio${audioExtension}`))
    const now = new Date().toISOString()
    const meta: ProjectMeta = {
      id,
      name: basename(jsonPath, extname(jsonPath)),
      sourceType,
      status: 'ready',
      createdAt: now,
      updatedAt: now,
      jsonFilename: basename(jsonPath),
      audioFilename: basename(audioPath),
      artifacts: [],
    }
    this.writeProject(meta)
    return { project: this.descriptor(meta), corpus }
  }

  list() {
    const projects = readdirSync(this.projectsRoot(), { withFileTypes: true })
      .filter(item => item.isDirectory())
      .flatMap(item => {
        try { return [this.descriptor(this.readProject(item.name))] } catch { return [] }
      })
    const pending = readdirSync(this.pendingRoot(), { withFileTypes: true })
      .filter(item => item.isDirectory())
      .flatMap(item => {
        try {
          const meta = JSON.parse(readFileSync(join(this.pendingPath(item.name), 'meta.json'), 'utf8')) as PendingMeta
          return [{ ...meta, name: meta.jsonFilename || meta.audioFilename || '未配对文件', sourceType: 'local' as const, artifacts: [] }]
        } catch { return [] }
      })
    return [...projects, ...pending].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  open(id: string) {
    const meta = this.readProject(id)
    if (meta.status !== 'ready' || !existsSync(join(this.projectRoot(id), 'source.json'))) {
      throw new Error('该项目尚未生成可用的 JSON')
    }
    return {
      project: this.descriptor(meta),
      corpus: JSON.parse(readFileSync(join(this.projectRoot(id), 'source.json'), 'utf8')) as unknown,
    }
  }

  stageFile(kind: 'json' | 'audio', sourcePath: string, pendingId?: string): StageResult {
    if (!existsSync(sourcePath)) throw new Error('未找到选择的文件')
    const extension = extname(sourcePath).toLowerCase()
    if (kind === 'json' && extension !== '.json') throw new Error('请选择 JSON 文件')
    if (kind === 'audio' && !AUDIO_EXTENSIONS.has(extension)) throw new Error('请选择支持的音频文件')
    if (kind === 'json') JSON.parse(readFileSync(sourcePath, 'utf8'))

    const id = pendingId || randomUUID()
    const root = this.pendingPath(id)
    ensureDirectory(root)
    const metaPath = join(root, 'meta.json')
    const now = new Date().toISOString()
    const meta: PendingMeta = existsSync(metaPath)
      ? JSON.parse(readFileSync(metaPath, 'utf8')) as PendingMeta
      : { id, status: kind === 'json' ? 'waiting_audio' : 'waiting_json', createdAt: now, updatedAt: now }
    const target = join(root, `${kind}${extension}`)
    verifiedCopy(sourcePath, target)
    if (kind === 'json') meta.jsonFilename = basename(sourcePath)
    else meta.audioFilename = basename(sourcePath)
    meta.updatedAt = now

    const jsonPath = readdirSync(root).find(name => name.startsWith('json.'))
    const audioPath = readdirSync(root).find(name => name.startsWith('audio.'))
    if (jsonPath && audioPath) {
      const opened = this.createProjectFromFiles(join(root, jsonPath), join(root, audioPath))
      rmSync(root, { recursive: true, force: true })
      return { opened }
    }

    meta.status = jsonPath ? 'waiting_audio' : 'waiting_json'
    writeFileSync(metaPath, JSON.stringify(meta, null, 2), 'utf8')
    return {
      pending: {
        ...meta,
        name: meta.jsonFilename || meta.audioFilename || '未配对文件',
        sourceType: 'local',
        artifacts: [],
      },
    }
  }

  saveJson(id: string, type: Artifact['type'], turns: unknown) {
    const meta = this.readProject(id)
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const folder = type === 'export' ? 'exports' : 'revisions'
    const filename = `${stamp}-${type}.json`
    const serialized = JSON.stringify(turns, null, 2)
    writeFileSync(join(this.projectRoot(id), folder, filename), serialized, 'utf8')
    if (type === 'commit') writeFileSync(join(this.projectRoot(id), 'source.json'), serialized, 'utf8')
    meta.artifacts.push({ id: randomUUID(), type, filename, createdAt: new Date().toISOString() })
    this.writeProject(meta)
    return { success: true, filename, path: `annotation-project:${id}` }
  }

  audioPath(id: string) {
    const meta = this.readProject(id)
    if (!meta.audioFilename) throw new Error('项目缺少音频')
    const filename = readdirSync(this.projectRoot(id)).find(name => name.startsWith('audio.'))
    if (!filename) throw new Error('未找到项目音频')
    return join(this.projectRoot(id), filename)
  }

  async downloadFromUrl(sourceUrl: string) {
    const url = new URL(sourceUrl)
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('请输入有效的 HTTP 或 HTTPS 音频 URL')
    const id = randomUUID()
    const root = this.projectRoot(id)
    ensureDirectory(join(root, 'revisions'))
    ensureDirectory(join(root, 'exports'))
    const now = new Date().toISOString()
    const meta: ProjectMeta = {
      id,
      name: basename(url.pathname, extname(url.pathname)) || `url-audio-${id.slice(0, 8)}`,
      sourceType: 'url',
      status: 'downloading',
      sourceUrl,
      createdAt: now,
      updatedAt: now,
      artifacts: [],
    }
    this.writeProject(meta)

    try {
      const response = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(120_000) })
      if (!response.ok || !response.body) throw new Error(`下载音频失败：HTTP ${response.status}`)
      const contentLength = Number(response.headers.get('content-length') || 0)
      if (contentLength > MAX_REMOTE_AUDIO_BYTES) throw new Error('远程音频超过 2 GB 限制')
      const contentType = response.headers.get('content-type') || ''
      const extension = audioExtensionFromUrl(url, contentType)
      if (!AUDIO_EXTENSIONS.has(extension)) throw new Error('无法确定远程音频格式，请使用带音频扩展名的 URL')
      const temporaryPath = join(root, 'audio.download')
      let downloaded = 0
      const limiter = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          downloaded += chunk.length
          if (downloaded > MAX_REMOTE_AUDIO_BYTES) callback(new Error('远程音频超过 2 GB 限制'))
          else callback(null, chunk)
        },
      })
      await pipeline(Readable.fromWeb(response.body as never), limiter, createWriteStream(temporaryPath))
      const audioPath = join(root, `audio${extension}`)
      renameSync(temporaryPath, audioPath)
      meta.audioFilename = basename(url.pathname) || basename(audioPath)
      meta.status = 'failed'
      meta.error = '音频已保存，语音识别服务尚未配置'
      this.writeProject(meta)
      return {
        success: false as const,
        code: 'RECOGNITION_NOT_CONFIGURED',
        error: meta.error,
        project: this.descriptor(meta),
      }
    } catch (error) {
      meta.status = 'failed'
      meta.error = error instanceof Error ? error.message : '下载音频失败'
      this.writeProject(meta)
      return { success: false as const, code: 'DOWNLOAD_FAILED', error: meta.error, project: this.descriptor(meta) }
    }
  }

  migrateStorage(nextRoot: string) {
    const currentRoot = resolve(this.getStorageRoot())
    const targetRoot = resolve(nextRoot)
    if (currentRoot === targetRoot) return targetRoot
    ensureDirectory(targetRoot)
    const temporaryRoot = join(targetRoot, `.annotation-migration-${randomUUID()}`)
    ensureDirectory(temporaryRoot)
    for (const folder of ['projects', 'pending']) {
      const source = join(currentRoot, folder)
      if (existsSync(source)) {
        const copied = join(temporaryRoot, folder)
        cpSync(source, copied, { recursive: true, errorOnExist: true })
        verifyTree(source, copied)
      }
    }
    for (const folder of ['projects', 'pending']) {
      const copied = join(temporaryRoot, folder)
      if (!existsSync(copied)) continue
      const destination = join(targetRoot, folder)
      if (existsSync(destination) && readdirSync(destination).length) {
        rmSync(temporaryRoot, { recursive: true, force: true })
        throw new Error(`新存储位置的 ${folder} 目录不为空`)
      }
      if (existsSync(destination)) rmSync(destination, { recursive: true, force: true })
      cpSync(copied, destination, { recursive: true, errorOnExist: true })
      verifyTree(copied, destination)
      rmSync(copied, { recursive: true, force: true })
    }
    rmSync(temporaryRoot, { recursive: true, force: true })
    return targetRoot
  }

  removeManagedData(root: string) {
    const resolvedRoot = resolve(root)
    for (const folder of ['projects', 'pending']) {
      const target = join(resolvedRoot, folder)
      if (existsSync(target)) rmSync(target, { recursive: true, force: true })
    }
  }

  migrateLegacyPublicData(projectRoot: string) {
    const marker = join(this.getStorageRoot(), '.legacy-public-migrated-v1')
    if (existsSync(marker)) return { importedProjects: 0, importedPending: 0 }

    const publicRoot = join(projectRoot, 'public')
    const roots = {
      '/data/': join(publicRoot, 'data'),
      '/audio/': join(publicRoot, 'audio'),
      '/old_data/uploads/': join(publicRoot, 'old_data', 'uploads'),
      '/old_audio/uploads/': join(publicRoot, 'old_audio', 'uploads'),
    }
    const resolvePublicPath = (publicPath: string) => {
      const pathname = decodeURIComponent(new URL(publicPath, 'http://localhost').pathname)
      for (const [prefix, root] of Object.entries(roots)) {
        if (!pathname.startsWith(prefix)) continue
        const target = resolve(root, pathname.slice(prefix.length))
        if (target === root || target.startsWith(root + sep)) return target
      }
      return ''
    }

    const allFiles = new Set<string>()
    for (const root of Object.values(roots)) {
      if (!existsSync(root)) continue
      for (const entry of readdirSync(root, { withFileTypes: true })) {
        if (entry.isFile()) allFiles.add(join(root, entry.name))
      }
    }

    const pairs = new Map<string, { json: string; audio: string }>()
    const historyPath = join(publicRoot, 'old_data', 'history.json')
    if (existsSync(historyPath)) {
      try {
        const history = JSON.parse(readFileSync(historyPath, 'utf8')) as Array<{ path?: string; audioPath?: string }>
        for (const item of history) {
          const json = resolvePublicPath(item.path || '')
          const audio = resolvePublicPath(item.audioPath || '')
          if (json && audio && existsSync(json) && existsSync(audio)) pairs.set(`${json}|${audio}`, { json, audio })
        }
      } catch {
        // Invalid legacy history is handled by importing individual files below.
      }
    }

    const currentJson = existsSync(roots['/data/'])
      ? readdirSync(roots['/data/']).filter(name => extname(name).toLowerCase() === '.json')
      : []
    const currentAudio = existsSync(roots['/audio/'])
      ? readdirSync(roots['/audio/']).filter(name => AUDIO_EXTENSIONS.has(extname(name).toLowerCase()))
      : []
    for (const jsonName of currentJson) {
      const stem = basename(jsonName, '.json').replace(/_draft$/i, '')
      const audioName = currentAudio.find(name => basename(name, extname(name)) === stem)
      if (audioName) {
        const json = join(roots['/data/'], jsonName)
        const audio = join(roots['/audio/'], audioName)
        pairs.set(`${json}|${audio}`, { json, audio })
      }
    }

    let importedProjects = 0
    let importedPending = 0
    const migratedFiles = new Set<string>()
    const createdProjects: string[] = []
    const createdPending: string[] = []
    try {
      for (const pair of pairs.values()) {
        const opened = this.createProjectFromFiles(pair.json, pair.audio)
        createdProjects.push(opened.project.id)
        migratedFiles.add(pair.json)
        migratedFiles.add(pair.audio)
        importedProjects += 1
      }
      for (const file of allFiles) {
        if (migratedFiles.has(file)) continue
        const extension = extname(file).toLowerCase()
        const kind = extension === '.json' ? 'json' : AUDIO_EXTENSIONS.has(extension) ? 'audio' : null
        if (!kind) continue
        const staged = this.stageFile(kind, file)
        if (staged.pending) createdPending.push(staged.pending.id)
        if (staged.opened) createdProjects.push(staged.opened.project.id)
        migratedFiles.add(file)
        importedPending += 1
      }
      writeFileSync(marker, JSON.stringify({ importedProjects, importedPending, migratedAt: new Date().toISOString() }, null, 2), 'utf8')
    } catch (error) {
      for (const id of createdProjects) rmSync(this.projectRoot(id), { recursive: true, force: true })
      for (const id of createdPending) rmSync(this.pendingPath(id), { recursive: true, force: true })
      throw new Error(`旧数据迁移失败，原文件已保留：${error instanceof Error ? error.message : '未知错误'}`)
    }

    const cleanupFailures: string[] = []
    for (const file of migratedFiles) {
      try { if (existsSync(file)) unlinkSync(file) } catch { cleanupFailures.push(file) }
    }
    for (const metadata of [historyPath, join(publicRoot, 'old_audio', 'history.json')]) {
      try { if (existsSync(metadata)) unlinkSync(metadata) } catch { cleanupFailures.push(metadata) }
    }
    return { importedProjects, importedPending, cleanupFailures }
  }
}
