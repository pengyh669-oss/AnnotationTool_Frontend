import { closeSync, createReadStream, openSync, readSync, statSync } from 'node:fs'

export type AudioPeaks = {
  duration: number
  peaks: number[][]
}

const WAV_PEAKS_PER_SECOND = 4
const WAV_MIN_PEAKS = 800
const WAV_MAX_PEAKS = 8000
const WAV_SAMPLES_PER_BUCKET = 24
const peakCache = new Map<string, { modifiedAt: number; size: number; result: AudioPeaks }>()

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

function readWavInfo(filePath: string) {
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
        if (readSync(file, format, 0, format.length, chunkStart) !== format.length) {
          throw new Error('无法读取 WAV fmt 数据')
        }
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

export async function createWavPeaks(filePath: string): Promise<AudioPeaks> {
  const fileStat = statSync(filePath)
  const cached = peakCache.get(filePath)
  if (cached && cached.modifiedAt === fileStat.mtimeMs && cached.size === fileStat.size) return cached.result

  const info = readWavInfo(filePath)
  const totalFrames = Math.floor(info.dataSize / info.blockAlign)
  const duration = info.dataSize / info.byteRate
  const bytesPerSample = info.bitsPerSample / 8
  const peakLength = Math.min(WAV_MAX_PEAKS, Math.max(WAV_MIN_PEAKS, Math.ceil(duration * WAV_PEAKS_PER_SECOND)))
  const sampleStep = Math.max(1, Math.floor(totalFrames / (peakLength * WAV_SAMPLES_PER_BUCKET)))
  const peaks = Array.from({ length: info.channels }, () => new Array<number>(peakLength).fill(0))
  const end = info.dataOffset + info.dataSize - 1

  let frameBase = 0
  let nextSampleFrame = 0
  let remainder = Buffer.alloc(0)
  const stream = createReadStream(filePath, { start: info.dataOffset, end, highWaterMark: 1024 * 1024 })

  for await (const rawChunk of stream) {
    const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk)
    const data = remainder.length ? Buffer.concat([remainder, chunk]) : chunk
    const frameCount = Math.floor(data.length / info.blockAlign)
    const frameEnd = frameBase + frameCount

    while (nextSampleFrame < frameEnd && nextSampleFrame < totalFrames) {
      const offset = (nextSampleFrame - frameBase) * info.blockAlign
      const peakIndex = Math.min(peakLength - 1, Math.floor((nextSampleFrame * peakLength) / totalFrames))
      for (let channel = 0; channel < info.channels; channel += 1) {
        const sample = readWavSample(data, offset + channel * bytesPerSample, info.audioFormat, info.bitsPerSample)
        if (Math.abs(sample) > Math.abs(peaks[channel][peakIndex])) peaks[channel][peakIndex] = sample
      }
      nextSampleFrame += sampleStep
    }

    const consumed = frameCount * info.blockAlign
    remainder = consumed < data.length ? Buffer.from(data.subarray(consumed)) : Buffer.alloc(0)
    frameBase = frameEnd
  }

  for (const channelPeaks of peaks) {
    for (let index = 0; index < channelPeaks.length; index += 1) {
      channelPeaks[index] = Math.max(-1, Math.min(1, Math.round(channelPeaks[index] * 10000) / 10000))
    }
  }

  const result = { duration, peaks }
  peakCache.set(filePath, { modifiedAt: fileStat.mtimeMs, size: fileStat.size, result })
  return result
}
