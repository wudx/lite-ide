import { createSignal } from 'solid-js'

export const WORD_WRAP_STORAGE_KEY = 'lite-ide.preview-code.wordWrap.v1'

function readStoredWordWrap(): boolean {
  if (typeof localStorage === 'undefined') return false
  try {
    return localStorage.getItem(WORD_WRAP_STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

// Module-level singleton: the bundle is evaluated once per window, so all
// project scopes' editors and the status bar item share one wrap preference.
const [wordWrap, setWordWrap] = createSignal(readStoredWordWrap())

export { wordWrap }

export function toggleWordWrap() {
  const next = !wordWrap()
  setWordWrap(next)
  try {
    localStorage.setItem(WORD_WRAP_STORAGE_KEY, next ? '1' : '0')
  } catch {
    // Persistence is best-effort; the in-memory toggle still applies.
  }
}
