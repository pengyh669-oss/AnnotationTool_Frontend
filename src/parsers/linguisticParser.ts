import type {
  CorpusWarning,
  CorpusWarningType,
  LinguisticTag,
  LinguisticTagType,
} from '@/types/corpus'

export interface ParseTextResult {
  cleanText: string
  tags: LinguisticTag[]
  warnings: CorpusWarning[]
}

interface LocalTag {
  type: LinguisticTagType
  symbol: string
  description: string
  startIndex: number
  endIndex: number
  rawStartIndex: number
  rawEndIndex: number
}

const pauseMap: Record<string, { type: LinguisticTagType; description: string }> = {
  '(.)': { type: 'microPause', description: '微停顿' },
  '(-)': { type: 'shortPause', description: '短停顿' },
  '(--)': { type: 'mediumPause', description: '中等停顿' },
  '(---)': { type: 'longPause', description: '长停顿' },
}

const uncertainSymbols = new Set(['(si)', '(y)', '(xx)', '(上X)'])
const prosodyMarkers = new Set(['f', 'ff', 'p', 'all', 'laughing'])

function makeWarning(
  line: number,
  type: CorpusWarningType,
  message: string,
  index: number,
): CorpusWarning {
  return {
    id: `line-${line}-${type}-${index}`,
    line,
    type,
    message,
  }
}

function clampTagIndex(cleanLength: number): { startIndex: number; endIndex: number } {
  if (cleanLength <= 0) return { startIndex: 0, endIndex: 0 }
  const index = cleanLength - 1
  return { startIndex: index, endIndex: index }
}

export function parseLinguisticText(rawText: string, line: number): ParseTextResult {
  const tags: LocalTag[] = []
  const warnings: CorpusWarning[] = []
  const cleanParts: string[] = []

  function addTag(tag: LocalTag) {
    tags.push(tag)
  }

  function addAttachedTag(
    type: LinguisticTagType,
    symbol: string,
    description: string,
    rawStartIndex: number,
    rawEndIndex: number,
    preferNext = false,
  ) {
    const cleanLength = cleanParts.join('').length
    const fallback = clampTagIndex(cleanLength)
    const index = preferNext ? cleanLength : fallback.startIndex
    addTag({
      type,
      symbol,
      description,
      startIndex: index,
      endIndex: index,
      rawStartIndex,
      rawEndIndex,
    })
  }

  function appendText(text: string) {
    cleanParts.push(text)
  }

  function parseRangeContent(content: string, rawOffset: number) {
    const before = cleanParts.join('').length
    const nested = parseLinguisticText(content, line)
    appendText(nested.cleanText)

    for (const nestedTag of nested.tags) {
      addTag({
        type: nestedTag.type,
        symbol: nestedTag.symbol,
        description: nestedTag.description,
        startIndex: before + nestedTag.startIndex,
        endIndex: before + nestedTag.endIndex,
        rawStartIndex: rawOffset + nestedTag.rawStartIndex,
        rawEndIndex: rawOffset + nestedTag.rawEndIndex,
      })
    }

    for (const nestedWarning of nested.warnings) {
      warnings.push({
        ...nestedWarning,
        id: `${nestedWarning.id}-nested-${rawOffset}`,
      })
    }

    return {
      startIndex: before,
      endIndex: Math.max(before, before + nested.cleanText.length - 1),
    }
  }

  let i = 0
  while (i < rawText.length) {
    const rest = rawText.slice(i)

    if (rest.startsWith('<<')) {
      const markerEnd = rawText.indexOf('>', i + 2)
      if (markerEnd === -1) {
        warnings.push(makeWarning(line, 'UNCLOSED_PROSODY', '未闭合的语调标注。', i))
        appendText(rawText.slice(i))
        break
      }

      const marker = rawText.slice(i + 2, markerEnd)
      if (!prosodyMarkers.has(marker)) {
        warnings.push(makeWarning(line, 'UNKNOWN_SYMBOL', `未知范围标注：<<${marker}>`, i))
        appendText(rawText[i])
        i += 1
        continue
      }

      const closeIndex = rawText.indexOf('>', markerEnd + 1)
      if (closeIndex === -1) {
        warnings.push(makeWarning(line, 'UNCLOSED_PROSODY', '未闭合的语调标注。', i))
        const content = rawText.slice(markerEnd + 1)
        const range = parseRangeContent(content, markerEnd + 1)
        addTag({
          type: marker === 'laughing' ? 'laughter' : 'prosody',
          symbol: `<<${marker}>`,
          description: marker === 'laughing' ? '笑声语段' : `语调标注：${marker}`,
          startIndex: range.startIndex,
          endIndex: range.endIndex,
          rawStartIndex: i,
          rawEndIndex: rawText.length - 1,
        })
        break
      }

      const content = rawText.slice(markerEnd + 1, closeIndex)
      const range = parseRangeContent(content, markerEnd + 1)
      addTag({
        type: marker === 'laughing' ? 'laughter' : 'prosody',
        symbol: `<<${marker}>`,
        description: marker === 'laughing' ? '笑声语段' : `语调标注：${marker}`,
        startIndex: range.startIndex,
        endIndex: range.endIndex,
        rawStartIndex: i,
        rawEndIndex: closeIndex,
      })
      i = closeIndex + 1
      continue
    }

    if (rest.startsWith('((laughter))') || rest.startsWith('((click))')) {
      const symbol = rest.startsWith('((laughter))') ? '((laughter))' : '((click))'
      const display = symbol === '((laughter))' ? '笑声' : '咂嘴声'
      const startIndex = cleanParts.join('').length
      appendText(display)
      addTag({
        type: 'nonverbal',
        symbol,
        description: symbol === '((laughter))' ? '非言语事件：笑声' : '非言语事件：咂嘴声',
        startIndex,
        endIndex: startIndex + display.length - 1,
        rawStartIndex: i,
        rawEndIndex: i + symbol.length - 1,
      })
      i += symbol.length
      continue
    }

    const pauseSymbol = Object.keys(pauseMap).find(symbol => rest.startsWith(symbol))
    if (pauseSymbol) {
      const { type, description } = pauseMap[pauseSymbol]
      addAttachedTag(type, pauseSymbol, description, i, i + pauseSymbol.length - 1)
      i += pauseSymbol.length
      continue
    }

    const timedPause = rest.match(/^\(\d+(?:\.\d+)?\)/)
    if (timedPause) {
      const symbol = timedPause[0]
      addAttachedTag('timedPause', symbol, `计时停顿：${symbol.slice(1, -1)} 秒`, i, i + symbol.length - 1)
      i += symbol.length
      continue
    }

    const uncertainSymbol = Array.from(uncertainSymbols).find(symbol => rest.startsWith(symbol))
    if (uncertainSymbol) {
      addAttachedTag('uncertain', uncertainSymbol, `不确定标注：${uncertainSymbol}`, i, i + uncertainSymbol.length - 1)
      i += uncertainSymbol.length
      continue
    }

    if (rest.startsWith('°hh')) {
      addAttachedTag('breathing', '°hh', '吸气或呼气标注', i, i + 2)
      i += 3
      continue
    }

    if (rest.startsWith('?')) {
      addAttachedTag('glottalStop', '?', '喉塞音', i, i)
      i += 1
      continue
    }

    if (rest.startsWith('ʔ')) {
      addAttachedTag('cutoff', 'ʔ', '截断或声门塞音', i, i)
      i += 1
      continue
    }

    if (rest.startsWith('::')) {
      addAttachedTag('elongation', '::', '长音延长', i, i + 1)
      i += 2
      continue
    }

    if (rest.startsWith(':')) {
      addAttachedTag('elongation', ':', '长音延长', i, i)
      i += 1
      continue
    }

    if (rest.startsWith('[')) {
      addAttachedTag('overlap', '[', '重叠发言起点', i, i, true)
      i += 1
      continue
    }

    if (rest.startsWith('=')) {
      addAttachedTag('latching', '=', '紧接发言', i, i)
      i += 1
      continue
    }

    if (rest.startsWith('(')) {
      const closeIndex = rawText.indexOf(')', i + 1)
      if (closeIndex > i) {
        const symbol = rawText.slice(i, closeIndex + 1)
        const content = rawText.slice(i + 1, closeIndex)
        addAttachedTag('uncertain', symbol, `不确定发音：${content}`, i, closeIndex)
        i = closeIndex + 1
        continue
        if (/[\u4e00-\u9fff]/.test(content)) {
          appendText(symbol)
          i = closeIndex + 1
          continue
        }

        warnings.push(makeWarning(line, 'UNKNOWN_SYMBOL', `未知括号标注：${symbol}`, i))
        addAttachedTag('unknown', symbol, `未知括号标注：${symbol}`, i, closeIndex)
        i = closeIndex + 1
        continue
      }
    }

    appendText(rawText[i])
    i += 1
  }

  let cleanText = cleanParts.join('')
  if (!cleanText.trim()) {
    warnings.push(makeWarning(line, 'EMPTY_TEXT', '文本内容为空。', rawText.length))
    if (tags.length > 0) cleanText = '∅'
  }

  const normalizedTags = tags.map((tag, index): LinguisticTag => ({
    id: `line-${line}-tag-${index}`,
    ...tag,
    startIndex: Math.max(0, Math.min(tag.startIndex, Math.max(cleanText.length - 1, 0))),
    endIndex: Math.max(0, Math.min(tag.endIndex, Math.max(cleanText.length - 1, 0))),
    startTime: null,
    endTime: null,
  }))

  return {
    cleanText,
    tags: normalizedTags,
    warnings,
  }
}
