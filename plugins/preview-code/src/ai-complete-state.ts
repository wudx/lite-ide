import { createSignal } from 'solid-js'

export const AI_COMPLETE_STORAGE_KEY = 'lite-ide.preview-code.aiComplete.v1'

function readStoredAiComplete(): boolean {
  if (typeof localStorage === 'undefined') return true
  try {
    // Default ON: without a configured API key the engine is a no-op anyway,
    // and the status-bar toggle turns it off explicitly.
    return localStorage.getItem(AI_COMPLETE_STORAGE_KEY) !== '0'
  } catch {
    return true
  }
}

// Module-level singleton: the bundle is evaluated once per window, so all
// project scopes' editors and the status bar item share one AI completion
// preference (same pattern as the word-wrap toggle).
const [aiCompleteEnabled, setAiCompleteEnabled] = createSignal(readStoredAiComplete())

export { aiCompleteEnabled }

export function toggleAiComplete() {
  const next = !aiCompleteEnabled()
  setAiCompleteEnabled(next)
  try {
    localStorage.setItem(AI_COMPLETE_STORAGE_KEY, next ? '1' : '0')
  } catch {
    // Persistence is best-effort; the in-memory toggle still applies.
  }
}
