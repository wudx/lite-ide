/**
 * Heuristic diagnostics engine for the Problems panel.
 *
 * LiteIDE has no language servers, so "possible errors" come from a masked
 * lexical scan: strings, chars and comments are blanked out (preserving line
 * and column positions), then a small set of high-signal checks runs on the
 * masked text plus the raw source. Results are intentionally approximate —
 * the panel sells "possible" errors, not compiler truth. Files with unknown
 * extensions get TODO tags only, so markdown snippets or configs never
 * produce bracket false positives.
 */

export type ProblemSeverity = 'error' | 'warning' | 'info'

export type ProblemCode =
  | 'unbalancedOpen'
  | 'unbalancedClose'
  | 'unterminatedComment'
  | 'unterminatedString'
  | 'todoTag'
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

/** Word markers surfaced as info-level hints, mirroring VSCode's Todo Tree. */
const TODO_TAG_PATTERN = /\b(TODO|FIXME|HACK|XXX)\b/g

/** Never scanned: binary or asset-like files the lexical checks can't say anything about. */
const BINARY_EXT_PATTERN =
  /\.(png|jpe?g|gif|webp|avif|ico|bmp|svg|wav|mp3|ogg|flac|webm|mp4|mov|avi|mkv|woff2?|ttf|otf|eot|zip|gz|tar|rar|7z|pdf|wasm|exe|dll|so|dylib|psd|ai|xlsx?|docx?|pptx?)$/i

/** Upper bounds keeping a pathological tree from flooding the panel. */
export const PROBLEMS_MAX_FILE_BYTES = 1024 * 1024
export const PROBLEMS_MAX_FILES = 5000
export const PROBLEMS_MAX_PER_FILE = 200
export const PROBLEMS_MAX_TODOS_PER_FILE = 20

export interface LanguageProfile {
  /** Quotes that MUST close on the same line (report unterminated otherwise). */
  singleLineStrings: string[]
  /** Quotes allowed to span lines (JS template literal, Rust string literal). */
  multiLineStrings: string[]
  /** Block comment open/close pairs, e.g. slash-star and star-slash. */
  blockComments: Array<[string, string]>
  /** Line comment openers; plain CSS has none (so `url(http://…)` stays balanced). */
  lineComments: string[]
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
}

const CSS_LIKE: LanguageProfile = {
  singleLineStrings: ['"', "'"],
  multiLineStrings: [],
  blockComments: [['/*', '*/']],
  lineComments: [],
}

const SCSS_LIKE: LanguageProfile = { ...CSS_LIKE, lineComments: ['//'] }

/**
 * Code profiles: full lexical checks. Anything else below gets TODO tags only —
 * notably Python, whose triple-quoted docstrings and `//` floor division make
 * the JS-flavored lexical checks wrong in both directions.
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
 * Blank out comments and string bodies in `content`, preserving every line
 * break and column so the masked text indexes identically to the source.
 * Unterminated regions still mask to their best extent (rest of line for
 * single-line strings, rest of file for block comments) and stay discoverable
 * through `regions` with `terminated: false`.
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
      if (content.startsWith(open, i)) {
        const end = content.indexOf(close, i + open.length)
        const stop = end === -1 ? n : end + close.length
        blank(i, stop)
        regions.push({ start: i, end: stop, kind: 'comment', terminated: end !== -1 })
        i = stop
        matched = true
        break
      }
    }
    if (matched) continue

    // Line comments mask to end of line. Strings are consumed before this
    // point, so `http://` inside a quoted literal never lands here; profiles
    // without line comments (plain CSS) keep `url(http://…)` unmasked and
    // therefore balanced.
    const lineComment = profile.lineComments.find((lc) => content.startsWith(lc, i))
    if (lineComment !== undefined) {
      const end = content.indexOf('\n', i)
      const stop = end === -1 ? n : end
      blank(i, stop)
      regions.push({ start: i, end: stop, kind: 'comment', terminated: true })
      i = stop
      continue
    }

    // Rust lifetimes like `'a` / `'static`: `'` + identifier WITHOUT a
    // closing quote right after — skip the identifier, mask nothing.
    if (profile.rustLifetimes && content[i] === "'" && /[A-Za-z_]/.test(content[i + 1] ?? '') && content[i + 2] !== "'") {
      i += 1
      while (i < n && /[A-Za-z0-9_]/.test(content[i]!)) i += 1
      continue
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

function scanTodoTags(
  content: string,
  stringRanges: Array<[number, number]>,
  report: (item: ProblemItem) => void,
): void {
  let count = 0
  TODO_TAG_PATTERN.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = TODO_TAG_PATTERN.exec(content)) !== null) {
    if (count >= PROBLEMS_MAX_TODOS_PER_FILE) break
    // A "TODO" inside a string literal is usually data, not a task note.
    if (stringRanges.some(([from, to]) => match!.index >= from && match!.index < to)) continue
    const at = lineColOf(content, match.index)
    report({
      severity: 'info',
      line: at.line,
      column: at.column,
      code: 'todoTag',
      params: { tag: match[1]! },
    })
    count += 1
  }
}

function scanJson(content: string, report: (item: ProblemItem) => void): void {
  try {
    JSON.parse(content)
    // Valid JSON still gets TODO tags, but only outside string values.
    const { regions } = maskSource(content, C_LIKE)
    scanTodoTags(
      content,
      regions.filter((region) => region.kind === 'string').map((region) => [region.start, region.end]),
      report,
    )
    return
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
 * Files without a code profile (markdown, configs, plain text) yield TODO tags
 * only; `.json` files additionally get a strict parse check.
 */
export function scanProblems(relPath: string, content: string): ProblemItem[] {
  if (!isScannablePath(relPath)) return []

  const items: ProblemItem[] = []
  const report = (item: ProblemItem) => {
    if (items.length >= PROBLEMS_MAX_PER_FILE) return
    items.push(item)
  }

  const profile = profileOf(relPath)

  if (profile?.checkJson) {
    scanJson(content, report)
    return items
  }

  if (profile) {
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

    scanTodoTags(
      content,
      regions.filter((region) => region.kind === 'string').map((region) => [region.start, region.end]),
      report,
    )
    return items
  }

  scanTodoTags(content, [], report)
  return items
}
