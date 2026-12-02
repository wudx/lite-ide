import {
  EditorState,
  Prec,
  StateEffect,
  StateField,
  type Extension,
} from '@codemirror/state'
import {
  Decoration,
  EditorView,
  keymap,
  WidgetType,
  type DecorationSet,
} from '@codemirror/view'

/**
 * LLM inline completion (ghost text) for the CodeMirror editor.
 *
 * Context management keeps prompts small *and* accurate: only the code the
 * model can actually see matters — a window of lines before the cursor plus a
 * short suffix after it. Both slices snap to line boundaries so the model
 * never sees a half-cut line, and the prefix keeps the *nearest* text (it is
 * cut from the far end), which is what predicts the next tokens best.
 */

/** Max characters of code sent before the cursor (kept from the cursor side). */
export const COMPLETION_PREFIX_CHARS = 4000
/** Max characters of code sent after the cursor. */
export const COMPLETION_SUFFIX_CHARS = 1000
/** Hard cap on the accepted suggestion; longer answers are trimmed. */
export const COMPLETION_MAX_CHARS = 1600
/** Idle delay after the last keystroke before a suggestion is requested. */
export const COMPLETION_DEBOUNCE_MS = 400

export const COMPLETION_SYSTEM_PROMPT = [
  'You are an inline code completion engine inside an IDE editor.',
  'Predict the code that continues at the <insert_here/> marker.',
  'Rules:',
  '- Output ONLY the exact text to insert at the marker. No explanations, no markdown code fences.',
  '- Continue identifiers, statements or blocks naturally; never repeat text before the cursor.',
  '- Complete the current line or statement first; suggest multiple lines only when the block clearly continues.',
  '- Match the file language, existing indentation style and naming conventions.',
  '- If nothing meaningful can be suggested, output an empty string.',
].join('\n')

export interface CompletionContextSlice {
  prefix: string
  suffix: string
}

/**
 * Slices the context window around `pos`, snapping both ends to line
 * boundaries so the model never sees a half-cut line. When there is no
 * newline within the window (minified code, one long data row) the raw
 * character cut is kept instead — losing the nearest context entirely would
 * hurt suggestions more than an unsnapped boundary does.
 */
export function sliceCompletionContext(doc: string, pos: number): CompletionContextSlice {
  const clamped = Math.min(Math.max(0, pos), doc.length)

  let prefixStart = Math.max(0, clamped - COMPLETION_PREFIX_CHARS)
  if (prefixStart > 0) {
    const nl = doc.indexOf('\n', prefixStart)
    if (nl !== -1) prefixStart = nl + 1
  }

  let suffixEnd = Math.min(doc.length, clamped + COMPLETION_SUFFIX_CHARS)
  if (suffixEnd < doc.length) {
    const nl = doc.indexOf('\n', suffixEnd)
    if (nl !== -1) suffixEnd = nl
  }

  return {
    prefix: doc.slice(prefixStart, clamped),
    suffix: doc.slice(clamped, suffixEnd),
  }
}

export interface CompletionUserPromptInput {
  fileName: string
  language: string
  prefix: string
  suffix: string
}

/** Builds the user message: file identity + before/after context with the marker. */
export function buildCompletionUserPrompt(input: CompletionUserPromptInput): string {
  const header = `Complete the code at <insert_here/> in this file. Reply with the insertion text only.`
  return [
    `<file path="${input.fileName}" language="${input.language}">`,
    '<before>',
    input.prefix,
    '</before>',
    '<insert_here/>',
    '<after>',
    input.suffix,
    '</after>',
    '</file>',
    header,
  ].join('\n')
}

/**
 * Normalizes a model reply into insertable text: strips a wrapping markdown
 * fence (and any explanation after its closing fence), then enforces the
 * length cap. Leading whitespace is preserved — the newline and indentation
 * after an opening brace are part of a block continuation and trimming them
 * would corrupt the insertion. Returns empty for nothing-to-insert replies.
 */
export function sanitizeCompletionText(raw: string): string {
  let text = raw.trimEnd()
  if (!text.trim()) return ''

  const fenced = text.trimStart()
  if (fenced.startsWith('```')) {
    const firstNl = fenced.indexOf('\n')
    if (firstNl !== -1) {
      // Whole-reply fence: ```lang\n...\n``` — keep only the fenced body,
      // which also drops explanations appended after the closing fence.
      const body = fenced.slice(firstNl + 1)
      const closing = body.lastIndexOf('```')
      text = (closing === -1 ? body : body.slice(0, closing)).trimEnd()
    } else if (fenced.endsWith('```') && fenced.length > 6) {
      // Single-line inline fence: ```code``` → code
      text = fenced.slice(3, -3).trimEnd()
    }
  }

  if (text.length > COMPLETION_MAX_CHARS) {
    text = text.slice(0, COMPLETION_MAX_CHARS)
  }
  return text
}

// ---------------------------------------------------------------------------
// CodeMirror integration
// ---------------------------------------------------------------------------

interface AiSuggestion {
  pos: number
  text: string
}

/**
 * Sets or clears the visible ghost text. Exported so the host editor can
 * clear the suggestion before caching editor state — a cached ghost would
 * resurrect a stale prediction when the file is re-opened later.
 */
export const setAiSuggestion = StateEffect.define<AiSuggestion | null>()

interface AiSuggestionState {
  suggestion: AiSuggestion | null
  deco: DecorationSet
}

const EMPTY_SUGGESTION_STATE: AiSuggestionState = {
  suggestion: null,
  deco: Decoration.none,
}

class GhostTextWidget extends WidgetType {
  constructor(readonly text: string) {
    super()
  }

  override eq(other: GhostTextWidget): boolean {
    return other.text === this.text
  }

  toDOM(): HTMLElement {
    const span = document.createElement('span')
    span.className = 'cm-ghostText'
    span.setAttribute('aria-hidden', 'true')
    span.textContent = this.text
    return span
  }
}

function suggestionState(state: EditorState, suggestion: AiSuggestion | null): AiSuggestionState {
  if (!suggestion || !suggestion.text) return EMPTY_SUGGESTION_STATE
  const pos = Math.min(Math.max(0, suggestion.pos), state.doc.length)
  if (pos !== suggestion.pos) return EMPTY_SUGGESTION_STATE
  return {
    suggestion,
    deco: Decoration.set([
      Decoration.widget({ widget: new GhostTextWidget(suggestion.text), side: 1 }).range(pos),
    ]),
  }
}

const aiSuggestionField = StateField.define<AiSuggestionState>({
  create: () => EMPTY_SUGGESTION_STATE,
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setAiSuggestion)) {
        return suggestionState(tr.state, effect.value)
      }
    }
    // Any document edit or cursor move invalidates the ghost text — the
    // suggestion was predicted for one exact position.
    if (!tr.docChanged && tr.selection === undefined) return value
    return EMPTY_SUGGESTION_STATE
  },
  provide: (field) => EditorView.decorations.from(field, (v) => v.deco),
})

/** True when a suggestion is visible at the cursor position. */
function currentSuggestion(state: EditorState): AiSuggestion | null {
  const v = state.field(aiSuggestionField, false)
  return v?.suggestion ?? null
}

/** Inserts the visible suggestion at its position; false when none is shown. */
function acceptAiSuggestion(view: EditorView): boolean {
  const suggestion = currentSuggestion(view.state)
  const selection = view.state.selection
  if (!suggestion || !selection.main.empty || selection.ranges.length !== 1) return false
  view.dispatch({
    changes: { from: suggestion.pos, insert: suggestion.text },
    selection: { anchor: suggestion.pos + suggestion.text.length },
    effects: setAiSuggestion.of(null),
    userEvent: 'input.complete',
  })
  return true
}

/** Dismisses the visible suggestion (Escape); false when none is shown. */
function dismissAiSuggestion(view: EditorView): boolean {
  if (!currentSuggestion(view.state)) return false
  view.dispatch({ effects: setAiSuggestion.of(null) })
  return true
}

export interface AiCompletionOptions {
  /** Chat transport (the scope's AiModelService). */
  chat(request: { system?: string; user: string }): Promise<string>
  /** Reactive master switch (status-bar toggle). */
  isEnabled(): boolean
  /** True when the active provider has an API key; no-op otherwise. */
  isConfigured(): boolean
  /** File identity for the prompt header (basename or virtual path). */
  fileName: string
  /** Human language label (e.g. "TypeScript") from the editor. */
  languageLabel: string
}

export interface AiCompletionHandle {
  extension: Extension
  /** Stops pending timers and voids in-flight requests (editor/file switch). */
  dispose(): void
}

const IDLE_SKIP_PREFIX_MIN = 1

/**
 * Builds the per-file completion extension: ghost-text decorations, Tab/Esc
 * keybindings and a debounced request loop. One instance per mounted file —
 * call `dispose()` before swapping (the cached editor states must never keep
 * an old instance's timers alive).
 */
export function createAiCompletion(options: AiCompletionOptions): AiCompletionHandle {
  let debounceTimer: ReturnType<typeof setTimeout> | undefined
  let requestSeq = 0
  let disposed = false

  function cancelPending() {
    if (debounceTimer !== undefined) {
      clearTimeout(debounceTimer)
      debounceTimer = undefined
    }
    requestSeq += 1
  }

  function requestSuggestion(view: EditorView) {
    if (disposed || !options.isEnabled() || !options.isConfigured()) return
    if (!view.hasFocus) return
    const selection = view.state.selection
    if (!selection.main.empty || selection.ranges.length !== 1) return

    const pos = selection.main.head
    const { prefix, suffix } = sliceCompletionContext(view.state.doc.toString(), pos)
    if (prefix.trim().length < IDLE_SKIP_PREFIX_MIN) return

    const mySeq = requestSeq
    void options
      .chat({
        system: COMPLETION_SYSTEM_PROMPT,
        user: buildCompletionUserPrompt({
          fileName: options.fileName,
          language: options.languageLabel,
          prefix,
          suffix,
        }),
      })
      .then((raw) => {
        // Stale by the time it lands (more typing / cursor moved / disposed).
        if (disposed || mySeq !== requestSeq) return
        const text = sanitizeCompletionText(raw)
        if (!text) return
        view.dispatch({ effects: setAiSuggestion.of({ pos, text }) })
      })
      .catch(() => {
        // Completion is best-effort; silent failures never interrupt typing.
      })
  }

  const updateListener = EditorView.updateListener.of((update) => {
    if (disposed) return
    if (update.docChanged) {
      // Accepting a suggestion clears it in the same transaction; that edit
      // must not immediately re-trigger a request (Copilot-style chaining).
      const accepted = update.transactions.some((tr) =>
        tr.effects.some((e) => e.is(setAiSuggestion)),
      )
      cancelPending()
      if (accepted) return
      debounceTimer = setTimeout(() => {
            debounceTimer = undefined
        requestSuggestion(update.view)
      }, COMPLETION_DEBOUNCE_MS)
      return
    }
    if (update.selectionSet) {
      // Cursor moved elsewhere: drop the ghost text and the pending request.
      cancelPending()
    }
  })

  const keybindings = Prec.highest(
    keymap.of([
      { key: 'Tab', run: acceptAiSuggestion },
      {
        key: 'Escape',
        // Esc must also void any in-flight request: with 1-3s LLM latency the
        // response often arrives after the keypress, and without this it
        // would pop the ghost text right back up. Falls through when no
        // suggestion is shown, so other Escape handlers keep working.
        run: (view) => {
          cancelPending()
          return dismissAiSuggestion(view)
        },
      },
    ]),
  )

  return {
    extension: [aiSuggestionField, keybindings, updateListener],
    dispose() {
      disposed = true
      cancelPending()
    },
  }
}
