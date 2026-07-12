import type { LinguisticTagType } from '@/types/corpus'

export interface AnnotationSymbolOption {
  symbol: string
  tagType: LinguisticTagType
}

export const defaultAnnotationSymbols: AnnotationSymbolOption[] = [
  { symbol: '(.)', tagType: 'microPause' },
  { symbol: '(-)', tagType: 'shortPause' },
  { symbol: '(--)', tagType: 'mediumPause' },
  { symbol: '(---)', tagType: 'longPause' },
  { symbol: '(1.0)', tagType: 'timedPause' },
  { symbol: '((laughter))', tagType: 'nonverbal' },
  { symbol: '((click))', tagType: 'nonverbal' },
  { symbol: '<<f>', tagType: 'prosody' },
  { symbol: '<<ff>', tagType: 'prosody' },
  { symbol: '<<p>', tagType: 'prosody' },
  { symbol: '<<all>', tagType: 'prosody' },
  { symbol: '<<laughing>', tagType: 'laughter' },
  { symbol: '[', tagType: 'overlap' },
  { symbol: '=', tagType: 'latching' },
  { symbol: '::', tagType: 'elongation' },
  { symbol: ':', tagType: 'elongation' },
  { symbol: '?', tagType: 'glottalStop' },
  { symbol: '°hh', tagType: 'breathing' },
  { symbol: '掳hh', tagType: 'breathing' },
  { symbol: '蕯', tagType: 'cutoff' },
]

const annotationMatchers: {
  match: RegExp
  tagType: LinguisticTagType
}[] = [
  { match: /^<<[^>\n]+>/, tagType: 'prosody' },
  { match: /^\(\((?:laughter|click)\)\)/, tagType: 'nonverbal' },
  { match: /^\(---\)/, tagType: 'longPause' },
  { match: /^\(--\)/, tagType: 'mediumPause' },
  { match: /^\(-\)/, tagType: 'shortPause' },
  { match: /^\(\.\)/, tagType: 'microPause' },
  { match: /^\(\d+(?:\.\d+)?\)/, tagType: 'timedPause' },
  { match: /^\([^)]+\)/, tagType: 'uncertain' },
  { match: /^(?:°hh|掳hh)/, tagType: 'breathing' },
  { match: /^蕯/, tagType: 'cutoff' },
  { match: /^\?/, tagType: 'glottalStop' },
  { match: /^::/, tagType: 'elongation' },
  { match: /^:/, tagType: 'elongation' },
  { match: /^\[/, tagType: 'overlap' },
  { match: /^=/, tagType: 'latching' },
]

export function getAnnotationType(symbol: string): LinguisticTagType {
  return matchAnnotationAtStart(symbol)?.tagType ?? 'unknown'
}

export function matchAnnotationAtStart(text: string): AnnotationSymbolOption | null {
  for (const matcher of annotationMatchers) {
    const matched = text.match(matcher.match)?.[0]
    if (matched) {
      return {
        symbol: matched,
        tagType: matcher.tagType,
      }
    }
  }

  return null
}

export function uniqueAnnotationSymbols(symbols: AnnotationSymbolOption[]) {
  const seen = new Set<string>()
  const unique: AnnotationSymbolOption[] = []

  for (const symbol of symbols) {
    if (!symbol.symbol || seen.has(symbol.symbol)) continue
    seen.add(symbol.symbol)
    unique.push(symbol)
  }

  return unique
}
