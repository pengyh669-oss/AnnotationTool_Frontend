import assert from 'node:assert/strict'
import test from 'node:test'
import { createPinia, setActivePinia } from 'pinia'
import { useCorpusStore } from './corpusStore'
import type { RawCorpusInput } from '../types/corpus'

const source: RawCorpusInput = [
  { line: 1, time: '00:01', speaker: 'A', text: '原始文本' },
]

function makeStore() {
  setActivePinia(createPinia())
  const store = useCorpusStore()
  store.loadCorpus(source)
  return store
}

test('原始文本块不可删除，用户新增块可以删除并撤销', () => {
  const store = makeStore()
  const sourceId = store.turns[0].id
  assert.equal(store.deleteUserTurn(sourceId), false)

  const addedId = store.insertParallelTurn(sourceId, 'after')
  assert.ok(addedId)
  assert.equal(store.turns[1].origin, 'user-added')
  assert.equal(store.deleteUserTurn(addedId), true)
  assert.equal(store.turns.some(turn => turn.id === addedId), false)

  assert.equal(store.undoLast(), true)
  assert.equal(store.turns.find(turn => turn.id === addedId)?.origin, 'user-added')
})

test('回车拆分作为结构操作撤销后恢复原文本块', () => {
  const store = makeStore()
  const sourceId = store.turns[0].id
  const parallelId = store.splitTurnIntoParallel(sourceId, '原始', '文本', 'A')

  assert.ok(parallelId)
  assert.deepEqual(store.turns.map(turn => turn.rawText), ['原始', '文本'])
  assert.equal(store.canUndoTop('body-text', parallelId), false)
  assert.equal(store.canUndoTop('split-block', parallelId), true)

  assert.equal(store.undoLast(), true)
  assert.deepEqual(store.turns.map(turn => turn.rawText), ['原始文本'])
})

test('正文、标注和说话人操作保留严格的栈顶类型', () => {
  const store = makeStore()
  const turn = store.turns[0]
  store.applyTurnEditSteps(turn.id, [
    {
      kind: 'body-text',
      beforeRawText: turn.rawText,
      beforeSpeaker: 'A',
      afterRawText: '修改文本',
      afterSpeaker: 'A',
    },
    {
      kind: 'speaker',
      beforeRawText: '修改文本',
      beforeSpeaker: 'A',
      afterRawText: '修改文本',
      afterSpeaker: 'B',
    },
  ])

  assert.equal(store.canUndoTop('body-text', turn.id), false)
  assert.equal(store.undoLast('body-text', turn.id), false)
  assert.equal(store.undoLast(), true)
  assert.equal(store.turns[0].resolvedSpeaker, 'A')
  assert.equal(store.undoLast('body-text', turn.id), true)
  assert.equal(store.turns[0].rawText, '原始文本')
})

test('提交 sidecar 能恢复绿色状态和新增块来源，但不恢复撤销栈', () => {
  const store = makeStore()
  const sourceId = store.turns[0].id
  store.updateRawText(sourceId, '已修改')
  const addedId = store.insertParallelTurn(sourceId, 'after')
  assert.ok(addedId)

  const sidecar = store.buildSidecar('commit')
  const serialized = store.turns.map(turn => ({
    time: turn.rawTime,
    speaker: turn.speaker,
    text: turn.rawText,
  }))
  store.markChangesCommitted()

  setActivePinia(createPinia())
  const reopened = useCorpusStore()
  reopened.loadCorpus(serialized, sidecar)
  assert.equal(reopened.turnRevisionState(reopened.turns[0].id), 'committed')
  assert.equal(reopened.turns[1].origin, 'user-added')
  assert.equal(reopened.canUndo, false)
})
