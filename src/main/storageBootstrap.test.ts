import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { migrateDevelopmentStorage } from './storageBootstrap'

test('development storage migration only carries readable metadata records', () => {
  const root = mkdtempSync(join(tmpdir(), 'annotation-dev-storage-'))
  const legacy = join(root, 'workspace-storage')
  const target = join(root, 'app-data', 'development-storage')
  const validProject = join(legacy, 'projects', 'valid-project')
  const orphanProject = join(legacy, 'projects', 'orphan-project')
  mkdirSync(join(validProject, 'exports'), { recursive: true })
  mkdirSync(orphanProject, { recursive: true })
  mkdirSync(join(legacy, 'audio-library'), { recursive: true })
  mkdirSync(join(legacy, 'peaks'), { recursive: true })
  writeFileSync(join(validProject, 'meta.json'), JSON.stringify({ id: 'valid-project' }))
  writeFileSync(join(validProject, 'source.json'), '[]')
  writeFileSync(join(validProject, 'exports', 'result.json'), '[1]')
  writeFileSync(join(orphanProject, 'source.json'), '[]')
  writeFileSync(join(legacy, 'audio-library', 'audio.wav'), 'audio')
  writeFileSync(join(legacy, '.env'), 'ANNOTATION_TOOL_ACTIVE_KEY_ID="key"\n')

  const result = migrateDevelopmentStorage(
    legacy,
    target,
    join(legacy, '.env'),
    join(root, 'app-data', '.env.development'),
  )

  assert.equal(result.migrated, true)
  assert.equal(result.projects, 1)
  assert.equal(readFileSync(join(target, 'projects', 'valid-project', 'source.json'), 'utf8'), '[]')
  assert.equal(readFileSync(join(target, 'projects', 'valid-project', 'exports', 'result.json'), 'utf8'), '[1]')
  assert.equal(existsSync(join(target, 'projects', 'valid-project', 'revisions')), true)
  assert.equal(readFileSync(join(target, 'audio-library', 'audio.wav'), 'utf8'), 'audio')
  assert.equal(readFileSync(join(root, 'app-data', '.env.development'), 'utf8'), 'ANNOTATION_TOOL_ACTIVE_KEY_ID="key"\n')
  assert.equal(result.skipped, 1)
})

test('development storage migration does not overwrite an initialized target', () => {
  const root = mkdtempSync(join(tmpdir(), 'annotation-dev-storage-existing-'))
  const legacy = join(root, 'legacy')
  const target = join(root, 'target')
  mkdirSync(legacy, { recursive: true })
  mkdirSync(target, { recursive: true })
  mkdirSync(join(target, 'projects', 'existing-project'), { recursive: true })
  writeFileSync(join(target, 'projects', 'existing-project', 'meta.json'), '{}')
  writeFileSync(join(target, 'sentinel'), 'keep')

  const result = migrateDevelopmentStorage(legacy, target, join(legacy, '.env'), join(root, '.env'))

  assert.equal(result.migrated, false)
  assert.equal(readFileSync(join(target, 'sentinel'), 'utf8'), 'keep')
  assert.equal(existsSync(join(target, 'projects', 'existing-project', 'exports')), true)
  assert.equal(existsSync(join(target, 'projects', 'existing-project', 'revisions')), true)
})
