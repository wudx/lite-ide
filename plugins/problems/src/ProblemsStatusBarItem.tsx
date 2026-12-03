import type { ProjectScope } from '@lite-ide/kernel'
import { getI18n, PanelStateKey } from '@lite-ide/workbench'
import CircleX from 'lucide-solid/icons/circle-x'
import TriangleAlert from 'lucide-solid/icons/triangle-exclamation-point'
import { createMemo, Show } from 'solid-js'
import { ProblemsStoreKey, PROBLEMS_PANEL_ID } from './problems-store'

/**
 * Status bar block with project error/warning totals; a click toggles the
 * Problems panel. Hidden until the first scan finished so unscanned projects
 * never advertise a stale zero.
 */
export function ProblemsStatusBarItem(props: { scope?: ProjectScope }) {
  const i18n = createMemo(() => getI18n(props.scope))
  const panelState = () => props.scope?.tryGet(PanelStateKey)
  const store = () => props.scope?.tryGet(ProblemsStoreKey)

  const hasCounts = () => {
    const s = store()
    if (!s || !s.hasScanned()) return false
    return s.totalErrors() > 0 || s.totalWarnings() > 0
  }

  const active = () => {
    const state = panelState()
    return Boolean(state?.visible() && state?.activePanelId() === PROBLEMS_PANEL_ID)
  }

  return (
    <Show when={hasCounts() && panelState()}>
      {(state) => (
        <button
          type="button"
          data-testid="statusbar-problems"
          title={i18n().t('problems.statusbar.toggle')}
          aria-pressed={active()}
          class={`flex items-center gap-1.5 px-1.5 py-1 rounded-md text-[11px] font-medium tabular-nums transition-colors duration-150 ${
            active()
              ? 'text-[var(--text-primary)] bg-[var(--bg-hover)]'
              : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
          }`}
          onClick={() => {
            // Toggle, mirroring the terminal entry: a second click on the
            // active panel hides it instead of re-opening.
            if (active()) {
              state().setVisible(false)
              return
            }
            state().setVisible(true)
            state().setActivePanelId(PROBLEMS_PANEL_ID)
          }}
        >
          <Show when={store()!.totalErrors() > 0}>
            <span class="flex items-center gap-0.5 text-[var(--danger-icon)]">
              <CircleX class="w-3.5 h-3.5" />
              <span>{store()!.totalErrors()}</span>
            </span>
          </Show>
          <Show when={store()!.totalWarnings() > 0}>
            <span class="flex items-center gap-0.5 text-[var(--warning-icon)]">
              <TriangleAlert class="w-3.5 h-3.5" />
              <span>{store()!.totalWarnings()}</span>
            </span>
          </Show>
        </button>
      )}
    </Show>
  )
}
