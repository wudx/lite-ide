/**
 * Heuristic diagnostics engine for the Problems panel.
 *
 * LiteIDE has no language servers, so "possible errors" come from a masked
 * lexical scan: strings, regex literals and comments are blanked out
 * (preserving line and column positions), then a small set of high-signal
 * checks runs on the masked text. Results are intentionally approximate —
 * the panel sells "possible" errors, not compiler truth.
 *
 * A few word-boundary guards keep non-code text from tripping the scanner:
 * a quote right after a word character is a contraction (`Don't`) or digit
 * separator (`1'000`), not a string; a `slash-star` right after a word
 * character is a JSX-text glob (`src/*.tmp`), not a comment; and `://` is a
 * URL scheme, not a line comment. Files with unknown extensions are not
 * scanned at all, so markdown snippets or configs never produce bracket
 * false positives.
 */

export type ProblemSeverity = 'error' | 'warning'

export type ProblemCode =
  | 'unbalancedOpen'
  | 'unbalancedClose'
  | 'unterminatedComment'
  | 'unterminatedString'
  | 'invalidJson'

export interface ProblemItem {
  severity: ProblemSeverity
  /** 1-based line of the problem site. */
  line: number
  /** 1-based column of the problem site. */
  column: number
  code: ProblemCode
  /** i18n interpolation params, rendered by the view via `problems.diag.*`. */
  params?: Record<string, string | number>
}

/** Per-type bracket stacks are independent: nesting mismatches across types stay unreported. */
const BRACKET_PAIRS: Record<string, string> = { '(': ')', '[': ']', '{': '}' }
const CLOSE_TO_OPEN = new Map(Object.entries(BRACKET_PAIRS).map(([open, close]) => [close, open]))

/** Never scanned: binary or asset-like files the lexical checks can't say anything about. */
const BINARY_EXT_PATTERN =
  /\.(png|jpe?g|gif|webp|avif|ico|bmp|svg|wav|mp3|ogg|flac|webm|mp4|mov|avi|mkv|woff2?|ttf|otf|eot|zip|gz|tar|rar|7z|pdf|wasm|exe|dll|so|dylib|psd|ai|xlsx?|docx?|pptx?)$/i

/** Upper bounds keeping a pathological tree from flooding the panel. */
export const PROBLEMS_MAX_FILE_BYTES = 1024 * 1024
export const PROBLEMS_MAX_FILES = 5000
export const PROBLEMS_MAX_PER_FILE = 200

export interface LanguageProfile {
  /** Quotes that MUST close on the same line (report unterminated otherwise). */
  singleLineStrings: string[]
  /** Quotes allowed to span lines (JS template literal, Rust string literal). */
  multiLineStrings: string[]
  /** Block comment open/close pairs, e.g. slash-star and star-slash. */
  blockComments: Array<[string, string]>
  /** Line comment openers; plain CSS has none (so `url(http://…)` stays balanced). */
  lineComments: string[]
  /** JS-family regex literals like `/ab+c/g` are masked instead of scanned. */
  regexLiterals?: boolean
  /** Rust-style raw strings `r"…"` / `r#"…"#` are masked without escape processing. */
  rawStrings?: boolean
  /** Rust-style `'a` lifetimes are skipped instead of read as char literals. */
  rustLifetimes?: boolean
  /** Strict JSON.parse validation instead of the lexical checks. */
  checkJson?: boolean
}

const C_LIKE: LanguageProfile = {
  singleLineStrings: ['"', "'"],
  multiLineStrings: [],
  blockComments: [['/*', '*/']],
  lineComments: ['//'],
}

const JS_LIKE: LanguageProfile = {
  singleLineStrings: ['"', "'"],
  multiLineStrings: ['`'],
  blockComments: [['/*', '*/']],
  lineComments: ['//'],
  regexLiterals: true,
}

const CSS_LIKE: LanguageProfile = {
  singleLineStrings: ['"', "'"],
  multiLineStrings: [],
  blockComments: [['/*', '*/']],
  lineComments: [],
}

const SCSS_LIKE: LanguageProfile = { ...CSS_LIKE, lineComments: ['//'] }

/**
 * Code profiles: full lexical checks. Anything else is not scanned — notably
 * Python, whose triple-quoted docstrings and `//` floor division make the
 * JS-flavored lexical checks wrong in both directions.
 */
const PROFILES: Array<[RegExp, LanguageProfile]> = [
  [/\.(ts|tsx|js|jsx|mjs|cjs)$/i, JS_LIKE],
  [/\.(css)$/i, CSS_LIKE],
  [/\.(scss|less|sass)$/i, SCSS_LIKE],
  [
    /\.rs$/i,
    {
      singleLineStrings: ["'"],
      multiLineStrings: ['"'],
      blockComments: [['/*', '*/']],
      lineComments: ['//'],
      rawStrings: true,
      rustLifetimes: true,
    },
  ],
  [/\.(go|java|kt|kts|swift|cs|c|h|cpp|hpp|cc|hh|php|dart|scala|zig)$/i, C_LIKE],
  [/\.(json)$/i, { ...C_LIKE, checkJson: true }],
]

export function profileOf(relPath: string): LanguageProfile | null {
  for (const [pattern, profile] of PROFILES) {
    if (pattern.test(relPath)) return profile
  }
  return null
}

export function isScannablePath(relPath: string): boolean {
  return !BINARY_EXT_PATTERN.test(relPath)
}

export function shouldScanFileSize(bytes: number | undefined): boolean {
  return bytes === undefined || bytes <= PROBLEMS_MAX_FILE_BYTES
}

function isWordChar(ch: string | undefined): boolean {
  return ch !== undefined && /[A-Za-z0-9_$]/.test(ch)
}

/** Index of the last non-whitespace character before `index`, or -1. */
function prevSignificantIndex(content: string, index: number): number {
  for (let k = index - 1; k >= 0; k -= 1) {
    const ch = content[k]!
    if (ch !== ' ' && ch !== '\t' && ch !== '\n' && ch !== '\r') return k
  }
  return -1
}

function identifierEndingAt(content: string, index: number): string {
  let start = index
  while (start >= 0 && isWordChar(content[start])) start -= 1
  return content.slice(start + 1, index + 1)
}

/**
 * Keywords after which an operand can follow with no space — `return /re/`
 * and minified `case'a':`. Deliberately shared by the regex-start decision
 * and the apostrophe guard: both ask "can a keyword be directly followed by
 * this literal?", so a change here intentionally affects both.
 */
const OPERAND_KEYWORDS = new Set([
  'return',
  'typeof',
  'instanceof',
  'in',
  'of',
  'new',
  'delete',
  'void',
  'throw',
  'case',
  'do',
  'else',
  'yield',
  'await',
])

/** Operator characters after which a `/` starts a regex literal. `>` covers arrow functions (`=> /re/`); `<`/`+`/`-` stay out — their division readings (`a </b`, `x++ / 2`) are at least as common. */
const REGEX_PRECEDERS = new Set(['(', '[', '{', ',', '=', ':', '!', '&', '|', '?', ';', '~', '^', '>'])

/**
 * Decide whether the `/` at `index` opens a regex literal (vs. division):
 * allowed at the start of input, after an operator, or after a keyword;
 * after an identifier, number or closing bracket it reads as division —
 * the overwhelmingly more common reading there.
 */
function regexStartsAt(content: string, index: number): boolean {
  const prevIndex = prevSignificantIndex(content, index)
  if (prevIndex < 0) return true
  const prev = content[prevIndex]!
  if (REGEX_PRECEDERS.has(prev)) return true
  if (isWordChar(prev)) return OPERAND_KEYWORDS.has(identifierEndingAt(content, prevIndex))
  return false
}

/**
 * Scan a regex literal opening at `start` (the `/`). Handles escapes and
 * `[...]` character classes (a `/` inside a class does not close). Returns
 * the exclusive end index through trailing flags, or null when no same-line
 * closer exists — then the `/` is left unmasked and read as division.
 */
function regexEndAt(content: string, start: number): number | null {
  const n = content.length
  let j = start + 1
  // `//` is a comment (handled earlier) and `/*` a block comment — neither
  // can open a regex literal.
  if (content[j] === '/' || content[j] === '*') return null
  let inClass = false
  while (j < n) {
    const ch = content[j]!
    if (ch === '\\') {
      j += 2
      continue
    }
    if (ch === '\n') return null
    if (inClass) {
      if (ch === ']') inClass = false
      j += 1
      continue
    }
    if (ch === '[') {
      inClass = true
      j += 1
      continue
    }
    if (ch === '/') {
      j += 1
      while (j < n && /[A-Za-z]/.test(content[j]!)) j += 1
      return j
    }
    j += 1
  }
  return null
}

function lineColOf(content: string, offset: number): { line: number; column: number } {
  let line = 1
  let lineStart = 0
  for (let i = 0; i < offset; i += 1) {
    if (content[i] === '\n') {
      line += 1
      lineStart = i + 1
    }
  }
  return { line, column: offset - lineStart + 1 }
}

interface MaskRegion {
  start: number
  end: number
  kind: 'comment' | 'string'
  terminated: boolean
}

/**
 * Blank out comments, strings and regex literals in `content`, preserving
 * every line break and column so the masked text indexes identically to the
 * source. Unterminated regions still mask to their best extent (rest of line
 * for single-line strings, rest of file for block comments) and stay
 * discoverable through `regions` with `terminated: false`.
 */
function maskSource(
  content: string,
  profile: LanguageProfile,
): { masked: string; regions: MaskRegion[] } {
  const masked = content.split('')
  const regions: MaskRegion[] = []
  const n = content.length
  let i = 0

  const blank = (from: number, to: number) => {
    for (let k = from; k < to && k < n; k += 1) {
      if (masked[k] !== '\n' && masked[k] !== '\r') masked[k] = ' '
    }
  }

  while (i < n) {
    let matched = false

    for (const [open, close] of profile.blockComments) {
      if (!content.startsWith(open, i)) continue
      // `word/*` with no `*/` ahead is glob text in JSX markup (`src/*.tmp`);
      // a real compact comment (`a/* note */`) still has its closer and is
      // masked as usual.
      if (isWordChar(content[i - 1]) && content.indexOf(close, i + open.length) === -1) break
      const end = content.indexOf(close, i + open.length)
      const stop = end === -1 ? n : end + close.length
      blank(i, stop)
      regions.push({ start: i, end: stop, kind: 'comment', terminated: end !== -1 })
      i = stop
      matched = true
      break
    }
    if (matched) continue

    // Line comments mask to end of line — except `word://`, which is a URL
    // scheme inside unquoted url() or JSX text, not a comment (`://` after a
    // non-word `:` as in `cond ? 1 :// note` stays a comment). Strings are
    // consumed before this point, so `http://` inside a quoted literal never
    // lands here; profiles without line comments (plain CSS) keep
    // `url(http://…)` unmasked and therefore balanced.
    const lineComment = profile.lineComments.find((lc) => content.startsWith(lc, i))
    if (lineComment !== undefined && !(content[i - 1] === ':' && isWordChar(content[i - 2]))) {
      const end = content.indexOf('\n', i)
      const stop = end === -1 ? n : end
      blank(i, stop)
      regions.push({ start: i, end: stop, kind: 'comment', terminated: true })
      i = stop
      continue
    }

    // Rust lifetimes like `'a` / `'static`: `'` + identifier WITHOUT a
    // closing quote right after — skip the identifier, mask nothing.
    if (profile.rustLifetimes && content[i] === "'" && isWordChar(content[i + 1]) && content[i + 2] !== "'") {
      i += 1
      while (i < n && isWordChar(content[i])) i += 1
      continue
    }

    // Rust raw strings `r"…"` / `r#"…"#` (also `br"`): backslashes are
    // literal, so escapes must NOT be processed — `r"\"` closes right there,
    // while a plain-string scan would swallow the closing quote and run away
    // across the file. `foo"…"` stays a normal string (the r must not be an
    // identifier continuation).
    const rawPrefix = identifierEndingAt(content, i)
    if (
      profile.rawStrings &&
      content[i] === 'r' &&
      (rawPrefix === 'r' || rawPrefix === 'br') &&
      !isWordChar(content[i + 1])
    ) {
      let hashes = 0
      let k = i + 1
      while (content[k] === '#') {
        hashes += 1
        k += 1
      }
      if (content[k] === '"') {
        const closer = '"' + '#'.repeat(hashes)
        const end = content.indexOf(closer, k + 1)
        const stop = end === -1 ? n : end + closer.length
        blank(i, stop)
        regions.push({ start: i, end: stop, kind: 'string', terminated: end !== -1 })
        i = stop
        continue
      }
    }

    // JS-family regex literal: mask brackets/quotes inside `/(x|y)/` so they
    // stay out of the bracket counts. Without a same-line closer the `/`
    // reads as division and nothing is masked.
    if (profile.regexLiterals && content[i] === '/' && regexStartsAt(content, i)) {
      const end = regexEndAt(content, i)
      if (end !== null) {
        blank(i, end)
        i = end
        continue
      }
    }

    let quote: string | undefined
    let multiLine = false
    if (profile.singleLineStrings.includes(content[i]!)) {
      quote = content[i]
    } else if (profile.multiLineStrings.includes(content[i]!)) {
      quote = content[i]
      multiLine = true
    }
    if (quote !== undefined) {
      // `word'` is an apostrophe (`Don't`) or digit separator (`1'000`), not
      // a string opener — unless the word is a keyword: minified code emits
      // `case'a':` / `return'a'` with no space. Tagged templates (multiLine)
      // stay strings. Rust has no `'` digit separator, so its word-adjacent
      // `'` is always a char/byte literal (`b'('`) — no guard there.
      if (
        !multiLine &&
        !profile.rustLifetimes &&
        isWordChar(content[i - 1]) &&
        !OPERAND_KEYWORDS.has(identifierEndingAt(content, i - 1))
      ) {
        i += 1
        continue
      }
      let j = i + 1
      let terminated = false
      while (j < n) {
        const ch = content[j]
        if (ch === '\\') {
          j += 2
          continue
        }
        if (ch === '\n' && !multiLine) break
        if (ch === quote) {
          terminated = true
          break
        }
        j += 1
      }
      // Terminated masks through the closing quote; unterminated masks to the
      // line end (or EOF), so a runaway literal cannot cascade miscounts.
      const stop = terminated ? j + 1 : j >= n ? n : multiLine ? n : j
      blank(i, stop)
      regions.push({ start: i, end: stop, kind: 'string', terminated })
      i = stop
      continue
    }

    i += 1
  }

  return { masked: masked.join(''), regions }
}

function scanBrackets(masked: string, report: (item: ProblemItem) => void): void {
  const stacks = new Map<string, Array<{ line: number; column: number }>>(
    Object.keys(BRACKET_PAIRS).map((open) => [open, []]),
  )
  const reportedClose = new Set<string>()
  let line = 1
  let lineStart = 0

  for (let i = 0; i < masked.length; i += 1) {
    const ch = masked[i]
    if (ch === '\n') {
      line += 1
      lineStart = i + 1
      continue
    }
    if (ch in BRACKET_PAIRS) {
      stacks.get(ch)!.push({ line, column: i - lineStart + 1 })
    } else {
      const open = CLOSE_TO_OPEN.get(ch)
      if (open === undefined) continue
      const stack = stacks.get(open)!
      if (stack.length > 0) {
        stack.pop()
      } else if (!reportedClose.has(open)) {
        // Extra closers: report the first stray one per bracket type.
        reportedClose.add(open)
        report({
          severity: 'error',
          line,
          column: i - lineStart + 1,
          code: 'unbalancedClose',
          params: { char: ch },
        })
      }
    }
  }

  // Leftover opens: only the earliest unmatched open per bracket type.
  for (const [open, stack] of stacks) {
    if (stack.length === 0) continue
    const first = stack.reduce((a, b) => (b.line < a.line || (b.line === a.line && b.column < a.column) ? b : a))
    report({
      severity: 'error',
      line: first.line,
      column: first.column,
      code: 'unbalancedOpen',
      params: { char: open },
    })
  }
}

function scanJson(content: string, report: (item: ProblemItem) => void): void {
  try {
    JSON.parse(content)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    // JSONC (comments allowed) is common in editor configs — stay silent
    // rather than flag every tsconfig-style file. String bodies are masked
    // first so a `//` inside a literal is not mistaken for a comment.
    const { regions } = maskSource(content, C_LIKE)
    if (regions.some((region) => region.kind === 'comment')) return
    const posMatch = /position (\d+)/.exec(message)
    const at = posMatch ? lineColOf(content, Number(posMatch[1])) : { line: 1, column: 1 }
    report({
      severity: 'error',
      line: at.line,
      column: at.column,
      code: 'invalidJson',
      params: { message },
    })
  }
}

/**
 * Scan one text file and return its problems, capped at `PROBLEMS_MAX_PER_FILE`.
 * Files without a code profile (markdown, configs, plain text) are not
 * scanned; `.json` files get a strict parse check instead.
 */
export function scanProblems(relPath: string, content: string): ProblemItem[] {
  if (!isScannablePath(relPath)) return []

  const profile = profileOf(relPath)
  if (!profile) return []

  const items: ProblemItem[] = []
  const report = (item: ProblemItem) => {
    if (items.length >= PROBLEMS_MAX_PER_FILE) return
    items.push(item)
  }

  if (profile.checkJson) {
    scanJson(content, report)
    return items
  }

  const { masked, regions } = maskSource(content, profile)
  scanBrackets(masked, report)

  for (const region of regions) {
    if (items.length >= PROBLEMS_MAX_PER_FILE) break
    if (region.terminated) continue
    const at = lineColOf(content, region.start)
    if (region.kind === 'comment') {
      report({ severity: 'error', line: at.line, column: at.column, code: 'unterminatedComment' })
    } else {
      report({ severity: 'error', line: at.line, column: at.column, code: 'unterminatedString' })
    }
  }

  return items
}
