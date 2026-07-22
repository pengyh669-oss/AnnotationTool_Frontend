import assert from 'node:assert/strict'
import test from 'node:test'
import { normalizeCorpus } from '../parsers/corpusNormalizer'
import type { RawCorpusInput } from '../types/corpus'
import {
  buildCorpusDisplayItems,
  isStandaloneWarningAnnotationTurn,
} from './corpusDisplay'
import { resolveMergedTextCursor, shouldMergeOnBackspace } from './corpusEditing'

function makeTurns(texts: string[]) {
  const input: RawCorpusInput = texts.map((text, index) => ({
    line: index + 1,
    time: '00:01',
    speaker: 'A',
    text,
  }))
  return normalizeCorpus(input, 'display-test')
}

test('带警告的纯标注行只在显示层下挂到紧邻上一文本块', () => {
  const turns = makeTurns(['好的', '(1.5)'])
  assert.equal(isStandaloneWarningAnnotationTurn(turns[1]), true)

  const items = buildCorpusDisplayItems(turns)
  assert.equal(items.length, 1)
  assert.equal(items[0].turn.rawText, '好的')
  assert.deepEqual(items[0].mergedAnnotationTurns.map(turn => turn.rawText), ['(1.5)'])

  assert.equal(turns.length, 2)
  assert.deepEqual(turns.map(turn => turn.rawText), ['好的', '(1.5)'])
})

test('含正文、没有警告或位于首行的标注不会错误合并', () => {
  const mixed = makeTurns(['好的', '嗯(1.5)'])
  assert.equal(isStandaloneWarningAnnotationTurn(mixed[1]), false)
  assert.equal(buildCorpusDisplayItems(mixed).length, 2)

  const noWarning = makeTurns(['好的', '(1.5)'])
  noWarning[1].warnings = []
  assert.equal(isStandaloneWarningAnnotationTurn(noWarning[1]), false)

  const annotationFirst = makeTurns(['(1.5)', '好的'])
  assert.equal(buildCorpusDisplayItems(annotationFirst).length, 2)

  const differentTime = normalizeCorpus([
    { line: 1, time: '00:01', speaker: 'A', text: '好的' },
    { line: 2, time: '00:02', speaker: 'A', text: '(1.5)' },
  ], 'display-time-test')
  assert.equal(buildCorpusDisplayItems(differentTime).length, 2)
})

test('连续纯标注行逐行下挂，正在编辑的标注行保持独立', () => {
  const turns = makeTurns(['好的', '(1.5)', '(.)'])
  const merged = buildCorpusDisplayItems(turns)
  assert.deepEqual(
    merged[0].mergedAnnotationTurns.map(turn => turn.rawText),
    ['(1.5)', '(.)'],
  )

  const editing = buildCorpusDisplayItems(turns, turns[1].id)
  assert.equal(editing.length, 2)
  assert.equal(editing[1].turn.id, turns[1].id)
  assert.deepEqual(editing[1].mergedAnnotationTurns.map(turn => turn.rawText), ['(.)'])
})

test('只有第一个正文输入框的折叠起点响应普通 Backspace', () => {
  const base = {
    key: 'Backspace',
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    isComposing: false,
    selectionStart: 0,
    selectionEnd: 0,
    isFirstTextToken: true,
  }
  assert.equal(shouldMergeOnBackspace(base), true)
  assert.equal(shouldMergeOnBackspace({ ...base, selectionStart: 1, selectionEnd: 1 }), false)
  assert.equal(shouldMergeOnBackspace({ ...base, selectionEnd: 2 }), false)
  assert.equal(shouldMergeOnBackspace({ ...base, isFirstTextToken: false }), false)
  assert.equal(shouldMergeOnBackspace({ ...base, ctrlKey: true }), false)
  assert.equal(shouldMergeOnBackspace({ ...base, isComposing: true }), false)
})

test('合并后的正文焦点定位到拼接点或标注后的下一个正文输入框', () => {
  assert.deepEqual(resolveMergedTextCursor([{ start: 0, length: 4 }], 2), { index: 0, cursor: 2 })
  assert.deepEqual(
    resolveMergedTextCursor([{ start: 0, length: 2 }, { start: 7, length: 2 }], 7),
    { index: 1, cursor: 0 },
  )
})
