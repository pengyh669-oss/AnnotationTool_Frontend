import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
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
const WAV_PEAKS_PER_SECOND = 4
const WAV_MIN_PEAKS = 800
const WAV_MAX_PEAKS = 8000
const WAV_SAMPLES_PER_BUCKET = 24
const wavPeakCache = new Map<string, { modifiedAt: number; size: number; result: { duration: number; peaks: number[][] } }>()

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

function readWavSample(buffer: Buffer, offset: number, audioFormat: number, bitsPerSample: number) {
  if (audioFormat === 1) {
    if (bitsPerSample === 8) return (buffer.readUInt8(offset) - 128) / 128
    if (bitsPerSample === 16) return buffer.readInt16LE(offset) / 32768
    if (bitsPerSample === 24) return (buffer.readIntLE(offset, 3)) / 8388608
    if (bitsPerSample === 32) return buffer.readInt32LE(offset) / 2147483648
  }

  if (audioFormat === 3 && bitsPerSample === 32) {
    return buffer.readFloatLE(offset)
  }

  throw new Error('Unsupported WAV format')
}

function createWavPeaks(filePath: string) {
  const stat = fs.statSync(filePath)
  const cached = wavPeakCache.get(filePath)
  if (cached && cached.modifiedAt === stat.mtimeMs && cached.size === stat.size) {
    return cached.result
  }

  const buffer = fs.readFileSync(filePath)

  if (buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('Only WAV peak generation is supported')
  }

  let audioFormat = 0
  let channels = 0
  let sampleRate = 0
  let byteRate = 0
  let blockAlign = 0
  let bitsPerSample = 0
  let dataOffset = 0
  let dataSize = 0
  let offset = 12

  while (offset + 8 <= buffer.length) {
    const chunkId = buffer.toString('ascii', offset, offset + 4)
    const chunkSize = buffer.readUInt32LE(offset + 4)
    const chunkStart = offset + 8

    if (chunkId === 'fmt ') {
      audioFormat = buffer.readUInt16LE(chunkStart)
      channels = buffer.readUInt16LE(chunkStart + 2)
      sampleRate = buffer.readUInt32LE(chunkStart + 4)
      byteRate = buffer.readUInt32LE(chunkStart + 8)
      blockAlign = buffer.readUInt16LE(chunkStart + 12)
      bitsPerSample = buffer.readUInt16LE(chunkStart + 14)
    } else if (chunkId === 'data') {
      dataOffset = chunkStart
      dataSize = chunkSize
    }

    offset = chunkStart + chunkSize + (chunkSize % 2)
  }

  if (!channels || !sampleRate || !byteRate || !blockAlign || !bitsPerSample || !dataOffset || !dataSize) {
    throw new Error('Invalid WAV file')
  }

  const totalFrames = Math.floor(dataSize / blockAlign)
  const duration = dataSize / byteRate
  const bytesPerSample = bitsPerSample / 8
  // The waveform is only 62px high.  A few peaks per second is visually
  // indistinguishable from the old 12 peaks/sec setting, but is much faster
  // to calculate and substantially smaller to transfer to the renderer.
  const peakLength = Math.min(WAV_MAX_PEAKS, Math.max(WAV_MIN_PEAKS, Math.ceil(duration * WAV_PEAKS_PER_SECOND)))
  const peaks = Array.from({ length: channels }, () => new Array<number>(peakLength).fill(0))

  for (let index = 0; index < peakLength; index += 1) {
    const startFrame = Math.floor((index * totalFrames) / peakLength)
    const endFrame = Math.max(startFrame + 1, Math.floor(((index + 1) * totalFrames) / peakLength))
    const step = Math.max(1, Math.floor((endFrame - startFrame) / WAV_SAMPLES_PER_BUCKET))

    for (let channel = 0; channel < channels; channel += 1) {
      let selectedSample = 0

      for (let frame = startFrame; frame < endFrame; frame += step) {
        const sampleOffset = dataOffset + frame * blockAlign + channel * bytesPerSample
        if (sampleOffset + bytesPerSample > buffer.length) break

        const sample = readWavSample(buffer, sampleOffset, audioFormat, bitsPerSample)
        if (Math.abs(sample) > Math.abs(selectedSample)) {
          selectedSample = sample
        }
      }

      peaks[channel][index] = Math.max(-1, Math.min(1, Math.round(selectedSample * 10000) / 10000))
    }
  }

  const result = { duration, peaks }
  wavPeakCache.set(filePath, { modifiedAt: stat.mtimeMs, size: stat.size, result })
  return result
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

      server.middlewares.use('/api/audio/peaks', (req, res, next) => {
        if (req.method !== 'GET') return next()

        try {
          const requestUrl = new URL(req.url ?? '/', 'http://localhost')
          const publicAudioPath = requestUrl.searchParams.get('path') ?? ''
          const audioPath = resolvePublicAudioPath(publicAudioPath)

          if (!fs.existsSync(audioPath)) {
            throw new Error('Audio file not found')
          }

          const result = createWavPeaks(audioPath)

          writeJsonResponse(res, 200, {
            success: true,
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
