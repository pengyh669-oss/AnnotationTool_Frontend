import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAudioFileResponse, parseByteRange } from './audioProtocol'

test('parseByteRange supports standard, open and suffix ranges', () => {
  assert.deepEqual(parseByteRange(null, 10), null)
  assert.deepEqual(parseByteRange('bytes=2-5', 10), { start: 2, end: 5 })
  assert.deepEqual(parseByteRange('bytes=7-', 10), { start: 7, end: 9 })
  assert.deepEqual(parseByteRange('bytes=-3', 10), { start: 7, end: 9 })
  assert.deepEqual(parseByteRange('bytes=2-99', 10), { start: 2, end: 9 })
})

test('parseByteRange rejects invalid and multi-part ranges', () => {
  assert.equal(parseByteRange('bytes=10-12', 10), false)
  assert.equal(parseByteRange('bytes=5-2', 10), false)
  assert.equal(parseByteRange('bytes=0-1,4-5', 10), false)
  assert.equal(parseByteRange('items=0-1', 10), false)
})

test('createAudioFileResponse streams full, partial, HEAD and 416 responses', async () => {
  const root = mkdtempSync(join(tmpdir(), 'annotation-range-'))
  const path = join(root, 'sample.mp3')
  writeFileSync(path, Buffer.from([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]))
  try {
    const full = createAudioFileResponse(new Request('https://audio.test/file'), path)
    assert.equal(full.status, 200)
    assert.equal(full.headers.get('accept-ranges'), 'bytes')
    assert.equal(full.headers.get('content-type'), 'audio/mpeg')
    assert.deepEqual([...new Uint8Array(await full.arrayBuffer())], [0, 1, 2, 3, 4, 5, 6, 7, 8, 9])

    const partial = createAudioFileResponse(new Request('https://audio.test/file', { headers: { Range: 'bytes=3-6' } }), path)
    assert.equal(partial.status, 206)
    assert.equal(partial.headers.get('content-range'), 'bytes 3-6/10')
    assert.equal(partial.headers.get('content-length'), '4')
    assert.deepEqual([...new Uint8Array(await partial.arrayBuffer())], [3, 4, 5, 6])

    const head = createAudioFileResponse(new Request('https://audio.test/file', { method: 'HEAD' }), path)
    assert.equal(head.status, 200)
    assert.equal(head.headers.get('content-length'), '10')
    assert.equal(await head.text(), '')

    const invalid = createAudioFileResponse(new Request('https://audio.test/file', { headers: { Range: 'bytes=99-' } }), path)
    assert.equal(invalid.status, 416)
    assert.equal(invalid.headers.get('content-range'), 'bytes */10')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
