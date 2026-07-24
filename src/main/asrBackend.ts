import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { createServer } from 'node:net'
import type { AddressInfo } from 'node:net'
import { join, resolve } from 'node:path'
import { app } from 'electron'

export type AsrAnnotationLine = {
  time: string
  speaker: string
  text: string
}

type BackendResponse = {
  status?: string
  count?: number
  annotations?: unknown
  engine?: unknown
  duration?: unknown
  sample_rate?: unknown
  channels?: unknown
  peaks?: unknown
  detail?: unknown
}

export type PraatWaveformResult = {
  engine: 'praat'
  duration: number
  sampleRate: number
  channels: number
  peaks: number[][]
}

export class AsrBackendError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'AsrBackendError'
  }
}

function delay(milliseconds: number) {
  return new Promise(resolve => setTimeout(resolve, milliseconds))
}

function reserveLoopbackPort() {
  return new Promise<number>((resolvePort, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address() as AddressInfo | null
      if (!address) {
        server.close()
        reject(new Error('无法分配本机服务端口'))
        return
      }
      server.close(error => error ? reject(error) : resolvePort(address.port))
    })
  })
}

function validateAnnotations(value: unknown): AsrAnnotationLine[] {
  if (!Array.isArray(value)) throw new AsrBackendError('ASR_RESULT_INVALID', 'ASR 后端返回的标注不是数组')
  const annotations = value.filter((item): item is AsrAnnotationLine => {
    if (!item || typeof item !== 'object') return false
    const line = item as Partial<AsrAnnotationLine>
    return typeof line.time === 'string' && typeof line.speaker === 'string' && typeof line.text === 'string'
  })
  if (annotations.length !== value.length) throw new AsrBackendError('ASR_RESULT_INVALID', 'ASR 后端返回的标注字段不完整')
  return annotations
}

function validatePraatWaveform(payload: BackendResponse): PraatWaveformResult {
  const duration = Number(payload.duration)
  const sampleRate = Number(payload.sample_rate)
  const channels = Number(payload.channels)
  if (
    payload.engine !== 'praat'
    || !Number.isFinite(duration)
    || duration <= 0
    || !Number.isFinite(sampleRate)
    || sampleRate <= 0
    || !Number.isInteger(channels)
    || channels <= 0
    || !Array.isArray(payload.peaks)
    || payload.peaks.length !== channels
    || payload.peaks.some(channel => (
      !Array.isArray(channel)
      || channel.length === 0
      || channel.some(value => typeof value !== 'number' || !Number.isFinite(value))
    ))
  ) {
    throw new AsrBackendError('PRAAT_RESULT_INVALID', 'Praat 后端返回了无效的波形数据')
  }
  return {
    engine: 'praat',
    duration,
    sampleRate,
    channels,
    peaks: payload.peaks as number[][],
  }
}

export class AsrBackend {
  private child: ChildProcess | null = null
  private startPromise: Promise<void> | null = null
  private token = ''
  private port = 0
  private ready = false
  private stderrTail: string[] = []

  async start() {
    if (this.ready) return
    if (this.startPromise) return this.startPromise
    this.startPromise = this.startOnce().finally(() => { this.startPromise = null })
    return this.startPromise
  }

  private async startOnce() {
    this.stop()
    this.port = await reserveLoopbackPort()
    this.token = randomBytes(32).toString('hex')

    const devPython = resolve(process.cwd(), '.venv', 'Scripts', 'python.exe')
    const devScript = resolve(process.cwd(), 'backend', 'asr', 'server.py')
    const packagedExecutable = join(process.resourcesPath, 'backend', 'annotation-asr-backend.exe')
    const executable = app.isPackaged ? packagedExecutable : devPython
    const args = app.isPackaged
      ? ['--host', '127.0.0.1', '--port', String(this.port)]
      : [devScript, '--host', '127.0.0.1', '--port', String(this.port)]

    if (!existsSync(executable)) {
      const message = app.isPackaged
        ? '安装包中缺少 ASR 后端程序'
        : '尚未安装 ASR 后端，请先运行 npm run backend:setup'
      throw new AsrBackendError('BACKEND_NOT_INSTALLED', message)
    }
    if (!app.isPackaged && !existsSync(devScript)) throw new AsrBackendError('BACKEND_NOT_INSTALLED', '未找到 backend/asr/server.py')

    this.stderrTail = []
    this.child = spawn(executable, args, {
      cwd: app.isPackaged ? process.resourcesPath : process.cwd(),
      env: {
        ...process.env,
        ANNOTATION_ASR_BACKEND_TOKEN: this.token,
        ANNOTATION_FFMPEG_PATH: app.isPackaged
          ? join(process.resourcesPath, 'ffmpeg', 'ffmpeg.exe')
          : resolve(process.cwd(), 'vendor', 'ffmpeg', 'ffmpeg.exe'),
      },
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    this.child.stderr?.setEncoding('utf8')
    this.child.stderr?.on('data', chunk => {
      this.stderrTail.push(String(chunk).trim())
      this.stderrTail = this.stderrTail.slice(-8)
    })
    this.child.once('exit', () => {
      this.ready = false
      this.child = null
    })
    this.child.once('error', error => {
      this.stderrTail.push(error.message)
      this.ready = false
    })

    const deadline = Date.now() + 15_000
    while (Date.now() < deadline) {
      if (!this.child || this.child.exitCode !== null) break
      try {
        const response = await fetch(`http://127.0.0.1:${this.port}/health`, {
          headers: { 'X-Annotation-Backend-Token': this.token },
          signal: AbortSignal.timeout(1_000),
        })
        if (response.ok) {
          this.ready = true
          return
        }
      } catch {
        // The process may still be importing dependencies. Retry until the deadline.
      }
      await delay(250)
    }

    const detail = this.stderrTail.filter(Boolean).join(' | ')
    this.stop()
    throw new AsrBackendError('BACKEND_START_FAILED', `ASR 后端启动失败${detail ? `：${detail}` : ''}`)
  }

  async recognize(apiKey: string, audioUrl: string) {
    await this.start()
    let response: Response
    try {
      response = await fetch(`http://127.0.0.1:${this.port}/asr/pause-json`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Annotation-Backend-Token': this.token,
        },
        body: JSON.stringify({ api_key: apiKey, audio_url: audioUrl }),
        signal: AbortSignal.timeout(31 * 60 * 1_000),
      })
    } catch (error) {
      throw new AsrBackendError('BACKEND_UNAVAILABLE', `无法连接 ASR 后端：${error instanceof Error ? error.message : '未知错误'}`)
    }

    const rawBody = await response.text()
    let payload: BackendResponse = {}
    try {
      payload = rawBody ? JSON.parse(rawBody) as BackendResponse : {}
    } catch {
      throw new AsrBackendError('ASR_RESULT_INVALID', 'ASR 后端返回了无法解析的数据')
    }

    if (!response.ok) {
      const detail = typeof payload.detail === 'string' ? payload.detail : `HTTP ${response.status}`
      const code = response.status === 504
        ? 'ASR_TIMEOUT'
        : response.status === 422
          ? 'ASR_REQUEST_INVALID'
          : 'ASR_PROVIDER_ERROR'
      throw new AsrBackendError(code, detail)
    }
    return validateAnnotations(payload.annotations)
  }

  async generatePraatWaveform(audioPath: string) {
    await this.start()
    let response: Response
    try {
      response = await fetch(`http://127.0.0.1:${this.port}/audio/praat-waveform`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Annotation-Backend-Token': this.token,
        },
        body: JSON.stringify({ audio_path: audioPath }),
        signal: AbortSignal.timeout(31 * 60 * 1_000),
      })
    } catch (error) {
      throw new AsrBackendError(
        'PRAAT_BACKEND_UNAVAILABLE',
        `无法连接 Praat 波形服务：${error instanceof Error ? error.message : '未知错误'}`,
      )
    }

    const rawBody = await response.text()
    let payload: BackendResponse = {}
    try {
      payload = rawBody ? JSON.parse(rawBody) as BackendResponse : {}
    } catch {
      throw new AsrBackendError('PRAAT_RESULT_INVALID', 'Praat 后端返回了无法解析的数据')
    }
    if (!response.ok) {
      const detail = typeof payload.detail === 'string' ? payload.detail : `HTTP ${response.status}`
      throw new AsrBackendError('PRAAT_WAVEFORM_FAILED', detail)
    }
    return validatePraatWaveform(payload)
  }

  stop() {
    this.ready = false
    if (this.child && this.child.exitCode === null) this.child.kill()
    this.child = null
  }
}
