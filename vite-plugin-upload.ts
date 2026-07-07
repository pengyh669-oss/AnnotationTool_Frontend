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

function rememberHistoryPair(jsonUpload: SavedUploadFile, audioUpload: SavedUploadFile) {
  const uploadedAt = new Date().toISOString()
  const historyJsonPath = resolveUniquePath(path.join(HISTORY_UPLOAD_DIR, jsonUpload.savedName))
  const historyAudioPath = resolveUniquePath(path.join(HISTORY_AUDIO_DIR, audioUpload.savedName))
  const historyJsonName = path.basename(historyJsonPath)
  const historyAudioName = path.basename(historyAudioPath)

  fs.copyFileSync(jsonUpload.sourcePath, historyJsonPath)
  fs.copyFileSync(audioUpload.sourcePath, historyAudioPath)

  const jsonHistoryItem: UploadHistoryItem = {
    filename: historyJsonName,
    path: toPublicPath('/old_data/uploads/', historyJsonName),
    audioFilename: historyAudioName,
    audioPath: toPublicPath('/old_audio/uploads/', historyAudioName),
    uploadedAt,
  }

  const nextHistory = [
    jsonHistoryItem,
    ...readUploadHistory().filter(item => item.filename !== historyJsonName),
  ]

  const nextAudioHistory = [
    {
      filename: historyAudioName,
      path: toPublicPath('/old_audio/uploads/', historyAudioName),
      jsonFilename: historyJsonName,
      jsonPath: toPublicPath('/old_data/uploads/', historyJsonName),
      uploadedAt,
    },
    ...readAudioHistory().filter(item => item.filename !== historyAudioName),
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
    const bb = busboy({ headers: req.headers })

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

              res.writeHead(200, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({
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
              }))
            } catch (err: unknown) {
              const message = err instanceof Error ? err.message : '保存历史记录失败'
              console.error('[upload-plugin] 保存历史记录失败:', message)
              res.writeHead(500, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({
                success: false,
                error: message,
              }))
            }
          })
          req.on('error', err => {
            throw err
          })
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : '保存历史记录失败'
          console.error('[upload-plugin] 保存历史记录失败:', message)
          res.writeHead(500, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({
            success: false,
            error: message,
          }))
        }
      })

      server.middlewares.use('/api/upload', async (req, res, next) => {
        if (req.method !== 'POST') {
          return next()
        }

        try {
          const result = await handleUpload(req)

          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({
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
          }))
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : '上传失败'
          console.error('[upload-plugin] 上传失败:', message)
          res.writeHead(500, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({
            success: false,
            error: message,
          }))
        }
      })
    },
  }
}
