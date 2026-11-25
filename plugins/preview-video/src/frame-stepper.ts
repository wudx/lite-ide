export interface FrameState {
  /** A frame of the current source has been presented. */
  ready: boolean
  /** 0-based number of the frame on screen; null when it cannot be determined. */
  index: number | null
  atStart: boolean
  atEnd: boolean
}

/**
 * Seeks just past the frame on screen: far enough to leave it, shorter than
 * any realistic gap between frames.
 */
const EDGE = 0.001
/** Longest gap between frames that forward stepping searches for. */
const MAX_GAP = 4
/** Playback may still present a frame that was already due when it paused. */
const SETTLE_MS = 50
const TIMEOUT_MS = 1500
/** Engines keep time at nanosecond resolution, so targets never compare exact. */
const TOLERANCE = 1e-6

interface Flight {
  from: number
  direction: 1 | -1
  targets: number[]
  next: number
}

/**
 * Moves a paused <video> one frame at a time and reports the number of the
 * frame on screen. Both rely on requestVideoFrameCallback, the only way to
 * learn which frame the engine actually presents after a seek.
 *
 * For a seek target an engine shows either the last frame at or before it
 * (Chromium) or the first frame at or after it. Stepping back works the same
 * for both: any target between the previous frame and the current one.
 * Stepping forward has to reach the next frame's timestamp, which needs the
 * gap between frames.
 */
export class FrameStepper {
  private readonly video: HTMLVideoElement
  private readonly onChange: (state: FrameState) => void
  private readonly supportsFrames: boolean
  private frameRequest = 0
  /** Timestamp of the frame on screen; null until one was presented. */
  private pts: number | null = null
  /** Timestamp of the first frame; null if it was never presented. */
  private base: number | null = null
  private gapTotal = 0
  private gapCount = 0
  /** Signed number of steps still to take. */
  private queue = 0
  private flight: Flight | null = null
  /** Set while a resync waits for the current frame to be presented. */
  private syncing = false
  private target = NaN
  private startTimer: ReturnType<typeof setTimeout> | undefined
  private probeTimer: ReturnType<typeof setTimeout> | undefined
  private settleUntil = 0
  /** True once the element sought, so the first frame shown is not frame 0. */
  private sought = false
  /** Direction in which stepping found no further frame. */
  private stuck: 'start' | 'end' | null = null
  private lastState: FrameState | null = null

  constructor(video: HTMLVideoElement, onChange: (state: FrameState) => void) {
    this.video = video
    this.onChange = onChange
    this.supportsFrames = typeof video.requestVideoFrameCallback === 'function'
    if (this.supportsFrames) this.frameRequest = video.requestVideoFrameCallback(this.onFrame)
    video.addEventListener('seeking', this.onSeeking)
    video.addEventListener('emptied', this.onSourceChange)
    video.addEventListener('loadstart', this.onSourceChange)
  }

  /**
   * Pauses and moves one frame. Requests made while a step is in flight are
   * queued, so every press counts; pass `coalesce` for key auto-repeat, where
   * only the steps the engine can keep up with are wanted.
   */
  step(direction: 1 | -1, coalesce = false): void {
    this.video.pause()
    const { currentTime, duration } = this.video
    if (!this.supportsFrames) {
      if (Number.isFinite(duration)) {
        this.video.currentTime = Math.min(Math.max(currentTime + direction / 30, 0), duration)
      }
      return
    }
    if (coalesce && (this.queue !== 0 || this.flight || this.syncing)) return
    const state = this.state()
    if (!state.ready || (direction > 0 ? state.atEnd : state.atStart)) return
    this.queue += direction
    this.scheduleStart()
  }

  dispose(): void {
    if (this.supportsFrames) this.video.cancelVideoFrameCallback(this.frameRequest)
    this.video.removeEventListener('seeking', this.onSeeking)
    this.video.removeEventListener('emptied', this.onSourceChange)
    this.video.removeEventListener('loadstart', this.onSourceChange)
    clearTimeout(this.startTimer)
    clearTimeout(this.probeTimer)
    this.flight = null
  }

  private state(): FrameState {
    const pts = this.pts
    if (pts === null) return { ready: false, index: null, atStart: false, atEnd: false }
    const atStart = pts === this.base
    const gap = this.frameGap()
    return {
      ready: true,
      index: atStart
        ? 0
        : this.base === null || gap === null
          ? null
          : Math.max(0, Math.round((pts - this.base) / gap)),
      atStart: atStart || this.stuck === 'start',
      atEnd: this.video.ended || this.stuck === 'end',
    }
  }

  /** Mean gap between the frames stepped across so far. */
  private frameGap(): number | null {
    return this.gapCount === 0 ? null : this.gapTotal / this.gapCount
  }

  private scheduleStart(): void {
    if (this.flight || this.syncing || this.queue === 0 || this.startTimer !== undefined) return
    const wait = this.settleUntil - performance.now()
    if (wait <= 0) {
      this.begin()
      return
    }
    // A presentation in the meantime pushes the deadline out; re-check on wake-up.
    this.startTimer = setTimeout(() => {
      this.startTimer = undefined
      this.scheduleStart()
    }, wait)
  }

  private begin(): void {
    const from = this.pts
    if (this.queue === 0) return
    if (from === null) {
      this.resync()
      return
    }
    const direction: 1 | -1 = this.queue > 0 ? 1 : -1
    this.flight = { from, direction, targets: this.targets(from, direction), next: 0 }
    this.probe()
  }

  /** Seek targets to try in turn until the frame on screen changes. */
  private targets(from: number, direction: 1 | -1): number[] {
    if (direction < 0) return [from - EDGE]
    const gap = this.frameGap()
    // Aim at the middle of the next frame's interval once the gap is known.
    if (gap !== null) return [from + gap * 1.5, from + gap * 6]
    // Otherwise probe outwards: the first change is the next frame.
    const targets: number[] = []
    for (let offset = EDGE; offset < MAX_GAP; offset *= 2) targets.push(from + offset)
    return targets
  }

  /** Issues the next seek of the flight, or ends it when the targets run out. */
  private probe(): void {
    const flight = this.flight
    if (!flight) return
    const target = flight.targets[flight.next++]
    const duration = this.video.duration
    if (target === undefined || !Number.isFinite(duration)) {
      this.stuck = flight.direction > 0 ? 'end' : 'start'
      this.flight = null
      this.queue = 0
      this.emit()
      return
    }
    const clamped = Math.min(Math.max(target, 0), duration)
    // Already at this position: nothing is presented, the frame on screen stays.
    if (Math.abs(clamped - this.video.currentTime) < TOLERANCE) {
      this.probe()
      return
    }
    this.target = clamped
    clearTimeout(this.probeTimer)
    this.probeTimer = setTimeout(() => {
      this.flight = null
      this.queue = 0
    }, TIMEOUT_MS)
    this.video.currentTime = clamped
  }

  /** The frame on screen was never reported: nudge the element to present it. */
  private resync(): void {
    const { currentTime, duration } = this.video
    if (!Number.isFinite(duration)) {
      this.queue = 0
      return
    }
    this.target = Math.max(0, currentTime + (currentTime + 2 * TOLERANCE <= duration ? 2 * TOLERANCE : -2 * TOLERANCE))
    this.syncing = true
    this.sought = true
    clearTimeout(this.probeTimer)
    this.probeTimer = setTimeout(() => {
      this.syncing = false
      this.queue = 0
    }, TIMEOUT_MS)
    this.video.currentTime = this.target
  }

  private onFrame = (_now: number, metadata: VideoFrameCallbackMetadata): void => {
    this.frameRequest = this.video.requestVideoFrameCallback(this.onFrame)
    clearTimeout(this.probeTimer)
    const flight = this.flight
    if (flight) {
      if (Math.abs(metadata.mediaTime - flight.from) <= TOLERANCE) {
        this.probe()
        return
      }
      this.flight = null
      this.gapTotal += Math.abs(metadata.mediaTime - flight.from)
      this.gapCount += 1
      this.queue -= flight.direction
      this.present(metadata.mediaTime, true)
      this.scheduleStart()
    } else if (this.syncing) {
      this.syncing = false
      this.present(metadata.mediaTime, true)
      this.scheduleStart()
    } else {
      this.present(metadata.mediaTime, false)
    }
  }

  private present(pts: number, ownStep: boolean): void {
    this.pts = pts
    this.stuck = null
    if (!ownStep) this.settleUntil = performance.now() + SETTLE_MS
    // The frame at the start of the stream is frame 0.
    if (this.video.currentTime <= EDGE || (this.base === null && !this.sought)) this.base = pts
    this.emit()
  }

  private emit(): void {
    const state = this.state()
    const last = this.lastState
    if (
      last &&
      last.ready === state.ready &&
      last.index === state.index &&
      last.atStart === state.atStart &&
      last.atEnd === state.atEnd
    ) {
      return
    }
    this.lastState = state
    this.onChange(state)
  }

  private onSeeking = (): void => {
    if ((this.flight || this.syncing) && Math.abs(this.target - this.video.currentTime) < TOLERANCE) return
    // The user sought elsewhere: the step in flight no longer has a subject.
    this.sought = true
    this.settleUntil = performance.now() + SETTLE_MS
    this.flight = null
    this.queue = 0
  }

  private onSourceChange = (): void => {
    clearTimeout(this.startTimer)
    clearTimeout(this.probeTimer)
    this.startTimer = undefined
    this.flight = null
    this.syncing = false
    this.queue = 0
    this.pts = null
    this.base = null
    this.gapTotal = 0
    this.gapCount = 0
    this.settleUntil = 0
    this.sought = false
    this.stuck = null
    this.emit()
  }
}
