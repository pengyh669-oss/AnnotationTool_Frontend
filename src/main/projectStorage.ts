import {
  copyFileSync,
  closeSync,
  chmodSync,
  cpSync,
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  openSync,
  readSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { copyFile, rm, stat } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { basename, extname, join, resolve, sep } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { AudioPeaksService } from './audioPeaks'
import type { CorpusSidecar } from '../types/corpus'

type ProjectJsonPayload = {
  turns: unknown
  sidecar?: CorpusSidecar
}

function normalizeProjectJsonPayload(payload: unknown): ProjectJsonPayload {
  if (payload && typeof payload === 'object' && 'turns' in payload) {
    const candidate = payload as ProjectJsonPayload
    return { turns: candidate.turns, sidecar: candidate.sidecar }
  }
  return { turns: payload }
}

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
  audioId?: string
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
  opened?: { project: ProjectDescriptor; corpus: unknown; sidecar?: CorpusSidecar | null }
}

export type GeneratedAnnotationLine = {
  time: string
  speaker: string
  text: string
}

export type AudioUrlRecognizer = (audioUrl: string) => Promise<GeneratedAnnotationLine[]>

const AUDIO_EXTENSIONS = new Set(['.wav', '.mp3', '.m4a', '.aac', '.ogg', '.flac', '.webm'])
const MAX_REMOTE_AUDIO_BYTES = 2 * 1024 * 1024 * 1024
const VOLC_WAV_FORMAT_ERROR = 'AI 生成首版仅支持 PCM WAV 44.1kHz、16-bit、双声道音频 URL'

function ensureDirectory(path: string) {
  if (!existsSync(path)) mkdirSync(path, { recursive: true })
}

function removeEntryWithPermissionRetry(path: string) {
  try {
    rmSync(path, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
  } catch (error) {
    if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'EPERM') throw error
    try { chmodSync(path, 0o700) } catch { /* Keep the original removal error when ACL repair is not permitted. */ }
    rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 })
  }
}

function removeManagedDirectoryMetadataLast(root: string) {
  const entries = readdirSync(root, { withFileTypes: true })
  for (const entry of entries) {
    if (entry.name === 'meta.json') continue
    removeEntryWithPermissionRetry(join(root, entry.name))
  }
  removeEntryWithPermissionRetry(join(root, 'meta.json'))
  try {
    rmdirSync(root)
  } catch (error) {
    if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'EPERM') throw error
    try { chmodSync(root, 0o700) } catch { /* Retry below and surface a clear failure if it remains inaccessible. */ }
    rmdirSync(root)
  }
}

function validateVolcWavFormat(path: string) {
  const file = openSync(path, 'r')
  try {
    const riffHeader = Buffer.alloc(12)
    if (readSync(file, riffHeader, 0, riffHeader.length, 0) !== riffHeader.length
      || riffHeader.toString('ascii', 0, 4) !== 'RIFF'
      || riffHeader.toString('ascii', 8, 12) !== 'WAVE') {
      throw new Error(VOLC_WAV_FORMAT_ERROR)
    }

    const fileSize = statSync(path).size
    const chunkHeader = Buffer.alloc(8)
    let position = 12
    while (position + chunkHeader.length <= fileSize && position < 1024 * 1024) {
      if (readSync(file, chunkHeader, 0, chunkHeader.length, position) !== chunkHeader.length) break
      const chunkId = chunkHeader.toString('ascii', 0, 4)
      const chunkSize = chunkHeader.readUInt32LE(4)
      if (chunkId === 'fmt ') {
        if (chunkSize < 16 || position + 8 + chunkSize > fileSize) throw new Error(VOLC_WAV_FORMAT_ERROR)
        const format = Buffer.alloc(16)
        if (readSync(file, format, 0, format.length, position + 8) !== format.length) throw new Error(VOLC_WAV_FORMAT_ERROR)
        const isExpectedFormat = format.readUInt16LE(0) === 1
          && format.readUInt16LE(2) === 2
          && format.readUInt32LE(4) === 44_100
          && format.readUInt16LE(14) === 16
        if (!isExpectedFormat) throw new Error(VOLC_WAV_FORMAT_ERROR)
        return
      }
      if (chunkId === 'data') break
      position += 8 + chunkSize + (chunkSize % 2)
    }
    throw new Error(VOLC_WAV_FORMAT_ERROR)
  } finally {
    closeSync(file)
  }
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

async function hashFileAsync(path: string) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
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

function normalizeSourceUrl(sourceUrl: string) {
  const url = new URL(sourceUrl)
  url.hash = ''
  return url.toString()
}

export class ProjectStorage {
  constructor(
    private readonly getStorageRoot: () => string,
    private readonly audioPeaksService: AudioPeaksService,
  ) {}

  private projectsRoot() {
    const root = join(this.getStorageRoot(), 'projects')
    ensureDirectory(root)
    return root
  }

  private sourceProjectsRoot(sourceType: ProjectMeta['sourceType']) {
    const root = join(this.projectsRoot(), sourceType === 'url' ? 'llm' : 'local')
    ensureDirectory(root)
    return root
  }

  private projectDirectories() {
    const seen = new Set<string>()
    return [this.sourceProjectsRoot('local'), this.sourceProjectsRoot('url'), this.projectsRoot()]
      .flatMap(root => readdirSync(root, { withFileTypes: true }).flatMap(entry => {
        if (!entry.isDirectory() || seen.has(entry.name)) return []
        try {
          const id = safeId(entry.name)
          seen.add(id)
          return [{ id, root: join(root, id) }]
        } catch {
          return []
        }
      }))
  }

  private pendingRoot() {
    const root = join(this.getStorageRoot(), 'pending')
    ensureDirectory(root)
    return root
  }

  private projectRoot(id: string, sourceType?: ProjectMeta['sourceType']) {
    const projectId = safeId(id)
    const candidates = [
      join(this.sourceProjectsRoot('local'), projectId),
      join(this.sourceProjectsRoot('url'), projectId),
      join(this.projectsRoot(), projectId),
    ]
    const existing = candidates.find(candidate => existsSync(candidate))
    if (existing) return existing
    return join(sourceType ? this.sourceProjectsRoot(sourceType) : this.projectsRoot(), projectId)
  }

  private pendingPath(id: string) {
    return join(this.pendingRoot(), safeId(id))
  }

  private audioRoot() {
    const root = join(this.getStorageRoot(), 'audio-library')
    ensureDirectory(root)
    return root
  }

  private sharedAudioPath(audioId: string) {
    if (!/^[a-f0-9]{64}$/i.test(audioId)) throw new Error('无效的共享音频 ID')
    const filename = readdirSync(this.audioRoot()).find(name => name.startsWith(`${audioId}.`))
    if (!filename) throw new Error('未找到共享音频')
    return join(this.audioRoot(), filename)
  }

  private storeSharedAudio(sourcePath: string) {
    const extension = extname(sourcePath).toLowerCase()
    if (!AUDIO_EXTENSIONS.has(extension)) throw new Error('不支持该音频格式')
    const audioId = hashFile(sourcePath)
    const target = join(this.audioRoot(), `${audioId}${extension}`)
    if (!existsSync(target)) verifiedCopy(sourcePath, target)
    return audioId
  }

  private async storeSharedAudioAsync(sourcePath: string) {
    const extension = extname(sourcePath).toLowerCase()
    if (!AUDIO_EXTENSIONS.has(extension)) throw new Error('不支持该音频格式')
    const audioId = await hashFileAsync(sourcePath)
    const target = join(this.audioRoot(), `${audioId}${extension}`)
    if (existsSync(target)) return audioId

    await copyFile(sourcePath, target)
    const [sourceStat, targetStat, targetHash] = await Promise.all([
      stat(sourcePath),
      stat(target),
      hashFileAsync(target),
    ])
    if (sourceStat.size !== targetStat.size || targetHash !== audioId) {
      await rm(target, { force: true })
      throw new Error(`文件复制校验失败：${basename(sourcePath)}`)
    }
    return audioId
  }

  private releaseSharedAudio(audioId: string) {
    const stillReferenced = this.projectDirectories()
      .some(project => {
        try { return this.readProject(project.id).audioId === audioId } catch { return false }
      })
    if (stillReferenced) return
    const path = this.sharedAudioPath(audioId)
    rmSync(path, { force: true, maxRetries: 3, retryDelay: 100 })
    this.audioPeaksService.cancelAndRemove(audioId)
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

  private readAnnotationSidecar(id: string): CorpusSidecar | null {
    const root = this.projectRoot(id)
    const sidecarPath = existsSync(join(root, 'draft.json'))
      ? join(root, 'draft.annotation-state.json')
      : join(root, 'annotation-state.json')
    if (!existsSync(sidecarPath)) return null
    try {
      const parsed = JSON.parse(readFileSync(sidecarPath, 'utf8')) as Partial<CorpusSidecar>
      return parsed.version === 1 && Array.isArray(parsed.turns)
        ? parsed as CorpusSidecar
        : null
    } catch {
      return null
    }
  }

  private ensureCurrentDraft(meta: ProjectMeta) {
    const root = this.projectRoot(meta.id)
    const draftPath = join(root, 'draft.json')
    if (existsSync(draftPath)) return meta
    const legacyArtifact = [...meta.artifacts].reverse().find(artifact => (
      (artifact.type === 'draft' || artifact.type === 'commit')
      && existsSync(join(root, 'revisions', artifact.filename))
    ))
    if (!legacyArtifact) return meta
    verifiedCopy(join(root, 'revisions', legacyArtifact.filename), draftPath)
    const legacySidecar = join(root, 'revisions', `${legacyArtifact.filename}.annotation-state.json`)
    if (existsSync(legacySidecar)) verifiedCopy(legacySidecar, join(root, 'draft.annotation-state.json'))
    meta.artifacts = [{ ...legacyArtifact, filename: 'draft.json' }]
    this.writeProject(meta)
    return meta
  }

  private findReusableUrlProject(sourceUrl: string) {
    const normalizedUrl = normalizeSourceUrl(sourceUrl)
    return this.projectDirectories()
      .flatMap(project => {
        try {
          const meta = this.readProject(project.id)
          if (
            meta.sourceType !== 'url'
            || meta.status !== 'ready'
            || !meta.sourceUrl
            || normalizeSourceUrl(meta.sourceUrl) !== normalizedUrl
            || !existsSync(join(this.projectRoot(meta.id), 'source.json'))
          ) return []
          this.audioPath(meta.id)
          return [meta]
        } catch {
          return []
        }
      })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]
  }

  private createProjectFromFiles(
    jsonPath: string,
    audioPath: string,
    sourceType: 'local' | 'url' = 'local',
    originalNames?: { jsonFilename?: string; audioFilename?: string },
  ) {
    const corpus = JSON.parse(readFileSync(jsonPath, 'utf8')) as unknown
    const audioExtension = extname(audioPath).toLowerCase()
    if (!AUDIO_EXTENSIONS.has(audioExtension)) throw new Error('不支持该音频格式')

    const id = randomUUID()
    const root = this.projectRoot(id, sourceType)
    ensureDirectory(join(root, 'revisions'))
    ensureDirectory(join(root, 'exports'))
    verifiedCopy(jsonPath, join(root, 'source.json'))
    const audioId = this.storeSharedAudio(audioPath)
    this.audioPeaksService.schedule(audioId, this.sharedAudioPath(audioId))
    const now = new Date().toISOString()
    const jsonFilename = originalNames?.jsonFilename || basename(jsonPath)
    const audioFilename = originalNames?.audioFilename || basename(audioPath)
    const meta: ProjectMeta = {
      id,
      name: basename(jsonFilename, extname(jsonFilename)),
      sourceType,
      status: 'ready',
      createdAt: now,
      updatedAt: now,
      jsonFilename,
      audioFilename,
      audioId,
      artifacts: [],
    }
    this.writeProject(meta)
    return { project: this.descriptor(meta), corpus }
  }

  list() {
    const projects: ProjectDescriptor[] = this.projectDirectories()
      .flatMap(project => {
        try {
          return [this.descriptor(this.readProject(project.id))]
        } catch {
          try {
            const info = statSync(project.root)
            return [{
              id: project.id,
              name: '待清理的损坏记录',
              sourceType: 'local',
              status: 'failed',
              createdAt: info.birthtime.toISOString(),
              updatedAt: info.mtime.toISOString(),
              error: '项目元数据缺失或目录权限异常，请删除此记录',
              artifacts: [],
            }]
          } catch {
            return []
          }
        }
      })
    const pending: ProjectDescriptor[] = readdirSync(this.pendingRoot(), { withFileTypes: true })
      .filter(item => item.isDirectory())
      .flatMap(item => {
        try {
          const meta = JSON.parse(readFileSync(join(this.pendingPath(item.name), 'meta.json'), 'utf8')) as PendingMeta
          return [{ ...meta, name: meta.jsonFilename || meta.audioFilename || '未配对文件', sourceType: 'local' as const, artifacts: [] }]
        } catch {
          try {
            safeId(item.name)
            const info = statSync(join(this.pendingRoot(), item.name))
            return [{
              id: item.name,
              name: '待清理的未完成记录',
              sourceType: 'local',
              status: 'failed',
              createdAt: info.birthtime.toISOString(),
              updatedAt: info.mtime.toISOString(),
              error: '未完成记录的元数据缺失或目录权限异常，请删除此记录',
              artifacts: [],
            }]
          } catch {
            return []
          }
        }
      })
    return [...projects, ...pending].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  open(id: string) {
    const meta = this.ensureCurrentDraft(this.readProject(id))
    const root = this.projectRoot(id)
    const sourcePath = join(root, 'source.json')
    const draftPath = join(root, 'draft.json')
    if (meta.status !== 'ready' || !existsSync(sourcePath)) {
      throw new Error('该项目尚未生成可用的 JSON')
    }
    return {
      project: this.descriptor(meta),
      corpus: JSON.parse(readFileSync(existsSync(draftPath) ? draftPath : sourcePath, 'utf8')) as unknown,
      sidecar: this.readAnnotationSidecar(id),
    }
  }

  remove(id: string) {
    const projectPath = this.projectRoot(id)
    const pendingPath = this.pendingPath(id)
    if (existsSync(projectPath)) {
      let audioId: string | undefined
      try { audioId = this.readProject(id).audioId } catch { /* Orphaned projects are still removable. */ }
      removeManagedDirectoryMetadataLast(projectPath)
      if (existsSync(projectPath)) throw new Error('删除历史记录失败')
      if (audioId) this.releaseSharedAudio(audioId)
      return { id, removed: true as const }
    }
    if (!existsSync(pendingPath)) return { id, removed: true as const }
    removeManagedDirectoryMetadataLast(pendingPath)
    if (existsSync(pendingPath)) throw new Error('删除历史记录失败')
    return { id, removed: true as const }
  }

  migrateProjectSourceFolders() {
    let migrated = 0
    for (const entry of readdirSync(this.projectsRoot(), { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      try {
        const id = safeId(entry.name)
        const legacyRoot = join(this.projectsRoot(), id)
        const parsed = JSON.parse(readFileSync(join(legacyRoot, 'meta.json'), 'utf8')) as Partial<ProjectMeta>
        const targetRoot = join(this.sourceProjectsRoot(parsed.sourceType === 'url' ? 'url' : 'local'), id)
        if (existsSync(targetRoot)) continue
        renameSync(legacyRoot, targetRoot)
        migrated += 1
      } catch {
        // Keep unreadable legacy records in place so they remain recoverable/removable from the project list.
      }
    }
    return migrated
  }

  async migrateAudioLibrary(onProgress?: (progress: { current: number; total: number; projectName: string }) => void) {
    const candidates = this.projectDirectories()
      .flatMap(project => {
        try {
          const meta = this.readProject(project.id)
          if (meta.audioId || !meta.audioFilename) return []
          const legacyAudio = readdirSync(this.projectRoot(meta.id)).find(name => name.startsWith('audio.'))
          return legacyAudio ? [{ meta, legacyPath: join(this.projectRoot(meta.id), legacyAudio) }] : []
        } catch {
          return []
        }
      })
    let migrated = 0
    for (const [index, candidate] of candidates.entries()) {
      onProgress?.({ current: index, total: candidates.length, projectName: candidate.meta.name })
      try {
        candidate.meta.audioId = await this.storeSharedAudioAsync(candidate.legacyPath)
        this.audioPeaksService.schedule(candidate.meta.audioId, this.sharedAudioPath(candidate.meta.audioId))
        this.writeProject(candidate.meta)
        await rm(candidate.legacyPath, { force: true, maxRetries: 3, retryDelay: 100 })
        migrated += 1
      } catch {
        // Keep a legacy project untouched when it cannot be migrated safely.
      }
      onProgress?.({ current: index + 1, total: candidates.length, projectName: candidate.meta.name })
      await new Promise<void>(resolveNext => setImmediate(resolveNext))
    }
    return migrated
  }

  recoverInterruptedProjects() {
    let recovered = 0
    for (const project of this.projectDirectories()) {
      try {
        const meta = this.readProject(project.id)
        if (meta.status !== 'downloading' && meta.status !== 'processing') continue
        meta.status = 'failed'
        meta.error = '上次处理被应用退出中断，请重新提交音频 URL'
        this.writeProject(meta)
        recovered += 1
      } catch {
        // Ignore unrelated or incomplete folders; list() already filters them out.
      }
    }
    return recovered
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
      const opened = this.createProjectFromFiles(
        join(root, jsonPath),
        join(root, audioPath),
        'local',
        { jsonFilename: meta.jsonFilename, audioFilename: meta.audioFilename },
      )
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

  saveJson(id: string, type: Artifact['type'], payload: unknown) {
    if (type === 'export') throw new Error('请使用导出流程保存 JSON')
    const meta = this.ensureCurrentDraft(this.readProject(id))
    const { turns, sidecar } = normalizeProjectJsonPayload(payload)
    const root = this.projectRoot(id)
    const filename = 'draft.json'
    const serialized = JSON.stringify(turns, null, 2)
    const revisionsRoot = join(root, 'revisions')
    ensureDirectory(revisionsRoot)
    for (const entry of readdirSync(revisionsRoot, { withFileTypes: true })) {
      if (entry.isFile()) rmSync(join(revisionsRoot, entry.name), { force: true })
    }
    writeFileSync(join(root, filename), serialized, 'utf8')
    if (sidecar) {
      writeFileSync(
        join(root, 'draft.annotation-state.json'),
        JSON.stringify(sidecar, null, 2),
        'utf8',
      )
    } else {
      rmSync(join(root, 'draft.annotation-state.json'), { force: true })
    }
    const currentArtifact = [...meta.artifacts].reverse().find(artifact => artifact.type === 'draft' || artifact.type === 'commit')
    meta.artifacts = [{
      id: currentArtifact?.id || randomUUID(),
      type,
      filename,
      createdAt: new Date().toISOString(),
    }]
    this.writeProject(meta)
    return { success: true, filename, path: `annotation-project:${id}` }
  }

  suggestedExportFilename(id: string) {
    const meta = this.readProject(id)
    const sourceName = meta.jsonFilename || `${meta.name}.json`
    const extension = extname(sourceName)
    return `${basename(sourceName, extension)}-annotated.json`
  }

  exportJsonAndRemove(id: string, destinationPath: string) {
    const destination = resolve(destinationPath)
    if (extname(destination).toLowerCase() !== '.json') throw new Error('导出文件必须使用 .json 扩展名')
    const meta = this.ensureCurrentDraft(this.readProject(id))
    const draftPath = join(this.projectRoot(id), 'draft.json')
    if (!meta.artifacts.some(artifact => artifact.type === 'commit') || !existsSync(draftPath)) {
      throw new Error('请先提交草稿后再导出 JSON')
    }
    verifiedCopy(draftPath, destination)
    try {
      this.remove(id)
    } catch (error) {
      const reason = error instanceof Error ? error.message : '未知错误'
      throw new Error(`JSON 已导出到 ${destination}，但相关项目记录清理失败：${reason}`)
    }
    return { success: true as const, filename: basename(destination), path: destination }
  }

  audioPath(id: string) {
    const meta = this.readProject(id)
    if (!meta.audioFilename) throw new Error('项目缺少音频')
    if (meta.audioId) return this.sharedAudioPath(meta.audioId)
    const filename = readdirSync(this.projectRoot(id)).find(name => name.startsWith('audio.'))
    if (!filename) throw new Error('未找到项目音频')
    return join(this.projectRoot(id), filename)
  }

  audioPeaks(id: string) {
    const meta = this.readProject(id)
    const path = this.audioPath(id)
    const audioId = meta.audioId || hashFile(path)
    return this.audioPeaksService.snapshot(audioId, path)
  }

  async downloadFromUrl(sourceUrl: string, recognize: AudioUrlRecognizer) {
    const url = new URL(sourceUrl)
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('请输入有效的 HTTP 或 HTTPS 音频 URL')
    const reusableProject = this.findReusableUrlProject(sourceUrl)
    if (reusableProject) return { success: true as const, ...this.open(reusableProject.id), reused: true as const }

    const normalizedSourceUrl = normalizeSourceUrl(sourceUrl)
    const id = randomUUID()
    const root = this.projectRoot(id, 'url')
    ensureDirectory(join(root, 'revisions'))
    ensureDirectory(join(root, 'exports'))
    const now = new Date().toISOString()
    const meta: ProjectMeta = {
      id,
      name: basename(url.pathname, extname(url.pathname)) || `url-audio-${id.slice(0, 8)}`,
      sourceType: 'url',
      status: 'downloading',
      sourceUrl: normalizedSourceUrl,
      createdAt: now,
      updatedAt: now,
      artifacts: [],
    }
    this.writeProject(meta)

    let failureCode = 'DOWNLOAD_FAILED'
    const temporaryAudioPath = join(root, 'audio.download')
    const temporaryJsonPath = join(root, 'source.json.tmp')
    let downloadedAudioPath = ''
    try {
      const response = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(120_000) })
      if (!response.ok || !response.body) throw new Error(`下载音频失败：HTTP ${response.status}`)
      const contentLength = Number(response.headers.get('content-length') || 0)
      if (contentLength > MAX_REMOTE_AUDIO_BYTES) throw new Error('远程音频超过 2 GB 限制')
      const contentType = response.headers.get('content-type') || ''
      const extension = audioExtensionFromUrl(url, contentType)
      if (!AUDIO_EXTENSIONS.has(extension)) throw new Error('无法确定远程音频格式，请使用带音频扩展名的 URL')
      let downloaded = 0
      const limiter = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          downloaded += chunk.length
          if (downloaded > MAX_REMOTE_AUDIO_BYTES) callback(new Error('远程音频超过 2 GB 限制'))
          else callback(null, chunk)
        },
      })
      await pipeline(Readable.fromWeb(response.body as never), limiter, createWriteStream(temporaryAudioPath))
      downloadedAudioPath = join(root, `audio${extension}`)
      renameSync(temporaryAudioPath, downloadedAudioPath)
      const audioPath = downloadedAudioPath
      meta.audioFilename = basename(url.pathname) || basename(audioPath)
      if (extension !== '.wav') {
        failureCode = 'UNSUPPORTED_ASR_AUDIO'
        throw new Error(VOLC_WAV_FORMAT_ERROR)
      }
      failureCode = 'UNSUPPORTED_ASR_AUDIO'
      validateVolcWavFormat(audioPath)
      meta.audioId = this.storeSharedAudio(audioPath)
      this.audioPeaksService.schedule(meta.audioId, this.sharedAudioPath(meta.audioId))
      rmSync(audioPath, { force: true })
      downloadedAudioPath = ''

      meta.status = 'processing'
      delete meta.error
      this.writeProject(meta)

      failureCode = 'ASR_FAILED'
      const annotations = await recognize(normalizedSourceUrl)
      if (!Array.isArray(annotations) || annotations.some(line => (
        !line || typeof line.time !== 'string' || typeof line.speaker !== 'string' || typeof line.text !== 'string'
      ))) {
        failureCode = 'ASR_RESULT_INVALID'
        throw new Error('ASR 后端返回的标注 JSON 格式无效')
      }

      failureCode = 'JSON_SAVE_FAILED'
      writeFileSync(temporaryJsonPath, JSON.stringify(annotations, null, 2), 'utf8')
      renameSync(temporaryJsonPath, join(root, 'source.json'))
      meta.jsonFilename = 'source.json'
      meta.status = 'ready'
      delete meta.error
      this.writeProject(meta)
      return {
        success: true as const,
        reused: false as const,
        project: this.descriptor(meta),
        corpus: annotations,
      }
    } catch (error) {
      rmSync(temporaryAudioPath, { force: true })
      if (downloadedAudioPath) rmSync(downloadedAudioPath, { force: true })
      rmSync(temporaryJsonPath, { force: true })
      meta.status = 'failed'
      meta.error = error instanceof Error ? error.message : '下载音频失败'
      this.writeProject(meta)
      const errorCode = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
        ? error.code
        : failureCode
      return { success: false as const, code: errorCode, error: meta.error, project: this.descriptor(meta) }
    }
  }

  migrateStorage(nextRoot: string) {
    const currentRoot = resolve(this.getStorageRoot())
    const targetRoot = resolve(nextRoot)
    if (currentRoot === targetRoot) return targetRoot
    ensureDirectory(targetRoot)
    const temporaryRoot = join(targetRoot, `.annotation-migration-${randomUUID()}`)
    ensureDirectory(temporaryRoot)
    const managedFolders = ['projects', 'pending', 'audio-library', 'peaks']
    for (const folder of managedFolders) {
      const source = join(currentRoot, folder)
      if (existsSync(source)) {
        const copied = join(temporaryRoot, folder)
        cpSync(source, copied, { recursive: true, errorOnExist: true })
        verifyTree(source, copied)
      }
    }
    for (const folder of managedFolders) {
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
    for (const folder of ['projects', 'pending', 'audio-library', 'peaks']) {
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
