import { describe, expect, it } from 'vitest'
import { clampNumber, formatVideoTime } from '../src/video-utils'

describe('formatVideoTime', () => {
  it('formats minutes and seconds below an hour', () => {
    expect(formatVideoTime(0)).toBe('0:00')
    expect(formatVideoTime(5)).toBe('0:05')
    expect(formatVideoTime(62)).toBe('1:02')
  })

  it('formats durations of an hour or more', () => {
    expect(formatVideoTime(3600)).toBe('1:00:00')
    expect(formatVideoTime(3723)).toBe('1:02:03')
  })

  it('floors fractional seconds and guards invalid input', () => {
    expect(formatVideoTime(2.9)).toBe('0:02')
    expect(formatVideoTime(Number.NaN)).toBe('0:00')
    expect(formatVideoTime(-1)).toBe('0:00')
  })
})

describe('clampNumber', () => {
  it('clamps to the given range', () => {
    expect(clampNumber(0.5, 0, 1)).toBe(0.5)
    expect(clampNumber(-1, 0, 1)).toBe(0)
    expect(clampNumber(2, 0, 1)).toBe(1)
  })

  it('falls back to the minimum for non-finite values', () => {
    expect(clampNumber(Number.NaN, 0, 1)).toBe(0)
  })
})
