import { describe, expect, it } from 'vitest'
import {
  buildCompletionUserPrompt,
  COMPLETION_MAX_CHARS,
  COMPLETION_PREFIX_CHARS,
  COMPLETION_SUFFIX_CHARS,
  sanitizeCompletionText,
  sliceCompletionContext,
} from '../src/ai-complete'

describe('sliceCompletionContext', () => {
  it('keeps the whole document when both windows cover it', () => {
    const doc = 'const a = 1\nconst b = 2'
    const slice = sliceCompletionContext(doc, doc.length)
    expect(slice.prefix).toBe(doc)
    expect(slice.suffix).toBe('')
  })

  it('snaps the prefix cut to the next line start, not mid-line', () => {
    // Build a doc where the prefix window starts inside "line0" of a long line.
    const longLine = 'x'.repeat(COMPLETION_PREFIX_CHARS + 50)
    const doc = `${longLine}\nshort line A\nshort line B`
    const slice = sliceCompletionContext(doc, doc.length)
    // The far end of the prefix window sits inside the long line; the slice
    // must start at the beginning of "short line A" instead.
    expect(slice.prefix.startsWith('short line A\nshort line B')).toBe(true)
    expect(slice.suffix).toBe('')
  })

  it('snaps the suffix cut to the end of its last full line', () => {
    // The suffix window ends inside the long line; the cut must extend to the
    // end of that line and never include half of "last line".
    const longLine = 'y'.repeat(COMPLETION_SUFFIX_CHARS + 50)
    const doc = `a\n${longLine}\nlast line`
    const slice = sliceCompletionContext(doc, 0)
    expect(slice.prefix).toBe('')
    expect(slice.suffix.startsWith('a\n')).toBe(true)
    expect(slice.suffix.endsWith(longLine)).toBe(true)
    expect(slice.suffix).not.toContain('last line')
  })

  it('keeps the character window when the tail is one long line', () => {
    // Minified code / long data rows: the nearest context must survive even
    // though no line boundary exists within the window.
    const doc = 'x'.repeat(COMPLETION_PREFIX_CHARS + 100)
    const slice = sliceCompletionContext(doc, doc.length)
    expect(slice.prefix).toHaveLength(COMPLETION_PREFIX_CHARS)
    expect(slice.suffix).toBe('')
  })

  it('keeps the suffix character window on a single-long-line document', () => {
    const doc = 'y'.repeat(COMPLETION_SUFFIX_CHARS + 100)
    const slice = sliceCompletionContext(doc, 0)
    expect(slice.prefix).toBe('')
    expect(slice.suffix).toHaveLength(COMPLETION_SUFFIX_CHARS)
  })

  it('returns both sides when the cursor is mid-document', () => {
    const doc = 'one\ntwo\nthree\nfour'
    const pos = doc.indexOf('three')
    const slice = sliceCompletionContext(doc, pos)
    expect(slice.prefix).toBe('one\ntwo\n')
    expect(slice.suffix).toBe('three\nfour')
  })

  it('never includes content beyond the cursor in the prefix', () => {
    const doc = 'hello world'
    const slice = sliceCompletionContext(doc, 5)
    expect(slice.prefix).toBe('hello')
    expect(slice.suffix).toBe(' world')
  })
})

describe('buildCompletionUserPrompt', () => {
  it('carries file identity, language and both context slices', () => {
    const prompt = buildCompletionUserPrompt({
      fileName: 'src/kernel.ts',
      language: 'TypeScript',
      prefix: 'function greet() {',
      suffix: '\n}\n',
    })
    expect(prompt).toContain('src/kernel.ts')
    expect(prompt).toContain('TypeScript')
    expect(prompt).toContain('function greet() {')
    expect(prompt).toContain('\n}\n')
    expect(prompt).toContain('<insert_here/>')
  })
})

describe('sanitizeCompletionText', () => {
  it('passes plain code through unchanged', () => {
    expect(sanitizeCompletionText('foo(bar);')).toBe('foo(bar);')
  })

  it('returns empty for empty or whitespace replies', () => {
    expect(sanitizeCompletionText('')).toBe('')
    expect(sanitizeCompletionText('   \n  ')).toBe('')
  })

  it('keeps leading newline/indent of block continuations, trims the tail', () => {
    // The exact insertion after an opening brace: stripping the leading
    // whitespace would glue the block onto the current line.
    expect(sanitizeCompletionText('\n  const a = 1;\n}  \n\n')).toBe('\n  const a = 1;\n}')
  })

  it('strips a wrapping markdown fence with language tag', () => {
    const raw = '```ts\nfoo(bar);\nbaz();\n```'
    expect(sanitizeCompletionText(raw)).toBe('foo(bar);\nbaz();')
  })

  it('strips a single-line inline fence', () => {
    expect(sanitizeCompletionText('```foo()```')).toBe('foo()')
  })

  it('drops explanations appended after the closing fence', () => {
    const raw = '```\nfoo(bar);\n```\nThis inserts a call to foo.'
    expect(sanitizeCompletionText(raw)).toBe('foo(bar);')
  })

  it('keeps an unterminated fence body', () => {
    expect(sanitizeCompletionText('```js\nfoo();')).toBe('foo();')
  })

  it('caps the suggestion length', () => {
    const long = 'a'.repeat(COMPLETION_MAX_CHARS + 500)
    expect(sanitizeCompletionText(long)).toHaveLength(COMPLETION_MAX_CHARS)
  })
})
