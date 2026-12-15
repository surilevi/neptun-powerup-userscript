// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  EXAM_RUSH_TIMING,
  applicableClockOffset,
  computeFireAt,
  estimateClockOffset,
  formatRemaining,
  parseDateTimeLocalValue,
  suggestOpensAt,
  toDateTimeLocalValue,
  waitUntil,
} from '../../src/modules/exam-signup/schedule'
import { decideRushAction } from '../../src/modules/exam-signup/rush-timer'

const OPENS_AT = new Date(2026, 11, 8, 18, 0, 0, 0).getTime()

function decide(overrides: Partial<Parameters<typeof decideRushAction>[0]> = {}) {
  return decideRushAction({
    rushOn: true,
    opensAt: OPENS_AT,
    fireAt: computeFireAt(OPENS_AT, null),
    now: OPENS_AT - 60_000,
    alreadyFired: false,
    allowUntimedFire: true,
    ...overrides,
  })
}

describe('timed exam rush decision', () => {
  it('does nothing while the rush is off', () => {
    expect(decide({ rushOn: false })).toBe('off')
  })

  it('waits on the page before the opening time, even on first load', () => {
    // The old behaviour fired on load, spent the one-shot on a closed window.
    expect(decide({ now: OPENS_AT - 2 * 86_400_000 })).toBe('wait')
    expect(decide({ now: OPENS_AT })).toBe('wait')
  })

  it('fires with retries once the fire time is reached', () => {
    expect(decide({ now: OPENS_AT + EXAM_RUSH_TIMING.fireOffsetMs })).toBe('fire-with-retries')
    expect(decide({ now: OPENS_AT + 30_000 })).toBe('fire-with-retries')
  })

  it('fires only once per page', () => {
    expect(decide({ now: OPENS_AT + 1_000, alreadyFired: true })).toBe('idle-after-fire')
  })

  it('keeps the original run-on-load meaning without an opening time', () => {
    expect(decide({ opensAt: null, fireAt: null })).toBe('fire-now')
    expect(decide({ opensAt: null, fireAt: null, allowUntimedFire: false })).toBe('idle-after-fire')
  })

  it('treats a long-past opening time like no opening time', () => {
    const now = OPENS_AT + EXAM_RUSH_TIMING.notOpenRetryWindowMs + 1
    expect(decide({ now })).toBe('fire-now')
    expect(decide({ now, allowUntimedFire: false })).toBe('idle-after-fire')
  })
})

describe('timed exam rush clock handling', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('ignores offsets too small to matter', () => {
    expect(computeFireAt(OPENS_AT, 300)).toBe(OPENS_AT + EXAM_RUSH_TIMING.fireOffsetMs)
    // Sub-second Date-header readings are not trustworthy on Neptun; see the policy note.
    expect(computeFireAt(OPENS_AT, 1_200)).toBe(OPENS_AT + EXAM_RUSH_TIMING.fireOffsetMs)
    expect(computeFireAt(OPENS_AT, null)).toBe(OPENS_AT + EXAM_RUSH_TIMING.fireOffsetMs)
  })

  it('fires earlier when the local clock runs behind the server', () => {
    expect(computeFireAt(OPENS_AT, 4_000)).toBe(OPENS_AT - 4_000 + EXAM_RUSH_TIMING.fireOffsetMs)
    expect(computeFireAt(OPENS_AT, -3_000)).toBe(OPENS_AT + 3_000 + EXAM_RUSH_TIMING.fireOffsetMs)
  })

  it('narrows the offset by intersecting whole-second Date headers', () => {
    // Server runs 1300 ms ahead; headers truncate to whole seconds; 40 ms round trips.
    const trueOffset = 1_300
    const samples = [0, 230, 460, 690, 920].map((t) => {
      const sentAt = 1_000_000 + t
      const stampedAt = sentAt + 20
      return {
        sentAt,
        receivedAt: sentAt + 40,
        serverDateMs: Math.floor((stampedAt + trueOffset) / 1000) * 1000,
      }
    })
    const estimate = estimateClockOffset(samples)!
    expect(Math.abs(estimate.offsetMs - trueOffset)).toBeLessThan(150)
    expect(estimate.uncertaintyMs).toBeLessThan(150)
    expect(applicableClockOffset(estimate)).toBe(estimate.offsetMs)
  })

  it('does not act on an offset smaller than its own uncertainty', () => {
    expect(applicableClockOffset({ offsetMs: 200, uncertaintyMs: 500 })).toBeNull()
    expect(applicableClockOffset(null)).toBeNull()
    expect(estimateClockOffset([])).toBeNull()
  })

  it('distrusts absurd offsets', () => {
    expect(computeFireAt(OPENS_AT, 3_600_000)).toBe(OPENS_AT + EXAM_RUSH_TIMING.fireOffsetMs)
  })

  it('round-trips datetime-local values in local time', () => {
    expect(toDateTimeLocalValue(OPENS_AT)).toBe('2026-12-08T18:00:00')
    expect(parseDateTimeLocalValue('2026-12-08T18:00')).toBe(OPENS_AT)
    expect(parseDateTimeLocalValue('2026-12-08T18:00:00')).toBe(OPENS_AT)
    expect(parseDateTimeLocalValue('not a date')).toBeNull()
  })

  it('suggests the next 18:00', () => {
    expect(suggestOpensAt(new Date(2026, 11, 6, 17, 0).getTime())).toBe(
      new Date(2026, 11, 6, 18, 0).getTime(),
    )
    expect(suggestOpensAt(new Date(2026, 11, 6, 19, 0).getTime())).toBe(
      new Date(2026, 11, 7, 18, 0).getTime(),
    )
  })

  it('formats the countdown', () => {
    expect(formatRemaining(2 * 86_400_000 + 3_600_000)).toBe('2d 1h 0m')
    expect(formatRemaining(61_000)).toBe('1m 1s')
    expect(formatRemaining(-5)).toBe('0s')
  })

  it('resolves at the target time and not before', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(OPENS_AT - 10_000)
    let done: boolean | null = null
    void waitUntil(OPENS_AT, { isCancelled: () => false }).then((value) => {
      done = value
    })

    await vi.advanceTimersByTimeAsync(9_990)
    expect(done).toBeNull()
    await vi.advanceTimersByTimeAsync(20)
    expect(done).toBe(true)
  })

  it('stops waiting when cancelled', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(OPENS_AT - 10_000)
    let cancelled = false
    let done: boolean | null = null
    void waitUntil(OPENS_AT, { isCancelled: () => cancelled }).then((value) => {
      done = value
    })

    await vi.advanceTimersByTimeAsync(2_000)
    cancelled = true
    await vi.advanceTimersByTimeAsync(1_000)
    expect(done).toBe(false)
  })
})
