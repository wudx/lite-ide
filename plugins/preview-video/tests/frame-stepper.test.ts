import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FrameStepper, type FrameState } from '../src/frame-stepper'

const TOLERANCE = 1e-6
const THIRTY_FPS = Array.from({ length: 90 }, (_, i) => i / 30)

/** A paused media element whose seek shows the last frame at or before the target. */
class FakeVideo {
  duration: number
  ended = false
  paused = true
  seeks = 0
  private position = 0
  private current = 0
  private callback: ((now: number, meta: { mediaTime: number }) => void) | null = null
  private listeners = new Map<string, Set<() => void>>()
  private tasks: (() => void)[] = []

  constructor(readonly times: number[]) {
    this.duration = times.at(-1)! + (times[1] ?? times[0])
  }

  get currentTime() {
    return this.position
  }

  get frame() {
    return this.current
  }

  set currentTime(target: number) {
    const clamped = Math.min(Math.max(target, 0), this.duration)
    if (Math.abs(clamped - this.position) < TOLERANCE) return
    this.position = clamped
    this.seeks += 1
    this.tasks.push(() => {
      this.current = 0
      while (this.current + 1 < this.times.length && this.times[this.current + 1] <= clamped + TOLERANCE) {
        this.current += 1
      }
      this.ended = clamped > this.times.at(-1)! + TOLERANCE
      this.fire('seeking')
      this.show(this.current)
    })
  }

  requestVideoFrameCallback(cb: (now: number, meta: { mediaTime: number }) => void) {
    this.callback = cb
    return 1
  }

  cancelVideoFrameCallback() {
    this.callback = null
  }

  addEventListener(type: string, listener: () => void) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set())
    this.listeners.get(type)!.add(listener)
  }

  removeEventListener(type: string, listener: () => void) {
    this.listeners.get(type)?.delete(listener)
  }

  pause() {
    this.paused = true
  }

  /** Presents a frame, as the engine does while playing. */
  play(index: number) {
    this.position = this.times[index]
    this.show(index)
  }

  /** Presents a frame without moving the playback position. */
  show(index: number) {
    this.current = index
    this.callback?.(0, { mediaTime: this.times[index] })
  }

  fire(type: string) {
    for (const listener of this.listeners.get(type) ?? []) listener()
  }

  /** Runs the seeks the stepper issued. */
  flush() {
    while (this.tasks.length) this.tasks.shift()!()
  }
}

let video: FakeVideo
let states: FrameState[]
let stepper: FrameStepper

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  video = new FakeVideo(THIRTY_FPS)
  states = []
  stepper = new FrameStepper(video as unknown as HTMLVideoElement, (state) => states.push(state))
  video.show(0)
})

afterEach(() => {
  stepper.dispose()
  vi.useRealTimers()
})

/** Lets queued steps, the settle delay and the fake seeks all run out. */
async function settle() {
  for (let i = 0; i < 6; i++) {
    video.flush()
    await vi.advanceTimersByTimeAsync(60)
  }
  video.flush()
}

const last = () => states.at(-1)!

describe('FrameStepper', () => {
  it('reports the first frame and does not step back from it', async () => {
    expect(last()).toEqual({ ready: true, index: 0, atStart: true, atEnd: false })

    stepper.step(-1)
    await settle()

    expect(video.seeks).toBe(0)
    expect(video.frame).toBe(0)
  })

  it('steps forward one frame at a time, learning the frame gap on the way', async () => {
    const seeksPerStep = []
    for (let expected = 1; expected <= 5; expected++) {
      const before = video.seeks
      stepper.step(1)
      await settle()
      seeksPerStep.push(video.seeks - before)
      expect(video.frame).toBe(expected)
      expect(last().index).toBe(expected)
    }

    // The first step probes outwards until the frame changes, later ones seek once.
    expect(seeksPerStep).toEqual([7, 1, 1, 1, 1])
  })

  it('steps back one frame at a time with a single seek', async () => {
    stepper.step(1)
    stepper.step(1)
    stepper.step(1)
    await settle()
    expect(video.frame).toBe(3)

    const before = video.seeks
    stepper.step(-1)
    await settle()

    expect(video.seeks - before).toBe(1)
    expect(video.frame).toBe(2)
    expect(last().index).toBe(2)
  })

  it('counts every press of a burst', async () => {
    stepper.step(1)
    stepper.step(1)
    stepper.step(1)
    await settle()

    expect(video.frame).toBe(3)
  })

  it('coalesced presses are dropped while a step is still running', async () => {
    stepper.step(1)
    stepper.step(1, true)
    await settle()

    expect(video.frame).toBe(1)
  })

  it('stops at the last frame and resumes backwards', async () => {
    video.currentTime = THIRTY_FPS[88] + 0.01
    await settle()
    expect(video.frame).toBe(88)

    stepper.step(1)
    await settle()
    expect(video.frame).toBe(89)
    expect(last().atEnd).toBe(true)

    const before = video.seeks
    stepper.step(1)
    await settle()
    expect(video.seeks).toBe(before)

    stepper.step(-1)
    await settle()
    expect(video.frame).toBe(88)
    expect(last().atEnd).toBe(false)
  })

  it('treats the last frame as the end when the stream does not report it', async () => {
    stepper.step(1)
    await settle()
    video.currentTime = THIRTY_FPS[89]
    video.ended = false
    await settle()

    stepper.step(1)
    await settle()

    expect(video.frame).toBe(89)
    expect(last().atEnd).toBe(true)
  })

  it('follows a seek made through the element itself', async () => {
    stepper.step(1)
    await settle()
    video.currentTime = 1.01
    await settle()

    expect(video.frame).toBe(30)
    expect(last().index).toBe(30)

    stepper.step(1)
    await settle()
    expect(video.frame).toBe(31)
  })

  it('waits for a frame still due after pausing instead of mistaking it for the step', async () => {
    video.paused = false
    video.play(1)
    stepper.step(1)
    expect(video.seeks).toBe(0)

    await vi.advanceTimersByTimeAsync(10)
    video.play(2)
    await settle()

    expect(video.frame).toBe(3)
    expect(last().index).toBe(3)
  })

  it('falls back to a plain time step without requestVideoFrameCallback', () => {
    const plain = new FakeVideo(THIRTY_FPS)
    Object.assign(plain, {
      requestVideoFrameCallback: undefined,
      cancelVideoFrameCallback: undefined,
    })
    const withoutApi = new FrameStepper(plain as unknown as HTMLVideoElement, () => {})

    withoutApi.step(1)
    plain.flush()

    expect(plain.currentTime).toBeCloseTo(1 / 30)
    withoutApi.dispose()
  })
})
