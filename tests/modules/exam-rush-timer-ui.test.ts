// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const enrollMock = vi.hoisted(() => ({
  autoEnrollSaved: vi.fn(async () => {}),
}))

vi.mock('../../src/modules/exam-signup/enroll', () => ({
  autoEnrollSaved: enrollMock.autoEnrollSaved,
}))

import { setApi, setIsDisposed } from '../../src/modules/exam-signup/state'
import {
  prepareRushTimer,
  renderRushScheduleBlock,
  startRushTimer,
  stopRushTimer,
} from '../../src/modules/exam-signup/rush-timer'
import { EXAM_RUSH_TIMING, parseDateTimeLocalValue } from '../../src/modules/exam-signup/schedule'
import { createMockApi } from '../helpers/mock-api'

const NOW = new Date(2026, 11, 6, 18, 30, 0).getTime()

describe('timed exam rush panel', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    enrollMock.autoEnrollSaved.mockClear()
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ headers: { get: () => new Date(NOW).toUTCString() } })),
    )
  })

  afterEach(() => {
    stopRushTimer()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    setIsDisposed(false)
    setApi(null)
    document.body.innerHTML = ''
  })

  async function mount(domain: Record<string, unknown>, examRush = false) {
    const api = createMockApi({ domainStorage: domain, examRush })
    setApi(api)
    setIsDisposed(false)
    await prepareRushTimer()
    const block = renderRushScheduleBlock()
    document.body.appendChild(block)
    await startRushTimer({ untimedSettleMs: 0 })
    return { api, block }
  }

  const input = (block: HTMLElement) =>
    block.querySelector<HTMLInputElement>('.npu-exam-rush-opens-at')!
  const statusLines = (block: HTMLElement) =>
    Array.from(block.querySelectorAll('.npu-exam-rush-status > div')).map(
      (node) => node.textContent ?? '',
    )

  it('suggests the next 18:00 and shows not armed', async () => {
    const { block } = await mount({})
    expect(parseDateTimeLocalValue(input(block).value)).toBe(new Date(2026, 11, 7, 18, 0).getTime())
    expect(statusLines(block)).toEqual(['Not armed'])
  })

  it('refuses to arm without saved exams', async () => {
    const { api, block } = await mount({})
    input(block).value = '2026-12-08T18:00:00'
    block.querySelector<HTMLButtonElement>('.npu-exam-rush-arm')!.click()
    await vi.advanceTimersByTimeAsync(10)
    expect(api.statusPanel.addMessage).toHaveBeenCalledWith(
      'warn',
      'No saved exams yet. Use Save under the exam dates first.',
    )
    expect(api.statusPanel.getExamRushMode()).toBe(false)
  })

  it('refuses a time that has already passed', async () => {
    const { api, block } = await mount({
      examPreferences: { BMEVIAUAC15: { date: '2027. január 11. 8:00', type: '', courseCode: '' } },
    })
    input(block).value = '2026-12-01T18:00:00'
    block.querySelector<HTMLButtonElement>('.npu-exam-rush-arm')!.click()
    await vi.advanceTimersByTimeAsync(10)
    expect(api.statusPanel.addMessage).toHaveBeenCalledWith(
      'warn',
      'That time has already passed. Set a future opening time.',
    )
  })

  it('arms for a future time, counts down, and disarms', async () => {
    const domain: Record<string, unknown> = {
      examPreferences: { BMEVIAUAC15: { date: '2027. január 11. 8:00', type: '', courseCode: '' } },
    }
    const { api, block } = await mount(domain)
    input(block).value = '2026-12-08T18:00:00'
    block.querySelector<HTMLButtonElement>('.npu-exam-rush-arm')!.click()
    await vi.advanceTimersByTimeAsync(10)

    expect(api.statusPanel.getExamRushMode()).toBe(true)
    expect(domain.examRushOpensAt).toBe(new Date(2026, 11, 8, 18, 0, 0).toISOString())
    const [headline, detail] = statusLines(block)
    expect(headline).toBe('Armed for 2026. 12. 08. 18:00:00')
    expect(detail).toMatch(/^Fires in 1d 23h 30m · 1 saved exam · /)

    block.querySelector<HTMLButtonElement>('.npu-exam-rush-disarm')!.click()
    await vi.advanceTimersByTimeAsync(10)
    expect(api.statusPanel.getExamRushMode()).toBe(false)
    expect(statusLines(block)).toEqual(['Not armed', 'Opening time set to 2026. 12. 08. 18:00:00.'])
  })

  it('does not run an armed timed rush on page load before the opening time', async () => {
    const domain: Record<string, unknown> = {
      examPreferences: { BMEVIAUAC15: { date: '2027. január 11. 8:00', type: '', courseCode: '' } },
      examRushOpensAt: new Date(2026, 11, 8, 18, 0, 0).toISOString(),
    }
    const { api, block } = await mount(domain, true)
    await vi.advanceTimersByTimeAsync(5_000)

    expect(api.statusPanel.getExamRushMode()).toBe(true)
    expect(enrollMock.autoEnrollSaved).not.toHaveBeenCalled()
    expect(statusLines(block)[0]).toMatch(/^Armed for/)
  })

  it('fires autoEnrollSaved with the retry window once the opening time arrives', async () => {
    const opensAt = NOW + 5_000
    const domain: Record<string, unknown> = {
      examPreferences: { BMEVIAUAC15: { date: '2027. január 11. 8:00', type: '', courseCode: '' } },
      examRushOpensAt: new Date(opensAt).toISOString(),
    }
    await mount(domain, true)

    await vi.advanceTimersByTimeAsync(4_900)
    expect(enrollMock.autoEnrollSaved).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(500)
    expect(enrollMock.autoEnrollSaved).toHaveBeenCalledOnce()
    expect(enrollMock.autoEnrollSaved).toHaveBeenCalledWith({
      retryUntil: opensAt + EXAM_RUSH_TIMING.notOpenRetryWindowMs,
    })
  })
})
