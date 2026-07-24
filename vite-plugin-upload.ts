import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import type { Plugin, ViteDevServer } from 'vite'
import busboy from 'busboy'

const PROJECT_ROOT = path.dirname(fileURLToPath(import.meta.url))
const UPLOAD_DIR = path.resolve(PROJECT_ROOT, 'public/data')
const AUDIO_DIR = path.resolve(PROJECT_ROOT, 'public/audio')
const OLD_DATA_DIR = path.resolve(PROJECT_ROOT, 'public/old_data')
const OLD_AUDIO_DIR = path.resolve(PROJECT_ROOT, 'public/old_audio')
const HISTORY_UPLOAD_DIR = path.resolve(OLD_DATA_DIR, 'uploads')
const HISTORY_AUDIO_DIR = path.resolve(OLD_AUDIO_DIR, 'uploads')
const HISTORY_FILE = path.resolve(OLD_DATA_DIR, 'history.json')
const AUDIO_HISTORY_FILE = path.resolve(OLD_AUDIO_DIR, 'history.json')

const AUDIO_EXTENSIONS = new Set(['.wav', '.mp3', '.m4a', '.aac', '.ogg', '.flac', '.webm'])
const JSON_CONTENT_TYPE = 'application/json; charset=utf-8'
const praatPeakCache = new Map<string, {
  modifiedAt: number
  size: number
  result: { engine: 'praat'; duration: number; peaks: number[][] }
}>()

type SavedUpload = {
  savedFiles: string[]
  jsonFile?: string
  jsonPath?: string
  audioFile?: string
  audioPath?: string
}

type SavedUploadFile = {
  kind: 'json' | 'audio'
  savedName: string
  sourcePath: string
  publicPath: string
}

type UploadHistoryItem = {
  filename: string
  path: string
  audioFilename?: string
  audioPath?: string
  uploadedAt: string
  committedAt?: string
  variant?: 'source' | 'draft'
  sourceFilename?: string
  sourcePath?: string
}

type AudioHistoryItem = {
  filename: string
  path: string
  jsonFilename: string
  jsonPath: string
  uploadedAt: string
}

function ensureUploadDir() {
  if (!fs.existsSync(UPLOAD_DIR)) {
    fs.mkdirSync(UPLOAD_DIR, { recursive: true })
  }

  if (!fs.existsSync(AUDIO_DIR)) {
    fs.mkdirSync(AUDIO_DIR, { recursive: true })
  }

  if (!fs.existsSync(HISTORY_UPLOAD_DIR)) {
    fs.mkdirSync(HISTORY_UPLOAD_DIR, { recursive: true })
  }

  if (!fs.existsSync(HISTORY_AUDIO_DIR)) {
    fs.mkdirSync(HISTORY_AUDIO_DIR, { recursive: true })
  }
}

function resolveUniquePath(targetPath: string): string {
  if (!fs.existsSync(targetPath)) return targetPath

  const ext = path.extname(targetPath)
  const base = path.basename(targetPath, ext)
  const dir = path.dirname(targetPath)

  let counter = 1
  let candidate: string
  do {
    candidate = path.join(dir, `${base}_(${counter})${ext}`)
    counter += 1
  } while (fs.existsSync(candidate))

  return candidate
}

function createFallbackFilename() {
  return `upload_${Date.now()}`
}

function createExportFilename(sourceFilename: string) {
  const safeSource = path.basename(sourceFilename || 'corpus.json')
  return safeSource || 'corpus.json'
}

function createDraftFilename(sourceFilename: string) {
  const safeSource = path.basename(sourceFilename || 'corpus.json')
  const base = path.basename(safeSource, path.extname(safeSource)) || 'corpus'
  return `${base}_draft.json`
}

function createDraftPathFromSourcePath(sourcePath: string, sourceFilename: string) {
  const targetPath = resolvePublicJsonPath(sourcePath, sourceFilename)
  return path.join(path.dirname(targetPath), createDraftFilename(path.basename(targetPath)))
}

function resolvePublicJsonPath(publicJsonPath: string, fallbackFilename = '') {
  const normalizedPath = publicJsonPath || (fallbackFilename ? toPublicPath('/data/', path.basename(fallbackFilename)) : '')
  const pathname = decodeURIComponent(new URL(normalizedPath, 'http://localhost').pathname)
  const roots = [
    { prefix: '/data/', root: UPLOAD_DIR },
    { prefix: '/old_data/uploads/', root: HISTORY_UPLOAD_DIR },
  ]

  for (const item of roots) {
    if (!pathname.startsWith(item.prefix)) continue

    const relativePath = pathname.slice(item.prefix.length)
    const targetPath = path.resolve(item.root, relativePath)
    if (targetPath === item.root || targetPath.startsWith(item.root + path.sep)) {
      return targetPath
    }
  }

  throw new Error('Invalid JSON path')
}

function parseCorpusWritePayload(chunks: Buffer[]) {
  const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  const turns = Array.isArray(body?.turns) ? body.turns : null
  if (!turns || !turns.every(turn => typeof turn?.text === 'string')) {
    throw new Error('Invalid corpus data')
  }

  return {
    sourceFilename: typeof body?.sourceFilename === 'string' ? body.sourceFilename : 'corpus.json',
    sourcePath: typeof body?.sourcePath === 'string' ? body.sourcePath : '',
    turns,
    sidecar: body?.sidecar && body.sidecar.version === 1 && Array.isArray(body.sidecar.turns)
      ? body.sidecar
      : null,
  }
}

function writeJsonResponse(res: { writeHead: (statusCode: number, headers?: Record<string, string>) => void; end: (chunk?: string) => void }, statusCode: number, payload: unknown) {
  res.writeHead(statusCode, { 'Content-Type': JSON_CONTENT_TYPE })
  res.end(JSON.stringify(payload))
}

function readUploadHistory(): UploadHistoryItem[] {
  if (!fs.existsSync(HISTORY_FILE)) return []

  try {
    const parsed = JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8'))
    if (!Array.isArray(parsed)) return []

    return parsed.filter((item): item is UploadHistoryItem => {
      return (
        typeof item?.filename === 'string' &&
        typeof item?.path === 'string' &&
        typeof item?.uploadedAt === 'string'
      )
    })
  } catch {
    return []
  }
}

function writeUploadHistory(history: UploadHistoryItem[]) {
  fs.writeFileSync(HISTORY_FILE, JSON.stringify(history.slice(0, 50), null, 2), 'utf8')
}

function createDraftHistoryItem(item: UploadHistoryItem): UploadHistoryItem | null {
  try {
    const sourcePath = resolvePublicJsonPath(item.path, item.filename)
    const draftPath = createDraftPathFromSourcePath(item.path, item.filename)

    if (!fs.existsSync(draftPath)) return null

    const filename = path.basename(draftPath)
    const publicPath = draftPath.startsWith(HISTORY_UPLOAD_DIR + path.sep)
      ? toPublicPath('/old_data/uploads/', filename)
      : toPublicPath('/data/', filename)

    return {
      ...item,
      filename,
      path: publicPath,
      uploadedAt: fs.statSync(draftPath).mtime.toISOString(),
      variant: 'draft',
      sourceFilename: path.basename(sourcePath),
      sourcePath: item.path,
    }
  } catch {
    return null
  }
}

function getDisplayUploadHistory() {
  return readUploadHistory().flatMap(item => {
    const sourceItem: UploadHistoryItem = {
      ...item,
      variant: 'source',
    }
    const draftItem = createDraftHistoryItem(item)
    return draftItem ? [draftItem, sourceItem] : [sourceItem]
  })
}

function readAudioHistory(): AudioHistoryItem[] {
  if (!fs.existsSync(AUDIO_HISTORY_FILE)) return []

  try {
    const parsed = JSON.parse(fs.readFileSync(AUDIO_HISTORY_FILE, 'utf8'))
    if (!Array.isArray(parsed)) return []

    return parsed.filter((item): item is AudioHistoryItem => {
      return (
        typeof item?.filename === 'string' &&
        typeof item?.path === 'string' &&
        typeof item?.jsonFilename === 'string' &&
        typeof item?.jsonPath === 'string' &&
        typeof item?.uploadedAt === 'string'
      )
    })
  } catch {
    return []
  }
}

function writeAudioHistory(history: AudioHistoryItem[]) {
  fs.writeFileSync(AUDIO_HISTORY_FILE, JSON.stringify(history.slice(0, 50), null, 2), 'utf8')
}

function getUploadKind(filename: string): SavedUploadFile['kind'] | null {
  const ext = path.extname(filename).toLowerCase()
  if (ext === '.json') return 'json'
  if (AUDIO_EXTENSIONS.has(ext)) return 'audio'
  return null
}

function toPublicPath(directory: string, filename: string) {
  return `${directory}${encodeURIComponent(filename)}`
}

function historyItemMatches(item: UploadHistoryItem, sourcePath: string, sourceFilename: string) {
  const safeFilename = path.basename(sourceFilename || '')
  if (item.path === sourcePath || (safeFilename && item.filename === safeFilename)) {
    return true
  }

  const draftItem = createDraftHistoryItem(item)
  return Boolean(
    draftItem &&
    (draftItem.path === sourcePath || (safeFilename && draftItem.filename === safeFilename)),
  )
}

function findUploadHistoryItem(sourcePath: string, sourceFilename: string) {
  return readUploadHistory().find(item => historyItemMatches(item, sourcePath, sourceFilename)) ?? null
}

function setHistoryCommitState(
  sourcePath: string,
  sourceFilename: string,
  committedAt: string | null,
) {
  let changed = false
  const nextHistory = readUploadHistory().map(item => {
    if (!historyItemMatches(item, sourcePath, sourceFilename)) return item
    changed = true
    return {
      ...item,
      committedAt: committedAt || undefined,
    }
  })

  if (changed) writeUploadHistory(nextHistory)
  return changed
}

function removeCompletedHistory(sourcePath: string, sourceFilename: string) {
  const history = readUploadHistory()
  const matchedItem = history.find(item => historyItemMatches(item, sourcePath, sourceFilename))
  if (!matchedItem) return []

  const draftItem = createDraftHistoryItem(matchedItem)
  const removedPaths = [matchedItem.path, draftItem?.path].filter((item): item is string => Boolean(item))
  const sourceFilePath = resolvePublicJsonPath(matchedItem.path, matchedItem.filename)
  const draftFilePath = createDraftPathFromSourcePath(matchedItem.path, matchedItem.filename)

  for (const filePath of new Set([
    sourceFilePath,
    draftFilePath,
    `${sourceFilePath}.annotation-state.json`,
    `${draftFilePath}.annotation-state.json`,
  ])) {
    const resolvedPath = path.resolve(filePath)
    if (
      (resolvedPath === HISTORY_UPLOAD_DIR || resolvedPath.startsWith(HISTORY_UPLOAD_DIR + path.sep)) &&
      fs.existsSync(resolvedPath)
    ) {
      fs.unlinkSync(resolvedPath)
    }
  }

  writeUploadHistory(history.filter(item => item !== matchedItem))
  writeAudioHistory(
    readAudioHistory().filter(item => {
      return item.jsonPath !== matchedItem.path && item.jsonFilename !== matchedItem.filename
    }),
  )

  return removedPaths
}

function resolvePublicAudioPath(publicAudioPath: string) {
  const pathname = decodeURIComponent(new URL(publicAudioPath, 'http://localhost').pathname)
  const roots = [
    { prefix: '/audio/', root: AUDIO_DIR },
    { prefix: '/old_audio/uploads/', root: HISTORY_AUDIO_DIR },
  ]

  for (const item of roots) {
    if (!pathname.startsWith(item.prefix)) continue

    const relativePath = pathname.slice(item.prefix.length)
    const targetPath = path.resolve(item.root, relativePath)
    if (targetPath === item.root || targetPath.startsWith(item.root + path.sep)) {
      return targetPath
    }
  }

  throw new Error('Invalid audio path')
}

function createPraatPeaks(filePath: string) {
  const stat = fs.statSync(filePath)
  const cached = praatPeakCache.get(filePath)
  if (cached && cached.modifiedAt === stat.mtimeMs && cached.size === stat.size) {
    return Promise.resolve(cached.result)
  }

  const pythonPath = path.resolve(PROJECT_ROOT, '.venv/Scripts/python.exe')
  const scriptPath = path.resolve(PROJECT_ROOT, 'backend/asr/praat_waveform.py')
  const ffmpegPath = path.resolve(PROJECT_ROOT, 'vendor/ffmpeg/ffmpeg.exe')
  if (!fs.existsSync(pythonPath)) {
    return Promise.reject(new Error('尚未安装 Praat 波形后端，请先运行 npm run backend:setup'))
  }

  return new Promise<{ engine: 'praat'; duration: number; peaks: number[][] }>((resolve, reject) => {
    const child = spawn(
      pythonPath,
      [scriptPath, filePath, '--ffmpeg', ffmpegPath],
      { cwd: PROJECT_ROOT, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
    )
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', chunk => { stdout += chunk })
    child.stderr.on('data', chunk => { if (stderr.length < 16_000) stderr += chunk })
    child.once('error', reject)
    child.once('close', code => {
      if (code !== 0) {
        reject(new Error(stderr.trim() || `Praat 波形进程退出，代码：${code}`))
        return
      }
      try {
        const parsed = JSON.parse(stdout) as {
          engine?: unknown
          duration?: unknown
          peaks?: unknown
        }
        if (
          parsed.engine !== 'praat'
          || typeof parsed.duration !== 'number'
          || !Number.isFinite(parsed.duration)
          || parsed.duration <= 0
          || !Array.isArray(parsed.peaks)
          || !parsed.peaks.length
          || parsed.peaks.some(channel => !Array.isArray(channel) || !channel.length)
        ) {
          throw new Error('Praat 返回了无效的波形数据')
        }
        const result = {
          engine: 'praat' as const,
          duration: parsed.duration,
          peaks: parsed.peaks as number[][],
        }
        praatPeakCache.set(filePath, { modifiedAt: stat.mtimeMs, size: stat.size, result })
        resolve(result)
      } catch (error) {
        reject(error instanceof Error ? error : new Error('无法解析 Praat 波形数据'))
      }
    })
  })
}

function rememberHistoryPair(jsonUpload: SavedUploadFile, audioUpload: SavedUploadFile) {
  const uploadedAt = new Date().toISOString()
  const historyJsonPath = resolveUniquePath(path.join(HISTORY_UPLOAD_DIR, jsonUpload.savedName))
  const historyJsonName = path.basename(historyJsonPath)

  fs.copyFileSync(jsonUpload.sourcePath, historyJsonPath)

  const jsonHistoryItem: UploadHistoryItem = {
    filename: historyJsonName,
    path: toPublicPath('/old_data/uploads/', historyJsonName),
    // Audio uploads already have a unique filename in public/audio. Keeping a
    // second full copy here doubles the upload's disk I/O and delays waveform
    // availability without providing additional history value.
    audioFilename: audioUpload.savedName,
    audioPath: audioUpload.publicPath,
    uploadedAt,
  }

  const nextHistory = [
    jsonHistoryItem,
    ...readUploadHistory().filter(item => item.filename !== historyJsonName),
  ]

  const nextAudioHistory = [
    {
      filename: audioUpload.savedName,
      path: audioUpload.publicPath,
      jsonFilename: historyJsonName,
      jsonPath: toPublicPath('/old_data/uploads/', historyJsonName),
      uploadedAt,
    },
    ...readAudioHistory().filter(item => item.filename !== audioUpload.savedName),
  ]

  writeUploadHistory(nextHistory)
  writeAudioHistory(nextAudioHistory)

  return jsonHistoryItem
}

function rememberHistoryPairByName(jsonFile: string, audioFile: string) {
  const safeJsonFile = path.basename(jsonFile)
  const safeAudioFile = path.basename(audioFile)
  const jsonPath = path.join(UPLOAD_DIR, safeJsonFile)
  const audioPath = path.join(AUDIO_DIR, safeAudioFile)

  if (!fs.existsSync(jsonPath)) {
    throw new Error('未找到已上传的 JSON 文件')
  }

  if (!fs.existsSync(audioPath)) {
    throw new Error('未找到已上传的音频文件')
  }

  return rememberHistoryPair(
    {
      kind: 'json',
      savedName: safeJsonFile,
      sourcePath: jsonPath,
      publicPath: toPublicPath('/data/', safeJsonFile),
    },
    {
      kind: 'audio',
      savedName: safeAudioFile,
      sourcePath: audioPath,
      publicPath: toPublicPath('/audio/', safeAudioFile),
    },
  )
}

function saveIncomingFile(fileStream: NodeJS.ReadableStream, originalName: string) {
  const safeName = path.basename(originalName || createFallbackFilename())
  const kind = getUploadKind(safeName)

  if (!kind) {
    fileStream.resume()
    return Promise.reject(new Error('仅支持上传 JSON 文件和音频文件'))
  }

  const targetDirectory = kind === 'audio' ? AUDIO_DIR : UPLOAD_DIR
  const publicDirectory = kind === 'audio' ? '/audio/' : '/data/'
  const targetPath = resolveUniquePath(path.join(targetDirectory, safeName))
  const savedName = path.basename(targetPath)
  const writeStream = fs.createWriteStream(targetPath)

  return new Promise<SavedUploadFile>((resolve, reject) => {
    fileStream.on('error', reject)
    writeStream.on('error', reject)
    writeStream.on('finish', () => {
      resolve({
        kind,
        savedName,
        sourcePath: targetPath,
        publicPath: toPublicPath(publicDirectory, savedName),
      })
    })
    fileStream.pipe(writeStream)
  })
}

function handleUpload(req: NodeJS.ReadableStream & { headers: Record<string, string | string[] | undefined> }): Promise<SavedUpload> {
  return new Promise((resolve, reject) => {
    ensureUploadDir()

    const pendingWrites: Promise<SavedUploadFile>[] = []
    let uploadKind: 'json' | 'audio' | '' = ''
    const bb = busboy({ headers: req.headers, defParamCharset: 'utf8' })

    bb.on('file', (_fieldname, fileStream, info) => {
      pendingWrites.push(saveIncomingFile(fileStream, info.filename))
    })

    bb.on('field', (fieldname, value) => {
      if (fieldname === 'kind' && (value === 'json' || value === 'audio')) {
        uploadKind = value
      }
    })

    bb.on('finish', async () => {
      try {
        const savedUploads = await Promise.all(pendingWrites)
        const jsonUploads = savedUploads.filter(item => item.kind === 'json')
        const audioUploads = savedUploads.filter(item => item.kind === 'audio')

        if (uploadKind === 'json') {
          if (jsonUploads.length !== 1 || audioUploads.length !== 0) {
            throw new Error('请选择且仅上传 1 个 JSON 文件')
          }

          const jsonUpload = jsonUploads[0]
          resolve({
            savedFiles: [jsonUpload.savedName],
            jsonFile: jsonUpload.savedName,
            jsonPath: jsonUpload.publicPath,
          })
          return
        }

        if (uploadKind === 'audio') {
          if (audioUploads.length !== 1 || jsonUploads.length !== 0) {
            throw new Error('请选择且仅上传 1 个音频文件')
          }

          const audioUpload = audioUploads[0]
          resolve({
            savedFiles: [audioUpload.savedName],
            audioFile: audioUpload.savedName,
            audioPath: audioUpload.publicPath,
          })
          return
        }

        if (jsonUploads.length !== 1 || audioUploads.length !== 1) {
          throw new Error('请分别上传 1 个 JSON 文件和 1 个音频文件')
        }

        const jsonUpload = jsonUploads[0]
        const audioUpload = audioUploads[0]
        rememberHistoryPair(jsonUpload, audioUpload)

        resolve({
          savedFiles: savedUploads.map(item => item.savedName),
          jsonFile: jsonUpload.savedName,
          jsonPath: jsonUpload.publicPath,
          audioFile: audioUpload.savedName,
          audioPath: audioUpload.publicPath,
        })
      } catch (err) {
        reject(err)
      }
    })

    bb.on('error', reject)
    req.pipe(bb)
  })
}

export function uploadPlugin(): Plugin {
  return {
    name: 'vite-plugin-upload',
    configureServer(server: ViteDevServer) {
      server.middlewares.use('/old_data/history.json', (req, res, next) => {
        if (req.method !== 'GET') return next()

        writeJsonResponse(res, 200, getDisplayUploadHistory())
      })

      server.middlewares.use('/api/audio/peaks', async (req, res, next) => {
        if (req.method !== 'GET') return next()

        try {
          const requestUrl = new URL(req.url ?? '/', 'http://localhost')
          const publicAudioPath = requestUrl.searchParams.get('path') ?? ''
          const audioPath = resolvePublicAudioPath(publicAudioPath)

          if (!fs.existsSync(audioPath)) {
            throw new Error('Audio file not found')
          }

          const result = await createPraatPeaks(audioPath)

          writeJsonResponse(res, 200, {
            success: true,
            engine: result.engine,
            duration: result.duration,
            peaks: result.peaks,
          })
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : 'Failed to generate audio peaks'
          writeJsonResponse(res, 400, {
            success: false,
            error: message,
          })
        }
      })

      server.middlewares.use('/api/corpus/export', (req, res, next) => {
        if (req.method !== 'POST') return next()

        const chunks: Buffer[] = []
        req.on('data', chunk => {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
        })
        req.on('end', () => {
          try {
            const { sourceFilename, sourcePath, turns } = parseCorpusWritePayload(chunks)
            const historyItem = findUploadHistoryItem(sourcePath, sourceFilename)

            if (historyItem && !historyItem.committedAt) {
              throw new Error('请先提交修改后再导出 JSON')
            }

            ensureUploadDir()
            const filename = createExportFilename(sourceFilename)
            fs.writeFileSync(path.join(UPLOAD_DIR, filename), JSON.stringify(turns, null, 2), 'utf8')
            const sourceFilePath = resolvePublicJsonPath(sourcePath, sourceFilename)
            const draftFilePath = createDraftPathFromSourcePath(sourcePath, sourceFilename)
            fs.rmSync(`${sourceFilePath}.annotation-state.json`, { force: true })
            fs.rmSync(`${draftFilePath}.annotation-state.json`, { force: true })
            const removedHistoryPaths = removeCompletedHistory(sourcePath, sourceFilename)

            writeJsonResponse(res, 200, {
              success: true,
              filename,
              path: toPublicPath('/data/', filename),
              historyCleared: true,
              removedHistoryPaths,
            })
          } catch (err: unknown) {
            const message = err instanceof Error ? err.message : 'JSON export failed'
            writeJsonResponse(res, 500, { success: false, error: message })
          }
        })
        req.on('error', next)
      })

      server.middlewares.use('/api/corpus/draft', (req, res, next) => {
        if (req.method !== 'POST') return next()

        const chunks: Buffer[] = []
        req.on('data', chunk => {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
        })
        req.on('end', () => {
          try {
            const { sourceFilename, sourcePath, turns, sidecar } = parseCorpusWritePayload(chunks)

            ensureUploadDir()
            const historyItem = findUploadHistoryItem(sourcePath, sourceFilename)
            const draftPath = historyItem
              ? createDraftPathFromSourcePath(historyItem.path, historyItem.filename)
              : createDraftPathFromSourcePath(sourcePath, sourceFilename)
            const filename = path.basename(draftPath)
            fs.writeFileSync(draftPath, JSON.stringify(turns, null, 2), 'utf8')
            if (sidecar) {
              fs.writeFileSync(`${draftPath}.annotation-state.json`, JSON.stringify(sidecar, null, 2), 'utf8')
            }
            const publicPath = draftPath.startsWith(HISTORY_UPLOAD_DIR + path.sep)
              ? toPublicPath('/old_data/uploads/', filename)
              : toPublicPath('/data/', filename)
            setHistoryCommitState(sourcePath, sourceFilename, null)

            writeJsonResponse(res, 200, {
              success: true,
              filename,
              path: publicPath,
            })
          } catch (err: unknown) {
            const message = err instanceof Error ? err.message : 'JSON draft save failed'
            writeJsonResponse(res, 500, { success: false, error: message })
          }
        })
        req.on('error', next)
      })

      server.middlewares.use('/api/corpus/commit', (req, res, next) => {
        if (req.method !== 'POST') return next()

        const chunks: Buffer[] = []
        req.on('data', chunk => {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
        })
        req.on('end', () => {
          try {
            const { sourceFilename, sourcePath, turns, sidecar } = parseCorpusWritePayload(chunks)
            const historyItem = findUploadHistoryItem(sourcePath, sourceFilename)
            const targetPath = resolvePublicJsonPath(sourcePath, sourceFilename)
            const draftPath = historyItem
              ? createDraftPathFromSourcePath(historyItem.path, historyItem.filename)
              : createDraftPathFromSourcePath(sourcePath, sourceFilename)

            ensureUploadDir()
            fs.writeFileSync(draftPath, JSON.stringify(turns, null, 2), 'utf8')
            if (sidecar) {
              fs.writeFileSync(`${draftPath}.annotation-state.json`, JSON.stringify(sidecar, null, 2), 'utf8')
            }
            if (draftPath !== targetPath) {
              fs.copyFileSync(draftPath, targetPath)
              if (sidecar) {
                fs.copyFileSync(`${draftPath}.annotation-state.json`, `${targetPath}.annotation-state.json`)
              }
            }
            if (historyItem) {
              const historySourcePath = resolvePublicJsonPath(historyItem.path, historyItem.filename)
              if (historySourcePath !== targetPath) {
                fs.copyFileSync(draftPath, historySourcePath)
                if (sidecar) {
                  fs.copyFileSync(
                    `${draftPath}.annotation-state.json`,
                    `${historySourcePath}.annotation-state.json`,
                  )
                }
              }
            }

            const filename = path.basename(targetPath)
            const publicPath = targetPath.startsWith(HISTORY_UPLOAD_DIR + path.sep)
              ? toPublicPath('/old_data/uploads/', filename)
              : toPublicPath('/data/', filename)
            const committedAt = new Date().toISOString()
            setHistoryCommitState(sourcePath, sourceFilename, committedAt)

            writeJsonResponse(res, 200, {
              success: true,
              filename,
              path: publicPath,
              committedAt,
            })
          } catch (err: unknown) {
            const message = err instanceof Error ? err.message : 'JSON commit failed'
            writeJsonResponse(res, 500, { success: false, error: message })
          }
        })
        req.on('error', next)
      })

      server.middlewares.use('/api/upload/pair', async (req, res, next) => {
        if (req.method !== 'POST') {
          return next()
        }

        try {
          const chunks: Buffer[] = []
          req.on('data', chunk => {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
          })
          req.on('end', () => {
            try {
              const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
              const jsonFile = typeof body?.jsonFile === 'string' ? body.jsonFile : ''
              const audioFile = typeof body?.audioFile === 'string' ? body.audioFile : ''

              if (!jsonFile || !audioFile) {
                throw new Error('缺少 JSON 或音频文件名')
              }

              const historyItem = rememberHistoryPairByName(jsonFile, audioFile)

              writeJsonResponse(res, 200, {
                success: true,
                data: {
                  files: [historyItem.filename, historyItem.audioFilename],
                  directory: '/data/',
                  audioDirectory: '/audio/',
                  historyDirectory: '/old_data/uploads/',
                  audioHistoryDirectory: '/old_audio/uploads/',
                  jsonFile,
                  jsonPath: toPublicPath('/data/', path.basename(jsonFile)),
                  audioFile,
                  audioPath: toPublicPath('/audio/', path.basename(audioFile)),
                },
              })
            } catch (err: unknown) {
              const message = err instanceof Error ? err.message : '保存历史记录失败'
              console.error('[upload-plugin] 保存历史记录失败:', message)
              writeJsonResponse(res, 500, {
                success: false,
                error: message,
              })
            }
          })
          req.on('error', err => {
            throw err
          })
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : '保存历史记录失败'
          console.error('[upload-plugin] 保存历史记录失败:', message)
          writeJsonResponse(res, 500, {
            success: false,
            error: message,
          })
        }
      })

      server.middlewares.use('/api/upload', async (req, res, next) => {
        if (req.method !== 'POST') {
          return next()
        }

        try {
          const result = await handleUpload(req)

          writeJsonResponse(res, 200, {
            success: true,
            data: {
              files: result.savedFiles,
              directory: '/data/',
              audioDirectory: '/audio/',
              historyDirectory: '/old_data/uploads/',
              audioHistoryDirectory: '/old_audio/uploads/',
              jsonFile: result.jsonFile,
              jsonPath: result.jsonPath,
              audioFile: result.audioFile,
              audioPath: result.audioPath,
            },
          })
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : '上传失败'
          console.error('[upload-plugin] 上传失败:', message)
          writeJsonResponse(res, 500, {
            success: false,
            error: message,
          })
        }
      })
    },
  }
}
