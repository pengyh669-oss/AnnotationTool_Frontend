import { createReadStream, statSync } from 'node:fs'
import { extname } from 'node:path'
import { Readable } from 'node:stream'

export type ByteRange = { start: number; end: number }

const MIME_TYPES: Record<string, string> = {
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
  '.webm': 'audio/webm',
}

export function parseByteRange(header: string | null, size: number): ByteRange | null | false {
  if (!header) return null
  if (size <= 0 || !header.startsWith('bytes=') || header.includes(',')) return false
  const match = /^bytes=(\d*)-(\d*)$/.exec(header)
  if (!match || (!match[1] && !match[2])) return false

  if (!match[1]) {
    const suffixLength = Number(match[2])
    if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) return false
    return { start: Math.max(0, size - suffixLength), end: size - 1 }
  }

  const start = Number(match[1])
  const requestedEnd = match[2] ? Number(match[2]) : size - 1
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(requestedEnd) || start < 0 || start >= size || requestedEnd < start) return false
  return { start, end: Math.min(requestedEnd, size - 1) }
}

export function createAudioFileResponse(request: Request, filePath: string) {
  const size = statSync(filePath).size
  const range = parseByteRange(request.headers.get('range'), size)
  const contentType = MIME_TYPES[extname(filePath).toLowerCase()] || 'application/octet-stream'
  const commonHeaders = {
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-cache',
    'Content-Type': contentType,
  }

  if (range === false) {
    return new Response(null, {
      status: 416,
      headers: { ...commonHeaders, 'Content-Range': `bytes */${size}`, 'Content-Length': '0' },
    })
  }

  const start = range?.start ?? 0
  const end = range?.end ?? Math.max(0, size - 1)
  const contentLength = size ? end - start + 1 : 0
  const headers: Record<string, string> = { ...commonHeaders, 'Content-Length': String(contentLength) }
  if (range) headers['Content-Range'] = `bytes ${start}-${end}/${size}`

  const body = request.method === 'HEAD' || contentLength === 0
    ? null
    : Readable.toWeb(createReadStream(filePath, { start, end })) as ReadableStream<Uint8Array>
  return new Response(body, { status: range ? 206 : 200, headers })
}
