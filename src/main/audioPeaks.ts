import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { PraatWaveformResult } from './asrBackend'

export type AudioPeaksState = 'processing' | 'ready' | 'failed'
export type AudioPeaksQuality = 'none' | 'final'

export type AudioPeaksSnapshot = {
  audioId: string
  state: AudioPeaksState
  quality: AudioPeaksQuality
  engine?: 'praat'
  duration?: number
  peaks?: number[][]
  error?: string
}

type PeaksCache = {
  version: 3
  engine: 'praat'
  audioId: string
  duration: number
  channels: number
  sampleRate: number
  peaks: number[][]
  sourceSize: number
  createdAt: string
}

type PeakJob = {
  audioId: string
  filePath: string
  sourceSize: number
  cancelled: boolean
}

const CACHE_VERSION = 3

function ensureDirectory(path: string) {
  if (!existsSync(path)) mkdirSync(path, { recursive: true })
}

function validateResult(result: PraatWaveformResult) {
  if (
    result.engine !== 'praat'
    || !Number.isFinite(result.duration)
    || result.duration <= 0
    || !Number.isFinite(result.sampleRate)
    || result.sampleRate <= 0
    || !Number.isInteger(result.channels)
    || result.channels <= 0
    || result.peaks.length !== result.channels
    || result.peaks.some(channel => (
      !channel.length
      || channel.some(value => !Number.isFinite(value) || value < -1 || value > 1)
    ))
  ) {
    throw new Error('Praat 返回了无效的波形数据')
  }
}

export class AudioPeaksService extends EventEmitter {
  private readonly jobs = new Map<string, PeakJob>()
  private readonly queue: PeakJob[] = []
  private readonly failures = new Map<string, string>()
  private activeJob: PeakJob | null = null

  constructor(
    private readonly getStorageRoot: () => string,
    private readonly generatePraatWaveform: (filePath: string) => Promise<PraatWaveformResult>,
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
      if (
        parsed.version !== CACHE_VERSION
        || parsed.engine !== 'praat'
        || parsed.audioId !== audioId
        || parsed.sourceSize !== sourceSize
        || !Number.isFinite(parsed.duration)
        || parsed.duration <= 0
        || !Array.isArray(parsed.peaks)
        || !parsed.peaks.length
      ) {
        return null
      }
      return {
        audioId,
        state: 'ready',
        quality: 'final',
        engine: 'praat',
        duration: parsed.duration,
        peaks: parsed.peaks,
      }
    } catch {
      return null
    }
  }

  private writeCache(job: PeakJob, result: PraatWaveformResult) {
    const target = this.cachePath(job.audioId)
    const temporary = `${target}.${process.pid}.${Date.now()}.tmp`
    const cache: PeaksCache = {
      version: CACHE_VERSION,
      engine: 'praat',
      audioId: job.audioId,
      duration: result.duration,
      channels: result.channels,
      sampleRate: result.sampleRate,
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
    const job: PeakJob = { audioId, filePath, sourceSize, cancelled: false }
    this.jobs.set(audioId, job)
    this.queue.push(job)
    void this.pump()
  }

  async snapshot(audioId: string, filePath: string): Promise<AudioPeaksSnapshot> {
    const sourceSize = statSync(filePath).size
    const cached = this.readCache(audioId, sourceSize)
    if (cached) return cached

    const failure = this.failures.get(audioId)
    if (failure) return {
      audioId,
      state: 'failed',
      quality: 'none',
      engine: 'praat',
      error: failure,
    }

    this.schedule(audioId, filePath)
    return { audioId, state: 'processing', quality: 'none', engine: 'praat' }
  }

  cancelAndRemove(audioId: string) {
    const job = this.jobs.get(audioId)
    if (job) {
      job.cancelled = true
      this.jobs.delete(audioId)
    }
    this.failures.delete(audioId)
    rmSync(this.cachePath(audioId), { force: true })
  }

  async cancelAll() {
    for (const job of this.jobs.values()) job.cancelled = true
    this.jobs.clear()
    this.queue.length = 0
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
      const result = await this.generatePraatWaveform(job.filePath)
      if (job.cancelled) return
      validateResult(result)
      this.writeCache(job, result)
      this.failures.delete(job.audioId)
      this.emit('updated', job.audioId, {
        audioId: job.audioId,
        state: 'ready',
        quality: 'final',
        engine: 'praat',
        duration: result.duration,
        peaks: result.peaks,
      } satisfies AudioPeaksSnapshot)
    } catch (error) {
      if (!job.cancelled) {
        const message = error instanceof Error ? error.message : 'Praat 波形生成失败'
        this.failures.set(job.audioId, message)
        this.emit('updated', job.audioId, {
          audioId: job.audioId,
          state: 'failed',
          quality: 'none',
          engine: 'praat',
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
