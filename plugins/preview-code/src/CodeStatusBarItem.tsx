import type { ProjectScope } from '@lite-ide/kernel'
import { formatBytes, getI18n, ProjectSelectionKey } from '@lite-ide/workbench'
import Sparkles from 'lucide-solid/icons/sparkles'
import { createMemo, Show } from 'solid-js'
import { aiCompleteEnabled, toggleAiComplete } from './ai-complete-state'
import { CodeStatsKey } from './stats'
import { toggleWordWrap, wordWrap } from './wrap-state'

export function CodeStatusBarItem(props: { scope?: ProjectScope }) {
  const i18n = createMemo(() => getI18n(props.scope))
  const stats = () => props.scope?.tryGet(CodeStatsKey)?.stats() ?? null
  const meta = () => props.scope?.tryGet(ProjectSelectionKey)?.fileMeta() ?? null

  return (
    <Show when={meta()}>
      {(file) => (
        <div class="flex items-center gap-2.5 text-[11px] text-[var(--text-secondary)] tabular-nums">
          <Show when={stats()}>
            {(s) => (
              <>
                <Show when={s().dirty}>
                  <span class="px-1.5 py-0.5 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] text-[10px] font-medium leading-none">
                    {i18n().t('previewCode.status.modified')}
                  </span>
                </Show>
                <Show when={s().readOnly}>
                  <span
                    class="px-1.5 py-0.5 rounded-full bg-[var(--warning-bg)] text-[var(--warning-text)] text-[10px] font-medium leading-none"
                    title={i18n().t('previewCode.status.readOnly')}
                  >
                    {i18n().t('previewCode.status.ro')}
                  </span>
                </Show>
                <span>
                  {i18n().t('previewCode.status.cursor', { line: s().line, column: s().column })}
                </span>
                <span class="text-[var(--divider)]">·</span>
                <span>{i18n().t('previewCode.status.lines', { count: s().lineCount })}</span>
                <span class="text-[var(--divider)]">·</span>
                <span>
                  {s().language === 'Plain Text' ? i18n().t('previewCode.plainText') : s().language}
                </span>
                <span class="text-[var(--divider)]">·</span>
              </>
            )}
          </Show>
          <span class="uppercase">{stats()?.encoding ?? file().encoding}</span>
          <span class="text-[var(--divider)]">·</span>
          <span>{formatBytes(stats()?.size ?? file().size)}</span>
          <span class="text-[var(--divider)]">·</span>
          <button
            type="button"
            data-testid="statusbar-ai-complete"
            title={i18n().t('previewCode.status.aiCompleteTitle')}
            aria-pressed={aiCompleteEnabled()}
            class={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md transition-colors duration-150 ${
              aiCompleteEnabled()
                ? 'text-[var(--accent)] bg-[var(--bg-hover)]'
                : 'hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
            }`}
            onClick={toggleAiComplete}
          >
            <Sparkles class="w-3 h-3" />
            <span>{i18n().t('previewCode.status.aiComplete')}</span>
          </button>
          <span class="text-[var(--divider)]">·</span>
          <button
            type="button"
            data-testid="statusbar-word-wrap"
            title={i18n().t('previewCode.status.wrapTitle')}
            aria-pressed={wordWrap()}
            class={`px-1.5 py-0.5 rounded-md transition-colors duration-150 ${
              wordWrap()
                ? 'text-[var(--accent)] bg-[var(--bg-hover)]'
                : 'hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
            }`}
            onClick={toggleWordWrap}
          >
            {i18n().t('previewCode.status.wrap')}
          </button>
        </div>
      )}
    </Show>
  )
}
