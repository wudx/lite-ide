import type { ProjectScope } from '@lite-ide/kernel'
import { CodeNavigationKey, FileIcon, getI18n } from '@lite-ide/workbench'
import { createVirtualizer } from '@tanstack/solid-virtual'
import ChevronRight from 'lucide-solid/icons/chevron-right'
import ChevronsDownUp from 'lucide-solid/icons/chevrons-down-up'
import ChevronsUpDown from 'lucide-solid/icons/chevrons-up-down'
import CircleX from 'lucide-solid/icons/circle-x'
import InfoIcon from 'lucide-solid/icons/info'
import RefreshCw from 'lucide-solid/icons/refresh-cw'
import TriangleAlert from 'lucide-solid/icons/triangle-exclamation-point'
import { createMemo, For, Show, Switch, Match } from 'solid-js'
import { Dynamic } from 'solid-js/web'
import type { ProblemItem, ProblemSeverity } from './diagnostics'
import { PROBLEMS_MAX_PER_FILE } from './diagnostics'
import { ProblemsStoreKey, type FileProblemsEntry } from './problems-store'

export interface ProblemsViewProps {
  scope: ProjectScope
}

type FlatRow =
  | { kind: 'file'; entry: FileProblemsEntry; collapsed: boolean }
  | { kind: 'problem'; relPath: string; item: ProblemItem }

function severityIconClass(severity: ProblemSeverity): string {
  switch (severity) {
    case 'error':
      return 'text-[var(--danger-icon)]'
    case 'warning':
      return 'text-[var(--warning-icon)]'
    case 'info':
      return 'text-[var(--accent)]'
  }
}

function severityIcon(severity: ProblemSeverity) {
  switch (severity) {
    case 'error':
      return CircleX
    case 'warning':
      return TriangleAlert
    case 'info':
      return InfoIcon
  }
}

export function ProblemsView(props: ProblemsViewProps) {
  const store = props.scope.get(ProblemsStoreKey)
  const i18n = getI18n(props.scope)
  const navigation = props.scope.tryGet(CodeNavigationKey)

  let scrollEl: HTMLDivElement | undefined

  const flatRows = createMemo<FlatRow[]>(() => {
    const collapsed = store.collapsedFiles()
    const rows: FlatRow[] = []
    for (const entry of store.entries()) {
      const isCollapsed = collapsed.has(entry.relPath)
      rows.push({ kind: 'file', entry, collapsed: isCollapsed })
      if (!isCollapsed) {
        for (const item of entry.items) {
          rows.push({ kind: 'problem', relPath: entry.relPath, item })
        }
      }
    }
    return rows
  })

  const virtualizer = createVirtualizer({
    get count() {
      return flatRows().length
    },
    getScrollElement: () => scrollEl ?? null,
    estimateSize: () => 26,
    overscan: 15,
  })

  const allCollapsed = createMemo(() => {
    const list = store.entries()
    if (list.length === 0) return false
    const collapsed = store.collapsedFiles()
    return list.every((f) => collapsed.has(f.relPath))
  })

  const summaryText = createMemo(() => {
    if (store.scanning() && !store.hasScanned()) return i18n.t('problems.scanning')
    const errors = store.totalErrors()
    const warnings = store.totalWarnings()
    const infos = store.totalInfos()
    if (errors === 0 && warnings === 0 && infos === 0) return i18n.t('problems.summaryClean')
    const parts: string[] = []
    if (errors > 0) parts.push(i18n.t('problems.countErrors', { n: errors }))
    if (warnings > 0) parts.push(i18n.t('problems.countWarnings', { n: warnings }))
    if (infos > 0) parts.push(i18n.t('problems.countInfos', { n: infos }))
    return parts.join(i18n.t('problems.summaryJoin'))
  })

  function openProblem(relPath: string, item: ProblemItem): void {
    if (!navigation) return
    void navigation.revealLocation(relPath, item.line, item.column)
  }

  return (
    <div class="flex-1 min-h-0 flex flex-col select-none">
      {/* Toolbar */}
      <div class="px-2.5 pt-2 pb-1.5 flex items-center justify-between gap-2 shrink-0">
        <span
          data-testid="problems-summary"
          class="text-[11px] font-medium text-[var(--text-secondary)] truncate leading-normal tabular-nums"
        >
          {summaryText()}
          <Show when={store.scanning() && store.hasScanned()}>
            <span class="ml-1 text-[var(--text-muted)]">{i18n.t('problems.scanning')}</span>
          </Show>
        </span>
        <div class="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            title={i18n.t('problems.refresh')}
            aria-label={i18n.t('problems.refresh')}
            data-testid="problems-refresh"
            disabled={store.scanning()}
            class="w-6 h-6 rounded-md flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-35 disabled:pointer-events-none transition-colors"
            onClick={() => void store.refresh()}
          >
            <RefreshCw class={`w-3.5 h-3.5 ${store.scanning() ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            title={allCollapsed() ? i18n.t('problems.expandAll') : i18n.t('problems.collapseAll')}
            aria-label={allCollapsed() ? i18n.t('problems.expandAll') : i18n.t('problems.collapseAll')}
            data-testid="problems-collapse-all"
            disabled={store.entries().length === 0}
            class="w-6 h-6 rounded-md flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-35 disabled:pointer-events-none transition-colors"
            onClick={() => (allCollapsed() ? store.expandAll() : store.collapseAll())}
          >
            <Show when={allCollapsed()} fallback={<ChevronsDownUp class="w-3.5 h-3.5" />}>
              <ChevronsUpDown class="w-3.5 h-3.5" />
            </Show>
          </button>
        </div>
      </div>

      {/* Results List */}
      <div
        ref={scrollEl}
        role="tree"
        aria-label={i18n.t('problems.resultsAria')}
        data-testid="problems-tree"
        class="flex-1 min-h-0 overflow-y-auto overflow-x-hidden px-1.5 py-1.5"
      >
        <Show
          when={flatRows().length > 0}
          fallback={
            <Show when={!store.scanning()}>
              <div class="px-3 py-6 text-center text-[11.5px] text-[var(--text-muted)] leading-relaxed">
                {i18n.t(store.hasScanned() ? 'problems.emptyAfterScan' : 'problems.emptyHint')}
              </div>
            </Show>
          }
        >
          <div
            style={{
              height: `${virtualizer.getTotalSize()}px`,
              width: '100%',
              position: 'relative',
            }}
          >
            <For each={virtualizer.getVirtualItems()}>
              {(virtualRow) => {
                const row = createMemo(() => flatRows()[virtualRow.index])
                return (
                  <Show when={row()}>
                    {(current) => (
                      <div
                        style={{
                          position: 'absolute',
                          top: 0,
                          left: 0,
                          width: '100%',
                          height: `${virtualRow.size}px`,
                          transform: `translateY(${virtualRow.start}px)`,
                        }}
                      >
                        <Switch>
                          <Match when={current().kind === 'file' ? current() : undefined}>
                            {(fileRow) => {
                              const entry = () => (fileRow() as Extract<FlatRow, { kind: 'file' }>).entry
                              const collapsed = () =>
                                (fileRow() as Extract<FlatRow, { kind: 'file' }>).collapsed
                              return (
                                <div
                                  role="treeitem"
                                  aria-expanded={!collapsed()}
                                  data-testid={`problems-file-${entry().relPath}`}
                                  class="group h-[26px] px-1.5 rounded-md flex items-center gap-1.5 hover:bg-[var(--bg-hover)] text-xs cursor-pointer transition-colors"
                                  onClick={() => store.toggleFileCollapsed(entry().relPath)}
                                >
                                  <ChevronRight
                                    class={`w-3.5 h-3.5 shrink-0 text-[var(--text-muted)] transition-transform duration-100 ${
                                      collapsed() ? '' : 'rotate-90'
                                    }`}
                                  />
                                  <FileIcon name={entry().name} isDir={false} />
                                  <span class="font-medium text-[var(--text-primary)] truncate leading-normal">
                                    {entry().name}
                                  </span>
                                  <Show when={entry().dir}>
                                    <span class="text-[10.5px] text-[var(--text-muted)] truncate leading-normal">
                                      {entry().dir}
                                    </span>
                                  </Show>
                                  <span class="ml-auto flex items-center gap-1 shrink-0">
                                    <Show
                                      when={entry().items.some((item) => item.severity === 'error')}
                                    >
                                      <CircleX class="w-3 h-3 text-[var(--danger-icon)]" />
                                    </Show>
                                    <span class="px-1.5 py-[1px] rounded-full bg-[var(--bg-subtle)] text-[10px] text-[var(--text-secondary)] tabular-nums">
                                      {entry().items.length}
                                    </span>
                                  </span>
                                </div>
                              )
                            }}
                          </Match>

                          <Match when={current().kind === 'problem' ? current() : undefined}>
                            {(problemRow) => {
                              const item = () =>
                                (problemRow() as Extract<FlatRow, { kind: 'problem' }>).item
                              const relPath = () =>
                                (problemRow() as Extract<FlatRow, { kind: 'problem' }>).relPath
                              return (
                                <div
                                  role="treeitem"
                                  data-testid={`problems-item-${relPath()}:${item().line}:${item().column}`}
                                  title={`${relPath()}:${item().line}:${item().column}`}
                                  class="group h-[26px] pl-6 pr-1.5 rounded-md flex items-center gap-1.5 hover:bg-[var(--bg-hover)] text-[11.5px] cursor-pointer transition-colors"
                                  onClick={() => openProblem(relPath(), item())}
                                >
                                  <Dynamic
                                    component={severityIcon(item().severity)}
                                    class={`w-3.5 h-3.5 shrink-0 ${severityIconClass(item().severity)}`}
                                  />
                                  <span class="min-w-0 flex-1 truncate text-[var(--text-secondary)] leading-normal">
                                    {i18n.t(`problems.diag.${item().code}`, item().params)}
                                  </span>
                                  <span class="text-[10px] font-mono text-[var(--text-muted)] tabular-nums shrink-0">
                                    {item().line}:{item().column}
                                  </span>
                                </div>
                              )
                            }}
                          </Match>
                        </Switch>
                      </div>
                    )}
                  </Show>
                )
              }}
            </For>
          </div>
        </Show>
      </div>

      <Show when={store.entries().some((entry) => entry.items.length >= PROBLEMS_MAX_PER_FILE)}>
        <div class="px-3 py-1 text-[10.5px] text-[var(--text-muted)] border-t border-[var(--border-subtle)] shrink-0 leading-normal">
          {i18n.t('problems.truncated')}
        </div>
      </Show>
    </div>
  )
}
