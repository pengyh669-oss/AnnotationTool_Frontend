import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, openSync, closeSync, readSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'

export type AudioPeaksState = 'processing' | 'ready' | 'failed'
export type AudioPeaksQuality = 'none' | 'coarse' | 'final'

export type AudioPeaksSnapshot = {
  audioId: string
  state: AudioPeaksState
  quality: AudioPeaksQuality
  duration?: number
  peaks?: number[][]
  error?: string
}

type AudioProbe = {
  duration: number
  channels: number
}

type PeaksCache = {
  version: 1
  audioId: string
  duration: number
  channels: number
  peaks: number[][]
  sourceSize: number
  createdAt: string
}

type PeakJob = {
  audioId: string
  filePath: string
  sourceSize: number
  cancelled: boolean
  child: ChildProcessWithoutNullStreams | null
  coarse?: AudioPeaksSnapshot
}

type WavInfo = {
  audioFormat: number
  channels: number
  sampleRate: number
  byteRate: number
  blockAlign: number
  bitsPerSample: number
  dataOffset: number
  dataSize: number
}

const CACHE_VERSION = 1
const COARSE_POINTS = 256
const COARSE_WINDOW_BYTES = 16 * 1024
const FINAL_SAMPLE_RATE = 2000
const FINAL_PEAKS_PER_SECOND = 4
const FINAL_MIN_PEAKS = 800
const FINAL_MAX_PEAKS = 8000

function ensureDirectory(path: string) {
  if (!existsSync(path)) mkdirSync(path, { recursive: true })
}

function readWavSample(buffer: Buffer, offset: number, audioFormat: number, bitsPerSample: number) {
  if (audioFormat === 1) {
    if (bitsPerSample === 8) return (buffer.readUInt8(offset) - 128) / 128
    if (bitsPerSample === 16) return buffer.readInt16LE(offset) / 32768
    if (bitsPerSample === 24) return buffer.readIntLE(offset, 3) / 8388608
    if (bitsPerSample === 32) return buffer.readInt32LE(offset) / 2147483648
  }
  if (audioFormat === 3 && bitsPerSample === 32) return buffer.readFloatLE(offset)
  throw new Error('暂不支持该 WAV 编码')
}

export function readWavInfo(filePath: string): WavInfo {
  const file = openSync(filePath, 'r')
  try {
    const header = Buffer.alloc(12)
    if (readSync(file, header, 0, header.length, 0) !== header.length
      || header.toString('ascii', 0, 4) !== 'RIFF'
      || header.toString('ascii', 8, 12) !== 'WAVE') {
      throw new Error('只支持 WAV 波形计算')
    }

    const fileSize = statSync(filePath).size
    const chunkHeader = Buffer.alloc(8)
    let audioFormat = 0
    let channels = 0
    let sampleRate = 0
    let byteRate = 0
    let blockAlign = 0
    let bitsPerSample = 0
    let dataOffset = 0
    let dataSize = 0
    let position = 12

    while (position + 8 <= fileSize) {
      if (readSync(file, chunkHeader, 0, chunkHeader.length, position) !== chunkHeader.length) break
      const chunkId = chunkHeader.toString('ascii', 0, 4)
      const chunkSize = chunkHeader.readUInt32LE(4)
      const chunkStart = position + 8

      if (chunkId === 'fmt ') {
        if (chunkSize < 16) throw new Error('无效的 WAV fmt 数据')
        const format = Buffer.alloc(16)
        if (readSync(file, format, 0, format.length, chunkStart) !== format.length) throw new Error('无法读取 WAV fmt 数据')
        audioFormat = format.readUInt16LE(0)
        channels = format.readUInt16LE(2)
        sampleRate = format.readUInt32LE(4)
        byteRate = format.readUInt32LE(8)
        blockAlign = format.readUInt16LE(12)
        bitsPerSample = format.readUInt16LE(14)
      } else if (chunkId === 'data') {
        dataOffset = chunkStart
        dataSize = Math.min(chunkSize, fileSize - chunkStart)
        break
      }

      position = chunkStart + chunkSize + (chunkSize % 2)
    }

    if (!audioFormat || !channels || !sampleRate || !byteRate || !blockAlign || !bitsPerSample || !dataOffset || !dataSize) {
      throw new Error('无效的 WAV 文件')
    }
    return { audioFormat, channels, sampleRate, byteRate, blockAlign, bitsPerSample, dataOffset, dataSize }
  } finally {
    closeSync(file)
  }
}

export async function createSparseWavPeaks(filePath: string): Promise<{ duration: number; peaks: number[][] }> {
  const info = readWavInfo(filePath)
  const totalFrames = Math.floor(info.dataSize / info.blockAlign)
  const duration = info.dataSize / info.byteRate
  const pointCount = Math.max(1, Math.min(COARSE_POINTS, totalFrames))
  const outputChannels = Math.min(2, info.channels)
  const bytesPerSample = info.bitsPerSample / 8
  const windowFrames = Math.max(1, Math.min(
    Math.floor(COARSE_WINDOW_BYTES / info.blockAlign),
    Math.floor(totalFrames / pointCount) || 1,
  ))
  const buffer = Buffer.alloc(windowFrames * info.blockAlign)
  const peaks = Array.from({ length: outputChannels }, () => new Array<number>(pointCount).fill(0))
  const file = await open(filePath, 'r')

  try {
    for (let point = 0; point < pointCount; point += 1) {
      const centerFrame = Math.floor(((point + 0.5) * totalFrames) / pointCount)
      const startFrame = Math.max(0, Math.min(totalFrames - windowFrames, centerFrame - Math.floor(windowFrames / 2)))
      const { bytesRead } = await file.read(buffer, 0, buffer.length, info.dataOffset + startFrame * info.blockAlign)
      const framesRead = Math.floor(bytesRead / info.blockAlign)

      for (let frame = 0; frame < framesRead; frame += 1) {
        const frameOffset = frame * info.blockAlign
        for (let channel = 0; channel < outputChannels; channel += 1) {
          const sample = readWavSample(buffer, frameOffset + channel * bytesPerSample, info.audioFormat, info.bitsPerSample)
          if (Math.abs(sample) > Math.abs(peaks[channel][point])) peaks[channel][point] = sample
        }
      }
    }
  } finally {
    await file.close()
  }

  for (const channel of peaks) {
    for (let index = 0; index < channel.length; index += 1) {
      channel[index] = Math.max(-1, Math.min(1, Math.round(channel[index] * 10000) / 10000))
    }
  }
  return { duration, peaks }
}

function collectProcessOutput(command: string, args: string[]) {
  return new Promise<string>((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', chunk => { stdout += chunk })
    child.stderr.on('data', chunk => { if (stderr.length < 16_000) stderr += chunk })
    child.once('error', reject)
    child.once('close', code => {
      if (code === 0) resolve(stdout)
      else reject(new Error(stderr.trim() || `音频工具退出，代码：${code}`))
    })
  })
}

export async function probeAudio(ffprobePath: string, filePath: string): Promise<AudioProbe> {
  const output = await collectProcessOutput(ffprobePath, [
    '-v', 'error',
    '-select_streams', 'a:0',
    '-show_entries', 'stream=channels:format=duration',
    '-of', 'json',
    filePath,
  ])
  const parsed = JSON.parse(output) as { streams?: Array<{ channels?: number }>; format?: { duration?: string } }
  const duration = Number(parsed.format?.duration)
  const channels = Math.max(1, Math.min(2, Number(parsed.streams?.[0]?.channels) || 1))
  if (!Number.isFinite(duration) || duration <= 0) throw new Error('无法获得音频时长')
  return { duration, channels }
}

async function generateFinalPeaks(
  job: PeakJob,
  ffmpegPath: string,
  probe: AudioProbe,
): Promise<{ duration: number; channels: number; peaks: number[][] }> {
  const peakCount = Math.min(FINAL_MAX_PEAKS, Math.max(FINAL_MIN_PEAKS, Math.ceil(probe.duration * FINAL_PEAKS_PER_SECOND)))
  const totalFrames = Math.max(1, Math.ceil(probe.duration * FINAL_SAMPLE_RATE))
  const peaks = Array.from({ length: probe.channels }, () => new Array<number>(peakCount).fill(0))

  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegPath, [
      '-v', 'error',
      '-i', job.filePath,
      '-map', '0:a:0',
      '-vn',
      '-ac', String(probe.channels),
      '-ar', String(FINAL_SAMPLE_RATE),
      '-f', 's16le',
      'pipe:1',
    ], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    job.child = child

    const frameBytes = probe.channels * 2
    let frameIndex = 0
    let remainder = Buffer.alloc(0)
    let stderr = ''

    child.stderr.setEncoding('utf8')
    child.stderr.on('data', chunk => { if (stderr.length < 16_000) stderr += chunk })
    child.stdout.on('data', rawChunk => {
      if (job.cancelled) return
      const chunk = remainder.length ? Buffer.concat([remainder, rawChunk]) : rawChunk
      const completeBytes = chunk.length - (chunk.length % frameBytes)

      for (let offset = 0; offset < completeBytes; offset += frameBytes) {
        const peakIndex = Math.min(peakCount - 1, Math.floor((frameIndex / totalFrames) * peakCount))
        for (let channel = 0; channel < probe.channels; channel += 1) {
          const sample = chunk.readInt16LE(offset + channel * 2) / 32768
          if (Math.abs(sample) > Math.abs(peaks[channel][peakIndex])) peaks[channel][peakIndex] = sample
        }
        frameIndex += 1
      }
      remainder = completeBytes < chunk.length ? Buffer.from(chunk.subarray(completeBytes)) : Buffer.alloc(0)
    })
    child.once('error', reject)
    child.once('close', code => {
      job.child = null
      if (job.cancelled) {
        reject(new Error('波形任务已取消'))
        return
      }
      if (code !== 0) {
        reject(new Error(stderr.trim() || `FFmpeg 退出，代码：${code}`))
        return
      }
      for (const channel of peaks) {
        for (let index = 0; index < channel.length; index += 1) {
          channel[index] = Math.max(-1, Math.min(1, Math.round(channel[index] * 10000) / 10000))
        }
      }
      resolve({ duration: probe.duration, channels: probe.channels, peaks })
    })
  })
}

export class AudioPeaksService extends EventEmitter {
  private readonly jobs = new Map<string, PeakJob>()
  private readonly queue: PeakJob[] = []
  private readonly failures = new Map<string, string>()
  private activeJob: PeakJob | null = null

  constructor(
    private readonly getStorageRoot: () => string,
    private readonly getToolPaths: () => { ffmpeg: string; ffprobe: string },
  ) {
    super()
  }

  private peaksRoot() {
    const root = join(this.getStorageRoot(), 'peaks')
    ensureDirectory(root)
    return root
  }

  private cachePath(audioId: string) {
    if (!/^[a-f0-9]{64}$/i.test(audioId)) throw new Error('无效的音频 ID')
    return join(this.peaksRoot(), `${audioId}.json`)
  }

  private readCache(audioId: string, sourceSize: number): AudioPeaksSnapshot | null {
    try {
      const parsed = JSON.parse(readFileSync(this.cachePath(audioId), 'utf8')) as PeaksCache
      if (parsed.version !== CACHE_VERSION || parsed.audioId !== audioId || parsed.sourceSize !== sourceSize) return null
      if (!Number.isFinite(parsed.duration) || parsed.duration <= 0 || !Array.isArray(parsed.peaks) || !parsed.peaks.length) return null
      return { audioId, state: 'ready', quality: 'final', duration: parsed.duration, peaks: parsed.peaks }
    } catch {
      return null
    }
  }

  private writeCache(job: PeakJob, result: { duration: number; channels: number; peaks: number[][] }) {
    const target = this.cachePath(job.audioId)
    const temporary = `${target}.${process.pid}.${Date.now()}.tmp`
    const cache: PeaksCache = {
      version: CACHE_VERSION,
      audioId: job.audioId,
      duration: result.duration,
      channels: result.channels,
      peaks: result.peaks,
      sourceSize: job.sourceSize,
      createdAt: new Date().toISOString(),
    }
    writeFileSync(temporary, JSON.stringify(cache), 'utf8')
    renameSync(temporary, target)
  }

  cleanupTemporaryFiles() {
    const root = this.peaksRoot()
    for (const name of readdirSync(root)) {
      if (name.endsWith('.tmp')) rmSync(join(root, name), { force: true })
    }
  }

  schedule(audioId: string, filePath: string) {
    const sourceSize = statSync(filePath).size
    if (this.readCache(audioId, sourceSize) || this.jobs.has(audioId) || this.failures.has(audioId)) return
    const job: PeakJob = { audioId, filePath, sourceSize, cancelled: false, child: null }
    this.jobs.set(audioId, job)
    this.queue.push(job)
    void this.pump()
  }

  async snapshot(audioId: string, filePath: string): Promise<AudioPeaksSnapshot> {
    const sourceSize = statSync(filePath).size
    const cached = this.readCache(audioId, sourceSize)
    if (cached) return cached

    let coarse: AudioPeaksSnapshot | undefined
    if (extname(filePath).toLowerCase() === '.wav') {
      try {
        const result = await createSparseWavPeaks(filePath)
        coarse = { audioId, state: 'processing', quality: 'coarse', duration: result.duration, peaks: result.peaks }
      } catch {
        // FFmpeg may still be able to decode WAV variants not supported by the sparse reader.
      }
    }

    const cachedAfterRead = this.readCache(audioId, sourceSize)
    if (cachedAfterRead) return cachedAfterRead

    const failure = this.failures.get(audioId)
    if (failure) return { ...(coarse ?? { audioId, quality: 'none' as const }), state: 'failed', error: failure }

    this.schedule(audioId, filePath)
    const job = this.jobs.get(audioId)
    if (job && coarse) job.coarse = coarse
    return coarse ?? { audioId, state: 'processing', quality: 'none' }
  }

  cancelAndRemove(audioId: string) {
    const job = this.jobs.get(audioId)
    if (job) {
      job.cancelled = true
      job.child?.kill()
      this.jobs.delete(audioId)
    }
    this.failures.delete(audioId)
    rmSync(this.cachePath(audioId), { force: true })
  }

  async cancelAll() {
    const exits: Array<Promise<void>> = []
    for (const job of this.jobs.values()) {
      job.cancelled = true
      if (job.child) {
        exits.push(new Promise(resolveExit => job.child?.once('close', () => resolveExit())))
        job.child.kill()
      }
    }
    this.jobs.clear()
    this.queue.length = 0
    await Promise.all(exits)
  }

  shutdown() {
    void this.cancelAll()
  }

  private async pump() {
    if (this.activeJob) return
    const job = this.queue.shift()
    if (!job) return
    if (job.cancelled || this.jobs.get(job.audioId) !== job) {
      void this.pump()
      return
    }

    this.activeJob = job
    try {
      const tools = this.getToolPaths()
      if (!existsSync(tools.ffmpeg) || !existsSync(tools.ffprobe)) throw new Error('未找到随应用提供的 FFmpeg/ffprobe')
      const probe = await probeAudio(tools.ffprobe, job.filePath)
      if (job.cancelled) return
      const result = await generateFinalPeaks(job, tools.ffmpeg, probe)
      if (job.cancelled) return
      this.writeCache(job, result)
      this.failures.delete(job.audioId)
      this.emit('updated', job.audioId, {
        audioId: job.audioId,
        state: 'ready',
        quality: 'final',
        duration: result.duration,
        peaks: result.peaks,
      } satisfies AudioPeaksSnapshot)
    } catch (error) {
      if (!job.cancelled) {
        const message = error instanceof Error ? error.message : '波形生成失败'
        this.failures.set(job.audioId, message)
        this.emit('updated', job.audioId, {
          ...(job.coarse ?? { audioId: job.audioId, quality: 'none' as const }),
          state: 'failed',
          error: message,
        } satisfies AudioPeaksSnapshot)
      }
    } finally {
      if (this.jobs.get(job.audioId) === job) this.jobs.delete(job.audioId)
      this.activeJob = null
      void this.pump()
    }
  }
}
