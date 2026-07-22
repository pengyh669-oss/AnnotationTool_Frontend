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

test('原稿和用户新增文本块都可删除并撤销，但至少保留一个块', () => {
  const store = makeStore()
  store.loadCorpus([
    { line: 1, time: '00:01', speaker: 'A', text: '第一块' },
    { line: 2, time: '00:02', speaker: 'B', text: '第二块' },
  ])
  const sourceId = store.turns[0].id
  assert.equal(store.deleteTurn(sourceId), true)
  assert.deepEqual(store.turns.map(turn => turn.rawText), ['第二块'])
  assert.equal(store.undoLast(), true)
  assert.deepEqual(store.turns.map(turn => turn.rawText), ['第一块', '第二块'])

  const addedId = store.insertParallelTurn(sourceId, 'after')
  assert.ok(addedId)
  assert.equal(store.turns[1].origin, 'user-added')
  assert.equal(store.deleteTurn(addedId), true)
  assert.equal(store.turns.some(turn => turn.id === addedId), false)

  assert.equal(store.undoLast(), true)
  assert.equal(store.turns.find(turn => turn.id === addedId)?.origin, 'user-added')

  while (store.turns.length > 1) assert.equal(store.deleteTurn(store.turns.at(-1)!.id), true)
  assert.equal(store.deleteTurn(store.turns[0].id), false)
  assert.equal(store.turns.length, 1)
})

test('正文起点合并到上一可见块，继承上块元数据并可一次撤销', () => {
  const store = makeStore()
  store.loadCorpus([
    { line: 1, time: '00:01', speaker: 'A', text: '上方' },
    { line: 2, time: '00:02', speaker: 'B', text: '当前' },
  ])
  const [previous, current] = store.turns

  const result = store.mergeTurnWithPreviousVisible(current.id)
  assert.deepEqual(result, { turnId: previous.id, focusRawOffset: 2 })
  assert.equal(store.turns.length, 1)
  assert.equal(store.turns[0].rawText, '上方当前')
  assert.equal(store.turns[0].resolvedSpeaker, 'A')
  assert.equal(store.turns[0].rawTime, '00:01')
  assert.equal(store.editingTurnId, previous.id)
  assert.equal(store.canUndoTop('merge-block', previous.id), true)

  assert.equal(store.undoLast(), true)
  assert.deepEqual(store.turns.map(turn => turn.rawText), ['上方', '当前'])
  assert.deepEqual(store.turns.map(turn => turn.resolvedSpeaker), ['A', 'B'])
})

test('合并正文时将夹层附着纯标注按原顺序并入，撤销恢复全部块', () => {
  const store = makeStore()
  store.loadCorpus([
    { line: 1, time: '00:01', speaker: 'A', text: '上方' },
    { line: 2, time: '00:01', speaker: 'A', text: '(1.5)' },
    { line: 3, time: '00:02', speaker: 'B', text: '当前' },
  ])
  const previousId = store.turns[0].id
  const currentId = store.turns[2].id

  const result = store.mergeTurnWithPreviousVisible(currentId)
  assert.deepEqual(result, { turnId: previousId, focusRawOffset: '上方(1.5)'.length })
  assert.deepEqual(store.turns.map(turn => turn.rawText), ['上方(1.5)当前'])

  assert.equal(store.undoLast(), true)
  assert.deepEqual(store.turns.map(turn => turn.rawText), ['上方', '(1.5)', '当前'])
})

test('首个文本块没有上方块时不执行合并', () => {
  const store = makeStore()
  assert.equal(store.mergeTurnWithPreviousVisible(store.turns[0].id), null)
  assert.deepEqual(store.turns.map(turn => turn.rawText), ['原始文本'])
})

test('删除与合并结果可通过草稿 JSON 和 sidecar 完整重开', () => {
  const store = makeStore()
  store.loadCorpus([
    { line: 1, time: '00:01', speaker: 'A', text: '甲' },
    { line: 2, time: '00:02', speaker: 'B', text: '删除我' },
    { line: 3, time: '00:03', speaker: 'C', text: '乙' },
  ])
  assert.equal(store.deleteTurn(store.turns[1].id), true)
  assert.ok(store.mergeTurnWithPreviousVisible(store.turns[1].id))
  const serialized = store.turns.map(turn => ({
    time: turn.rawTime,
    speaker: turn.speaker,
    text: turn.rawText,
    status: turn.status,
  }))
  const sidecar = store.buildSidecar('draft')

  setActivePinia(createPinia())
  const reopened = useCorpusStore()
  reopened.loadCorpus(serialized, sidecar)
  assert.deepEqual(reopened.turns.map(turn => turn.rawText), ['甲乙'])
  assert.deepEqual(reopened.turns.map(turn => turn.resolvedSpeaker), ['A'])
  assert.equal(reopened.hasUnsavedChanges, true)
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
