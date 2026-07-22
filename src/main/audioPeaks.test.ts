import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { AudioPeaksService, createSparseWavPeaks, readWavInfo, type AudioPeaksSnapshot } from './audioPeaks'
import { ProjectStorage } from './projectStorage'

function createPcmWav(path: string, durationSeconds = 1, sampleRate = 8000) {
  const channels = 2
  const bitsPerSample = 16
  const frameCount = sampleRate * durationSeconds
  const blockAlign = channels * bitsPerSample / 8
  const dataSize = frameCount * blockAlign
  const buffer = Buffer.alloc(44 + dataSize)
  buffer.write('RIFF', 0)
  buffer.writeUInt32LE(36 + dataSize, 4)
  buffer.write('WAVE', 8)
  buffer.write('fmt ', 12)
  buffer.writeUInt32LE(16, 16)
  buffer.writeUInt16LE(1, 20)
  buffer.writeUInt16LE(channels, 22)
  buffer.writeUInt32LE(sampleRate, 24)
  buffer.writeUInt32LE(sampleRate * blockAlign, 28)
  buffer.writeUInt16LE(blockAlign, 32)
  buffer.writeUInt16LE(bitsPerSample, 34)
  buffer.write('data', 36)
  buffer.writeUInt32LE(dataSize, 40)
  for (let frame = 0; frame < frameCount; frame += 1) {
    const sample = Math.round(Math.sin(frame / 12) * 24000)
    buffer.writeInt16LE(sample, 44 + frame * blockAlign)
    buffer.writeInt16LE(-sample, 44 + frame * blockAlign + 2)
  }
  writeFileSync(path, buffer)
}

function audioId(path: string) {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

function toolPaths() {
  return {
    ffmpeg: resolve('vendor/ffmpeg/ffmpeg.exe'),
    ffprobe: resolve('vendor/ffmpeg/ffprobe.exe'),
  }
}

async function waitForFinal(service: AudioPeaksService, id: string, path: string) {
  const update = new Promise<AudioPeaksSnapshot>((resolveUpdate, reject) => {
    const timeout = setTimeout(() => reject(new Error(`等待波形超时：${path}`)), 30_000)
    service.on('updated', (updatedId: string, snapshot: AudioPeaksSnapshot) => {
      if (updatedId !== id) return
      clearTimeout(timeout)
      resolveUpdate(snapshot)
    })
  })
  const initial = await service.snapshot(id, path)
  return initial.state === 'ready' ? initial : update
}

test('readWavInfo and sparse peaks read a bounded coarse waveform', async () => {
  const root = mkdtempSync(join(tmpdir(), 'annotation-peaks-wav-'))
  const wav = join(root, 'sample.wav')
  createPcmWav(wav)
  try {
    const info = readWavInfo(wav)
    assert.equal(info.channels, 2)
    assert.equal(info.sampleRate, 8000)
    const result = await createSparseWavPeaks(wav)
    assert.equal(result.duration, 1)
    assert.equal(result.peaks.length, 2)
    assert.equal(result.peaks[0].length, 256)
    assert.ok(result.peaks[0].some(value => value > 0))
    assert.ok(result.peaks[1].some(value => value < 0))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('AudioPeaksService generates and reuses final WAV, MP3, M4A and FLAC caches', async () => {
  const root = mkdtempSync(join(tmpdir(), 'annotation-peaks-service-'))
  const storage = join(root, 'storage')
  const wav = join(root, 'sample.wav')
  createPcmWav(wav)
  const tools = toolPaths()
  const formats = ['wav', 'mp3', 'm4a', 'flac'] as const
  const paths: string[] = [wav]

  for (const format of formats.slice(1)) {
    const output = join(root, `sample.${format}`)
    const converted = spawnSync(tools.ffmpeg, ['-v', 'error', '-y', '-i', wav, output], { windowsHide: true })
    assert.equal(converted.status, 0, converted.stderr?.toString())
    paths.push(output)
  }

  const service = new AudioPeaksService(() => storage, () => tools)
  try {
    for (const path of paths) {
      const id = audioId(path)
      const result = await waitForFinal(service, id, path)
      assert.equal(result.state, 'ready', result.error)
      assert.equal(result.quality, 'final')
      assert.ok(result.duration && result.duration > 0)
      assert.ok(result.peaks?.length)
      assert.ok(result.peaks?.[0].some(value => value !== 0))
      assert.ok(existsSync(join(storage, 'peaks', `${id}.json`)))

      const cached = await service.snapshot(id, path)
      assert.equal(cached.state, 'ready')
      assert.equal(cached.quality, 'final')
    }
  } finally {
    service.shutdown()
    rmSync(root, { recursive: true, force: true })
  }
})

test('AudioPeaksService removes a cached waveform with its last audio reference', async () => {
  const root = mkdtempSync(join(tmpdir(), 'annotation-peaks-remove-'))
  const wav = join(root, 'sample.wav')
  createPcmWav(wav)
  const id = audioId(wav)
  const service = new AudioPeaksService(() => join(root, 'storage'), toolPaths)
  try {
    const result = await waitForFinal(service, id, wav)
    assert.equal(result.state, 'ready')
    service.cancelAndRemove(id)
    assert.equal(existsSync(join(root, 'storage', 'peaks', `${id}.json`)), false)
  } finally {
    service.shutdown()
    rmSync(root, { recursive: true, force: true })
  }
})

test('project storage migration keeps projects, shared audio and peaks together', async () => {
  const root = mkdtempSync(join(tmpdir(), 'annotation-storage-migrate-'))
  let storageRoot = join(root, 'first')
  const targetRoot = join(root, 'second')
  const wav = join(root, 'sample.wav')
  const json = join(root, 'sample.json')
  createPcmWav(wav)
  writeFileSync(json, JSON.stringify([{ time: '0:00-0:01', speaker: 'P', text: 'test' }]), 'utf8')
  const service = new AudioPeaksService(() => storageRoot, toolPaths)
  const projects = new ProjectStorage(() => storageRoot, service)

  try {
    const pending = projects.stageFile('json', json)
    const opened = projects.stageFile('audio', wav, pending.pending?.id).opened
    assert.ok(opened)
    const projectId = opened.project.id
    const final = await waitForFinal(service, opened.project.audioId!, projects.audioPath(projectId))
    assert.equal(final.state, 'ready')
    await service.cancelAll()

    projects.migrateStorage(targetRoot)
    storageRoot = targetRoot
    projects.removeManagedData(join(root, 'first'))

    assert.equal(projects.open(projectId).project.id, projectId)
    assert.equal(existsSync(projects.audioPath(projectId)), true)
    assert.equal((await projects.audioPeaks(projectId)).quality, 'final')
    const audioPath = projects.audioPath(projectId)
    assert.deepEqual(projects.remove(projectId), { id: projectId, removed: true })
    assert.equal(projects.list().some(project => project.id === projectId), false)
    assert.equal(existsSync(audioPath), false)
  } finally {
    service.shutdown()
    rmSync(root, { recursive: true, force: true })
  }
})

test('orphaned project directories remain visible and can be removed idempotently', () => {
  const root = mkdtempSync(join(tmpdir(), 'annotation-orphan-remove-'))
  const storage = join(root, 'storage')
  const orphanId = '11111111-1111-4111-8111-111111111111'
  const orphanRoot = join(storage, 'projects', orphanId)
  mkdirSync(join(orphanRoot, 'exports'), { recursive: true })
  mkdirSync(join(orphanRoot, 'revisions'), { recursive: true })
  writeFileSync(join(orphanRoot, 'exports', 'partial.json'), '{}', 'utf8')
  const service = new AudioPeaksService(() => storage, toolPaths)
  const projects = new ProjectStorage(() => storage, service)

  try {
    const orphan = projects.list().find(project => project.id === orphanId)
    assert.equal(orphan?.status, 'failed')
    assert.match(orphan?.error || '', /元数据缺失|权限异常/)
    assert.deepEqual(projects.remove(orphanId), { id: orphanId, removed: true })
    assert.equal(existsSync(orphanRoot), false)
    assert.deepEqual(projects.remove(orphanId), { id: orphanId, removed: true })
  } finally {
    service.shutdown()
    rmSync(root, { recursive: true, force: true })
  }
})

test('desktop JSON export removes its project but retains audio referenced by another project', () => {
  const root = mkdtempSync(join(tmpdir(), 'annotation-json-export-'))
  const storage = join(root, 'storage')
  const wav = join(root, 'sample.wav')
  const firstJson = join(root, 'first.json')
  const secondJson = join(root, 'second.json')
  const destinationRoot = join(root, 'chosen-location')
  const firstDestination = join(destinationRoot, 'first-export.json')
  const secondDestination = join(destinationRoot, 'second-export.json')
  createPcmWav(wav)
  writeFileSync(firstJson, JSON.stringify([{ time: '0:00-0:01', speaker: 'P', text: 'first' }]), 'utf8')
  writeFileSync(secondJson, JSON.stringify([{ time: '0:00-0:01', speaker: 'P', text: 'second' }]), 'utf8')
  mkdirSync(destinationRoot, { recursive: true })
  const service = new AudioPeaksService(() => storage, toolPaths)
  const projects = new ProjectStorage(() => storage, service)

  try {
    const firstPending = projects.stageFile('json', firstJson)
    const first = projects.stageFile('audio', wav, firstPending.pending?.id).opened
    const secondPending = projects.stageFile('json', secondJson)
    const second = projects.stageFile('audio', wav, secondPending.pending?.id).opened
    assert.ok(first)
    assert.ok(second)
    assert.equal(first.project.audioId, second.project.audioId)
    const sharedAudioPath = projects.audioPath(second.project.id)
    const turns = [{ time: '0:00-0:01', speaker: 'P', text: 'exported' }]
    projects.saveJson(first.project.id, 'commit', { turns })
    projects.saveJson(second.project.id, 'commit', { turns })
    const firstResult = projects.exportJsonAndRemove(first.project.id, firstDestination)

    assert.equal(firstResult.filename, 'first-export.json')
    assert.deepEqual(JSON.parse(readFileSync(firstDestination, 'utf8')), turns)
    assert.equal(projects.list().some(project => project.id === first.project.id), false)
    assert.equal(existsSync(sharedAudioPath), true)
    assert.equal(projects.open(second.project.id).project.id, second.project.id)

    projects.exportJsonAndRemove(second.project.id, secondDestination)
    assert.deepEqual(JSON.parse(readFileSync(secondDestination, 'utf8')), turns)
    assert.equal(projects.list().some(project => project.id === second.project.id), false)
    assert.equal(existsSync(sharedAudioPath), false)
  } finally {
    service.shutdown()
    rmSync(root, { recursive: true, force: true })
  }
})

test('desktop project commit persists annotation sidecar without polluting source JSON', () => {
  const root = mkdtempSync(join(tmpdir(), 'annotation-sidecar-'))
  const storage = join(root, 'storage')
  const wav = join(root, 'sample.wav')
  const json = join(root, 'sample.json')
  createPcmWav(wav)
  writeFileSync(json, JSON.stringify([{ time: '0:00-0:01', speaker: 'P', text: 'source' }]), 'utf8')
  const service = new AudioPeaksService(() => storage, toolPaths)
  const projects = new ProjectStorage(() => storage, service)

  try {
    const pending = projects.stageFile('json', json)
    const opened = projects.stageFile('audio', wav, pending.pending?.id).opened
    assert.ok(opened)
    const turns = [{ time: '0:00-0:01', speaker: 'P', text: 'changed', status: 'checked' }]
    const sidecar = {
      version: 1 as const,
      turns: [{ stableId: 'turn-1', origin: 'source' as const, committedModified: true, pending: false }],
    }

    const sourcePath = join(storage, 'projects', 'local', opened.project.id, 'source.json')
    const draftPath = join(storage, 'projects', 'local', opened.project.id, 'draft.json')
    const originalSource = readFileSync(sourcePath, 'utf8')
    projects.saveJson(opened.project.id, 'draft', {
      turns: [{ time: '0:00-0:01', speaker: 'P', text: 'first draft' }],
      sidecar,
    })
    projects.saveJson(opened.project.id, 'commit', { turns, sidecar })
    const reopened = projects.open(opened.project.id)
    assert.deepEqual(reopened.corpus, turns)
    assert.deepEqual(reopened.sidecar, sidecar)
    assert.equal(readFileSync(sourcePath, 'utf8'), originalSource)
    assert.deepEqual(JSON.parse(readFileSync(draftPath, 'utf8')), turns)
    assert.equal(reopened.project.artifacts.length, 1)
    assert.equal(reopened.project.artifacts[0].type, 'commit')
    assert.equal('_annotationMeta' in (reopened.corpus as Record<string, unknown>[])[0], false)
    writeFileSync(
      join(storage, 'projects', 'local', opened.project.id, 'draft.annotation-state.json'),
      '{broken',
      'utf8',
    )
    assert.equal(projects.open(opened.project.id).sidecar, null)
    projects.remove(opened.project.id)
  } finally {
    service.shutdown()
    rmSync(root, { recursive: true, force: true })
  }
})

test('local uploads and LLM results share one history while using separate source folders', async () => {
  const root = mkdtempSync(join(tmpdir(), 'annotation-project-sources-'))
  const storage = join(root, 'storage')
  const localWav = join(root, 'local.wav')
  const localJson = join(root, 'local.json')
  const remoteWav = join(root, 'remote.wav')
  createPcmWav(localWav)
  createPcmWav(remoteWav, 1, 44_100)
  writeFileSync(localJson, JSON.stringify([{ time: '0:00-0:01', speaker: 'P', text: 'local' }]), 'utf8')
  const service = new AudioPeaksService(() => storage, toolPaths)
  const projects = new ProjectStorage(() => storage, service)
  const originalFetch = globalThis.fetch

  try {
    const pending = projects.stageFile('json', localJson)
    const local = projects.stageFile('audio', localWav, pending.pending?.id).opened
    assert.ok(local)
    assert.equal(local.project.name, 'local')
    assert.equal(local.project.jsonFilename, 'local.json')
    assert.equal(local.project.audioFilename, 'local.wav')
    assert.equal(existsSync(join(storage, 'projects', 'local', local.project.id, 'source.json')), true)

    globalThis.fetch = async () => new Response(readFileSync(remoteWav), {
      status: 200,
      headers: { 'content-type': 'audio/wav' },
    })
    const llm = await projects.downloadFromUrl(
      'https://example.com/remote.wav',
      async () => [{ time: '0:00-0:01', speaker: 'P', text: 'llm' }],
    )
    assert.equal(llm.success, true)
    assert.equal(existsSync(join(storage, 'projects', 'llm', llm.project.id, 'source.json')), true)

    const history = projects.list()
    assert.equal(history.find(project => project.id === local.project.id)?.sourceType, 'local')
    assert.equal(history.find(project => project.id === llm.project.id)?.sourceType, 'url')
  } finally {
    globalThis.fetch = originalFetch
    service.shutdown()
    rmSync(root, { recursive: true, force: true })
  }
})

test('legacy flat project folders are reorganized by source without losing history', () => {
  const root = mkdtempSync(join(tmpdir(), 'annotation-project-folder-migration-'))
  const storage = join(root, 'storage')
  const id = randomUUID()
  const legacyRoot = join(storage, 'projects', id)
  mkdirSync(legacyRoot, { recursive: true })
  const now = new Date().toISOString()
  writeFileSync(join(legacyRoot, 'meta.json'), JSON.stringify({
    id,
    name: 'legacy-llm',
    sourceType: 'url',
    status: 'ready',
    createdAt: now,
    updatedAt: now,
    jsonFilename: 'source.json',
    artifacts: [],
  }), 'utf8')
  writeFileSync(join(legacyRoot, 'source.json'), '[]', 'utf8')
  const service = new AudioPeaksService(() => storage, toolPaths)
  const projects = new ProjectStorage(() => storage, service)

  try {
    assert.equal(projects.migrateProjectSourceFolders(), 1)
    assert.equal(existsSync(legacyRoot), false)
    assert.equal(existsSync(join(storage, 'projects', 'llm', id, 'source.json')), true)
    assert.equal(projects.open(id).project.sourceType, 'url')
  } finally {
    service.shutdown()
    rmSync(root, { recursive: true, force: true })
  }
})
