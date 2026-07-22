export interface BackspaceMergeIntent {
  key: string
  ctrlKey: boolean
  metaKey: boolean
  altKey: boolean
  isComposing: boolean
  selectionStart: number
  selectionEnd: number
  isFirstTextToken: boolean
}

export function shouldMergeOnBackspace(intent: BackspaceMergeIntent) {
  return intent.key === 'Backspace'
    && !intent.ctrlKey
    && !intent.metaKey
    && !intent.altKey
    && !intent.isComposing
    && intent.selectionStart === 0
    && intent.selectionEnd === 0
    && intent.isFirstTextToken
}

export function resolveMergedTextCursor(
  ranges: Array<{ start: number; length: number }>,
  rawOffset: number,
) {
  if (!ranges.length) return null
  let index = ranges.findIndex(range => rawOffset >= range.start && rawOffset <= range.start + range.length)
  if (index === -1) index = ranges.findIndex(range => range.start >= rawOffset)
  if (index === -1) index = ranges.length - 1
  const range = ranges[index]
  return {
    index,
    cursor: Math.max(0, Math.min(range.length, rawOffset - range.start)),
  }
}
