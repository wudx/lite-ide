import type { PreviewProps } from '@lite-ide/kernel'
import { getWorkspaceFileUrl } from '@lite-ide/protocol'
import { formatBytes, getI18n, WorkspaceBackendKey } from '@lite-ide/workbench'
import Repeat from 'lucide-solid/icons/repeat'
import StepBack from 'lucide-solid/icons/step-back'
import StepForward from 'lucide-solid/icons/step-forward'
import { createEffect, createMemo, createSignal, For, on, onCleanup, Show } from 'solid-js'
import { FrameStepper, type FrameState } from './frame-stepper'
import { formatVideoTime, PLAYBACK_RATES } from './video-utils'

const NO_FRAME: FrameState = { ready: false, index: null, atStart: false, atEnd: false }

export default function VideoPreview(props: PreviewProps) {
  const backend = props.scope.get(WorkspaceBackendKey)
  const i18n = getI18n(props.scope)

  const [duration, setDuration] = createSignal(0)
  const [dimensions, setDimensions] = createSignal<{ w: number; h: number } | null>(null)
  const [loop, setLoop] = createSignal(false)
  const [playbackRate, setPlaybackRate] = createSignal<number>(1)
  const [videoError, setVideoError] = createSignal(false)
  const [frame, setFrame] = createSignal<FrameState>(NO_FRAME)

  let videoEl: HTMLVideoElement | undefined
  let stepper: FrameStepper | undefined

  const videoUrl = createMemo(() => {
    const base = getWorkspaceFileUrl(props.scope.id, props.file.relPath, backend)
    if (base.startsWith('data:') || base.startsWith('blob:')) return base
    return `${base}?v=${props.file.modifiedMs}`
  })

  const formatLabel = createMemo(() => {
    const ext = props.file.ext.trim().toUpperCase()
    return ext || 'VIDEO'
  })

  // Reset player state whenever the target file changes.
  createEffect(
    on(
      () => `${props.scope.id}:${props.file.relPath}:${props.file.modifiedMs}`,
      () => {
        if (videoEl) {
          videoEl.pause()
          videoEl.currentTime = 0
        }
        setDuration(0)
        setDimensions(null)
        setVideoError(false)
        setFrame(NO_FRAME)
      },
    ),
  )

  // Keep native <video> properties synchronized with reactive controls.
  createEffect(() => {
    if (!videoEl) return
    videoEl.loop = loop()
    videoEl.playbackRate = playbackRate()
  })

  onCleanup(() => stepper?.dispose())

  function onRootKeyDown(e: KeyboardEvent) {
    // Physical keys: ",", "." step one frame (also under an IME, where the
    // character would differ); Space plays/pauses.
    if (e.code === 'Period' || e.code === 'Comma') {
      e.preventDefault()
      stepper?.step(e.code === 'Period' ? 1 : -1, e.repeat)
      return
    }
    if (e.code !== 'Space' || e.repeat) return
    const target = e.target as HTMLElement | null
    if (
      target instanceof HTMLButtonElement ||
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      // Native video controls take keyboard input while the element is focused.
      target instanceof HTMLMediaElement
    ) {
      return
    }
    e.preventDefault()
    if (!videoEl || videoError()) return
    if (videoEl.paused) {
      void videoEl.play().catch(() => {})
    } else {
      videoEl.pause()
    }
  }

  const stepButton =
    'p-1.5 rounded-full text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors disabled:pointer-events-none disabled:opacity-40'
  const frameLabel = createMemo(() => {
    const index = frame().index
    return index === null ? '–' : i18n.t('previewVideo.frameCounter', { index })
  })

  return (
    <div
      role="region"
      aria-label={i18n.t('previewVideo.regionLabel', { name: props.file.name })}
      tabIndex={-1}
      class="flex-1 min-h-0 relative flex items-center justify-center p-6 outline-none animate-fade-up"
      onKeyDown={onRootKeyDown}
    >
      {/* Top-left floating metadata pill (matches ImagePreview HUD) */}
      <div class="pointer-events-none absolute top-3.5 left-4 z-10 flex items-center gap-2 glass-pill rounded-full px-3 py-1 text-[11px] text-[var(--text-secondary)] tabular-nums">
        <span class="font-mono font-medium text-[var(--text-primary)]">{formatLabel()}</span>
        <Show when={dimensions()}>
          {(dim) => (
            <>
              <span class="text-[var(--divider)]">·</span>
              <span class="font-mono text-[var(--text-primary)]">
                {dim().w} × {dim().h} px
              </span>
            </>
          )}
        </Show>
        <span class="text-[var(--divider)]">·</span>
        <span>{props.file.mime}</span>
        <span class="text-[var(--divider)]">·</span>
        <span>{formatBytes(props.file.size)}</span>
        <Show when={duration() > 0}>
          <span class="text-[var(--divider)]">·</span>
          <span>{formatVideoTime(duration())}</span>
        </Show>
      </div>

      <Show
        when={!videoError()}
        fallback={
          <div class="px-4 py-3 rounded-xl border border-[var(--danger-border)] bg-[var(--danger-bg)] text-xs text-[var(--danger-text)]">
            {i18n.t('previewVideo.loadError', {
              path: props.file.relPath,
              mime: props.file.mime,
            })}
          </div>
        }
      >
        {/* Native <video> handles streaming, HTTP Range seeking, and codec decoding */}
        <video
          ref={(el) => {
            videoEl = el
            el.loop = loop()
            el.playbackRate = playbackRate()
            stepper?.dispose()
            stepper = new FrameStepper(el, setFrame)
          }}
          src={videoUrl()}
          controls
          preload="metadata"
          class="max-w-[92%] max-h-[82%] rounded-lg bg-black shadow-[var(--shadow-image)] outline-none"
          onLoadedMetadata={(e) => {
            const el = e.currentTarget
            if (Number.isFinite(el.duration) && el.duration >= 0) {
              setDuration(el.duration)
            }
            if (el.videoWidth > 0 && el.videoHeight > 0) {
              setDimensions({ w: el.videoWidth, h: el.videoHeight })
            }
          }}
          onDurationChange={(e) => {
            const d = e.currentTarget.duration
            if (Number.isFinite(d) && d >= 0) {
              setDuration(d)
            }
          }}
          onError={() => setVideoError(true)}
        />

        {/* Bottom-center floating HUD: frame stepping, loop & playback speed
            (native controls cover the rest) */}
        <div class="absolute bottom-4 left-1/2 -translate-x-1/2 z-10 glass-pill rounded-full px-2 py-1 flex flex-wrap justify-center items-center gap-x-0.5 gap-y-1 text-xs max-w-[calc(100%-2rem)]">
          <div
            role="group"
            aria-label={i18n.t('previewVideo.frameControls')}
            class="flex items-center gap-0.5"
          >
            <button
              type="button"
              aria-label={i18n.t('previewVideo.stepBack')}
              title={
                frame().atStart
                  ? i18n.t('previewVideo.firstFrame')
                  : i18n.t('previewVideo.stepBackShortcut')
              }
              disabled={!frame().ready || frame().atStart}
              class={stepButton}
              onClick={() => stepper?.step(-1)}
            >
              <StepBack class="w-3.5 h-3.5" />
            </button>
            <span
              data-testid="video-frame-counter"
              class="min-w-14 text-center font-mono text-[11px] text-[var(--text-primary)] tabular-nums select-none"
            >
              {frameLabel()}
            </span>
            <button
              type="button"
              aria-label={i18n.t('previewVideo.stepForward')}
              title={
                frame().atEnd
                  ? i18n.t('previewVideo.lastFrame')
                  : i18n.t('previewVideo.stepForwardShortcut')
              }
              disabled={!frame().ready || frame().atEnd}
              class={stepButton}
              onClick={() => stepper?.step(1)}
            >
              <StepForward class="w-3.5 h-3.5" />
            </button>
          </div>

          <span class="mx-1 h-3.5 w-px bg-[var(--divider)]" />

          <button
            type="button"
            aria-label={i18n.t('previewVideo.toggleLoop')}
            aria-pressed={loop()}
            title={i18n.t('previewVideo.loopTitle')}
            class={`p-1.5 rounded-full transition-colors ${
              loop()
                ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
            }`}
            onClick={() => setLoop((prev) => !prev)}
          >
            <Repeat class="w-3.5 h-3.5" />
          </button>

          <For each={PLAYBACK_RATES}>
            {(rate) => (
              <button
                type="button"
                aria-pressed={playbackRate() === rate}
                class={`px-2 py-1 rounded-full text-[11px] font-mono tabular-nums transition-colors ${
                  playbackRate() === rate
                    ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                }`}
                onClick={() => setPlaybackRate(rate)}
              >
                {rate}x
              </button>
            )}
          </For>
        </div>
      </Show>
    </div>
  )
}
