import { describe, expect, it } from 'vitest'
import {
  isScannablePath,
  PROBLEMS_MAX_PER_FILE,
  profileOf,
  scanProblems,
  shouldScanFileSize,
} from '../src/diagnostics'

function codesOf(relPath: string, content: string) {
  return scanProblems(relPath, content).map((item) => item.code)
}

describe('profileOf / path filters', () => {
  it('maps code extensions to profiles and leaves unknown extensions profile-less', () => {
    expect(profileOf('src/a.ts')?.singleLineStrings).toContain('"')
    expect(profileOf('src/b.rs')?.rustLifetimes).toBe(true)
    expect(profileOf('c.json')?.checkJson).toBe(true)
    expect(profileOf('README.md')).toBeNull()
    expect(profileOf('config.yaml')).toBeNull()
  })

  it('skips binary paths and oversized files', () => {
    expect(isScannablePath('assets/logo.png')).toBe(false)
    expect(isScannablePath('src/app.ts')).toBe(true)
    expect(shouldScanFileSize(1024)).toBe(true)
    expect(shouldScanFileSize(2 * 1024 * 1024)).toBe(false)
    expect(shouldScanFileSize(undefined)).toBe(true)
  })
})

describe('bracket balance', () => {
  it('reports nothing for balanced code', () => {
    const content = [
      'export function demo(limit: number): string {',
      "  const list = [1, 2, 3].map((n) => n * limit)",
      '  return `${list.join(",")}`',
      '}',
    ].join('\n')
    expect(scanProblems('src/demo.ts', content)).toEqual([])
  })

  it('reports an unmatched opening bracket at its position', () => {
    const items = scanProblems('src/demo.ts', 'function f() {\n  const a = [1, 2,\n}')
    const open = items.find((item) => item.code === 'unbalancedOpen')
    expect(open).toMatchObject({ line: 2, severity: 'error' })
    expect(open?.params?.char).toBe('[')
  })

  it('reports the first stray closing bracket per type only', () => {
    const items = scanProblems('src/demo.ts', 'const a = 1)\nconst b = 2)\n]')
    const closes = items.filter((item) => item.code === 'unbalancedClose')
    // One per bracket type: `)` on line 1 and `]` on line 3.
    expect(closes).toHaveLength(2)
    expect(closes[0]).toMatchObject({ line: 1, params: { char: ')' } })
    expect(closes[1]).toMatchObject({ line: 3, params: { char: ']' } })
  })

  it('ignores brackets inside strings, template literals and comments', () => {
    const content = [
      "const url = 'http://example.com/(index)'",
      'const tpl = `pick (one) [two] {three}`',
      '// comment with (parens) [brackets] {braces}',
      '/* block (comment) */',
      'const ok = (1 + 2) * 3',
    ].join('\n')
    expect(scanProblems('src/demo.ts', content)).toEqual([])
  })

  it('plain CSS has no line comments, so unquoted url() stays balanced', () => {
    expect(profileOf('a.css')?.lineComments).toEqual([])
    const css = 'a {\n  background: url(https://example.com/i.png);\n  color: red;\n}'
    expect(scanProblems('styles/main.css', css)).toEqual([])
  })

  it('masks unterminated single-line strings without cascading miscounts', () => {
    const content = "const note = 'missing closer\nconst after = (1)\n}"
    const items = scanProblems('src/demo.ts', content)
    const unterminated = items.find((item) => item.code === 'unterminatedString')
    expect(unterminated).toMatchObject({ line: 1, severity: 'error' })
    // The rest of the file is unaffected: `(1)` balances and `}` would be stray.
    expect(items.filter((item) => item.code === 'unbalancedClose')).toHaveLength(1)
  })

  it('handles Rust string literals spanning lines and lifetimes', () => {
    const content = [
      'fn demo(name: &str) {',
      "    let msg = \"line one",
      'line two\";',
      "    let c = '(';",
      "    let lifetime: &'static str = name;",
      '}',
    ].join('\n')
    const items = scanProblems('src/lib.rs', content)
    // The multi-line string masks both text lines; the '(' char and the
    // lifetime stay out of the bracket counts; braces balance.
    expect(items).toEqual([])
  })
})

describe('unterminated comments', () => {
  it('reports a block comment without its closer', () => {
    const items = scanProblems('src/demo.ts', 'const a = 1\n/* never closed\nconst b = 2')
    expect(items.map((item) => item.code)).toContain('unterminatedComment')
    const comment = items.find((item) => item.code === 'unterminatedComment')
    expect(comment).toMatchObject({ line: 2 })
  })
})

describe('JSON validation', () => {
  it('reports parse errors for plain JSON files', () => {
    const content = '{\n  "name": "demo",\n  "items": [1, 2\n}'
    const items = scanProblems('data/config.json', content)
    const json = items.find((item) => item.code === 'invalidJson')
    expect(json?.severity).toBe('error')
    expect(json).toBeDefined()
  })

  it('stays silent for JSONC-style files with comments', () => {
    const content = '{\n  // trailing commas are fine here\n  "name": "demo"\n,}'
    // Comments exist, so the file is JSONC — no report even though `,}` is broken.
    expect(scanProblems('tsconfig.json', content).map((item) => item.code)).not.toContain(
      'invalidJson',
    )
  })

  it('does not treat // inside string values as JSONC comments', () => {
    const content = '{\n  "url": "https://example.com",\n  "items": [1,\n}'
    expect(scanProblems('data/x.json', content).map((item) => item.code)).toContain('invalidJson')
  })
})

describe('caps and unknown extensions', () => {
  it('files without a code profile are not scanned at all', () => {
    const content = '# Title\n\n```ts\nconst broken = [1, 2\n```\n\n// TODO: finish doc\n'
    expect(codesOf('README.md', content)).toEqual([])
    expect(codesOf('notes.txt', '// TODO: write\nconst x = (1\n')).toEqual([])
  })

  it('TODO markers are not problems', () => {
    const content = '// TODO: fix\n// FIXME later\nconst xxx = "TODO in string"\n'
    expect(scanProblems('src/demo.ts', content)).toEqual([])
  })

  it('caps problems per file', () => {
    const content = Array.from({ length: PROBLEMS_MAX_PER_FILE + 10 }, (_, i) => `const a${i} = 'unclosed ${i}`).join('\n')
    expect(scanProblems('src/demo.ts', content)).toHaveLength(PROBLEMS_MAX_PER_FILE)
  })
})

describe('real-world false positives (regression corpus)', () => {
  it('masks regex literals — brackets and quotes inside stay unreported', () => {
    const content = [
      'const OPEN_PAREN = /\\(/;',
      'if (/[",]/.test(value)) {}',
      'const p = rel.replace(/\\//g, sep)',
      "const seg = /^[A-Za-z0-9\\-_.~+@(),$!*'%;:]+$/",
      'const escaped = raw.replace(/"/g, "&quot;")',
      'const dirs = [/^solid-js/, /^@lite-ide\\//, /^liteide$/]',
    ].join('\n')
    expect(scanProblems('src/demo.ts', content)).toEqual([])
  })

  it('still treats division as division, not a regex start', () => {
    expect(scanProblems('src/demo.ts', 'const avg = (a + b) / 2 / count')).toEqual([])
  })

  it('masks a regex literal right after the return keyword', () => {
    const content = 'function f(s: string): boolean {\n  return /^\\s*[^{;]*\\{/.test(s)\n}'
    expect(scanProblems('src/demo.ts', content)).toEqual([])
  })

  it('masks a regex literal after an arrow function body', () => {
    const content = [
      'const isQuote = (s: string) => /[\'"]/.test(s)',
      'const tight = (s) => /[{;]/.test(s)',
    ].join('\n')
    expect(scanProblems('src/demo.ts', content)).toEqual([])
  })

  it('does not start a block comment at a glob in JSX text', () => {
    const content = [
      'export function Demo() {',
      '  return (',
      '    <p class="font-mono">src/*.tmp</p>',
      '  )',
      '}',
    ].join('\n')
    expect(scanProblems('src/Demo.tsx', content)).toEqual([])
  })

  it('still masks compact real comments glued to an identifier', () => {
    expect(scanProblems('src/demo.ts', 'let x = a/* note ( */ + 1')).toEqual([])
  })

  it('does not start a string at an apostrophe in JSX text', () => {
    const content = "export function Demo() {\n  return <p>Don't panic</p>\n}"
    expect(scanProblems('src/Demo.tsx', content)).toEqual([])
  })

  it('masks Rust byte and char literals after a word character', () => {
    const content = ['pub fn demo() {', "    let open = b'(';", "    let close = b')';", '}'].join('\n')
    expect(scanProblems('src/lib.rs', content)).toEqual([])
  })

  it('masks Rust raw strings whose backslash would swallow the closer', () => {
    // `r"\"` is a complete literal: escapes are literal in raw strings.
    const content = [
      'fn key_of(path: &str) -> String {',
      '    let unified = path.trim().replace(\'/\', r"\\");',
      '}',
    ].join('\n')
    expect(scanProblems('src/lib.rs', content)).toEqual([])
  })

  it('masks Windows path raw strings and hash-delimited raw strings', () => {
    const content = [
      'let stripped = resolved.strip_prefix(r"\\\\?\\");',
      'const text = r#"he said "hi" loudly"#;',
      'const pattern = r"\\d+\\s*";',
    ].join('\n')
    expect(scanProblems('src/lib.rs', content)).toEqual([])
  })

  it('keeps identifier-adjacent quotes in Rust as normal strings', () => {
    const content = 'let s = other"x";\nlet t = br"bytes\\";'
    expect(scanProblems('src/lib.rs', content)).toEqual([])
  })

  it('masks strings directly after keywords in minified code', () => {
    // Minified JS emits `case')':` with no space after the keyword.
    expect(scanProblems('dist/app.min.js', "switch(v){case')':f()}")).toEqual([])
  })

  it('does not treat :// in an unquoted scss url() as a line comment', () => {
    const css = 'a {\n  background: url(http://example.com/a.png);\n  color: red;\n}'
    expect(scanProblems('styles/main.scss', css)).toEqual([])
  })

  it('still treats a comment after a ternary colon as a comment', () => {
    expect(scanProblems('src/demo.ts', 'const y = cond ? 1 :// note ( unbalanced\nconst z = 1')).toEqual([])
  })
})
