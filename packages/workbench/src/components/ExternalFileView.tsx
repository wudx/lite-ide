import type { AppKernel } from '@lite-ide/kernel'
import FileWarning from 'lucide-solid/icons/file-exclamation-point'
import { createEffect, createMemo, createSignal, onCleanup, Match, Show, Switch } from 'solid-js'
import { EXTERNAL_TEXT_MAX_BYTES, type ExternalFileEntry } from '../external-files'
import { formatBytes } from '../format'
import { getI18n } from '../i18n'

export interface ExternalFileViewProps {
  kernel: AppKernel
  entry: ExternalFileEntry
}

function TruncatedBanner(props: { entry: ExternalFileEntry; i18n: ReturnType<typeof getI18n> }) {
  return (
    <Show when={props.entry.truncated}>
      <div class="shrink-0 px-4 py-2 bg-[var(--warning-bg)] border-b border-[var(--warning-border)] text-[var(--warning-text)] text-[11px] flex items-center gap-1.5">
        <FileWarning class="w-3.5 h-3.5 shrink-0" />
        <span>
          {props.i18n.t('external.truncated', { size: formatBytes(EXTERNAL_TEXT_MAX_BYTES) })}
        </span>
      </div>
    </Show>
  )
}

/**
 * Read-only viewer for files dropped into the workbench from outside the
 * project. Media kinds stream from a blob URL that is minted per entry and
 * revoked when the entry changes or the view unmounts; text renders from the
 * store's decoded snapshot; binary files fall back to a metadata card.
 */
export function ExternalFileView(props: ExternalFileViewProps) {
  const i18n = getI18n(props.kernel)
  const entry = createMemo(() => props.entry)
  const [mediaUrl, setMediaUrl] = createSignal<string | null>(null)

  // Blob URLs must not live inside a memo (side effect + leak), so mint them
  // in an effect tracking the entry: swapping entries revokes the old URL.
  createEffect(() => {
    const current = entry()
    if (current.kind !== 'image' && current.kind !== 'audio' && current.kind !== 'video') {
      setMediaUrl(null)
      return
    }
    const objectUrl = URL.createObjectURL(current.blob)
    setMediaUrl(objectUrl)
    onCleanup(() => URL.revokeObjectURL(objectUrl))
  })

  return (
    <Switch>
      <Match when={entry().kind === 'image' && mediaUrl()}>
        {(src) => (
          <div class="flex-1 min-h-0 overflow-auto flex items-center justify-center bg-[var(--bg-inset)] select-none p-4">
            <img
              src={src()}
              alt={entry().name}
              draggable={false}
              class="max-w-full max-h-full object-contain shadow-[var(--shadow-panel)]"
            />
          </div>
        )}
      </Match>

      <Match when={entry().kind === 'audio' && mediaUrl()}>
        {(src) => (
          <div class="flex-1 min-h-0 flex flex-col items-center justify-center gap-3 bg-[var(--bg-inset)] px-6">
            <p class="text-sm font-medium text-[var(--text-primary)] truncate max-w-full leading-normal">
              {entry().name}
            </p>
            <audio src={src()} controls class="w-full max-w-md" />
          </div>
        )}
      </Match>

      <Match when={entry().kind === 'video' && mediaUrl()}>
        {(src) => (
          <div class="flex-1 min-h-0 flex flex-col items-center justify-center gap-3 bg-[var(--bg-inset)] px-6">
            <video src={src()} controls class="max-w-full max-h-full rounded-lg" />
            <p class="text-xs text-[var(--text-muted)] truncate max-w-full leading-normal">
              {entry().name}
            </p>
          </div>
        )}
      </Match>

      <Match when={entry().kind === 'text'}>
        <div class="flex-1 min-h-0 flex flex-col overflow-hidden">
          <TruncatedBanner entry={entry()} i18n={i18n} />
          <div class="flex-1 min-h-0 overflow-auto px-4 py-3">
            <pre class="font-mono text-[12.5px] leading-[1.55] text-[var(--text-primary)] whitespace-pre min-w-0 select-text">
              {entry().text}
            </pre>
          </div>
          <div class="h-[26px] shrink-0 px-3.5 flex items-center gap-2 border-t border-[var(--border-subtle)] text-[10.5px] text-[var(--text-muted)] tabular-nums">
            <span>{i18n.t('external.lines', { count: entry().lineCount })}</span>
            <span class="opacity-45">·</span>
            <span class="uppercase">{entry().encoding}</span>
            <Show when={entry().truncated}>
              <span>· {i18n.t('external.truncatedBadge')}</span>
            </Show>
          </div>
        </div>
      </Match>

      <Match when={entry().kind === 'binary'}>
        <div class="flex-1 min-h-0 flex items-center justify-center p-6">
          <div class="max-w-sm w-full p-5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-inset)] flex flex-col items-center gap-3 text-center">
            <div class="w-10 h-10 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-panel)] flex items-center justify-center">
              <FileWarning class="w-4 h-4 text-[var(--text-muted)]" />
            </div>
            <p class="text-[13px] font-medium text-[var(--text-primary)]">
              {i18n.t('external.binary.title')}
            </p>
            <p class="text-xs text-[var(--text-secondary)] leading-relaxed">
              {i18n.t('external.binary.hint')}
            </p>
            <div class="w-full mt-1 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-3 py-2 text-[11px] text-[var(--text-secondary)] tabular-nums flex flex-col gap-1">
              <span class="text-[var(--text-primary)] font-mono truncate">{entry().name}</span>
              <span>
                {formatBytes(entry().size)}
                {entry().mime ? ` · ${entry().mime}` : ''}
              </span>
            </div>
          </div>
        </div>
      </Match>
    </Switch>
  )
}
