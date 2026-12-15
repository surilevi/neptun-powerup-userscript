// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createEventBus } from '../../src/core/event-bus'
import {
  createStatusPanel,
  type RushModeCallbacks,
  type StatusPanel,
} from '../../src/core/status-panel'

let panel: StatusPanel | null = null

function createPanel(
  callbacks: Partial<RushModeCallbacks> = {},
  initial = { courseRush: false, examRush: false },
): { panel: StatusPanel; bus: ReturnType<typeof createEventBus>; callbacks: RushModeCallbacks } {
  const bus = createEventBus()
  const fullCallbacks: RushModeCallbacks = {
    onCourseRushChange: vi.fn(),
    onExamRushChange: vi.fn(),
    ...callbacks,
  }
  panel = createStatusPanel(bus, fullCallbacks, initial)
  return { panel, bus, callbacks: fullCallbacks }
}

afterEach(() => {
  panel?.dispose()
  panel = null
  document.head.innerHTML = ''
  document.body.innerHTML = ''
  window.history.replaceState({}, '', '/')
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('status panel', () => {
  it('expands, collapses, and switches to settings via controls', () => {
    createPanel()
    const badge = document.querySelector<HTMLElement>('#npu-badge')!
    const panelEl = document.querySelector<HTMLElement>('#npu-panel')!
    const normal = document.querySelector<HTMLElement>('#npu-normal-content')!
    const settings = document.querySelector<HTMLElement>('#npu-settings')!

    expect(panelEl.hidden).toBe(true)
    badge.click()
    expect(panelEl.hidden).toBe(false)
    expect(badge.hidden).toBe(true)

    const gearBtn = document.querySelector<HTMLButtonElement>('button[title="Settings"]')!
    gearBtn.click()
    expect(normal.hidden).toBe(true)
    expect(settings.hidden).toBe(false)

    // Collapsing resets back to the main view on re-open.
    document.querySelector<HTMLButtonElement>('button[title="Minimize"]')!.click()
    expect(panelEl.hidden).toBe(true)
    badge.click()
    expect(normal.hidden).toBe(false)
    expect(settings.hidden).toBe(true)
  })

  it('persists programmatic rush-mode changes through callbacks', async () => {
    let persistedCourse = true
    let persistedExam = true
    const { panel: p } = createPanel(
      {
        onCourseRushChange: vi.fn(async (on) => {
          persistedCourse = on
        }),
        onExamRushChange: vi.fn(async (on) => {
          persistedExam = on
        }),
      },
      { courseRush: true, examRush: true },
    )

    expect(document.querySelector('#npu-badge')?.classList.contains('is-armed')).toBe(true)

    await p.setCourseRushMode(false)
    await p.setExamRushMode(false)

    expect(persistedCourse).toBe(false)
    expect(persistedExam).toBe(false)
    expect(p.getCourseRushMode()).toBe(false)
    expect(p.getExamRushMode()).toBe(false)
    expect(document.querySelector('#npu-badge')?.classList.contains('is-armed')).toBe(false)
  })

  it('counts down session remaining time and marks expired at zero', () => {
    vi.useFakeTimers()
    const { bus } = createPanel()
    panel!.expand()

    bus.emit('token:acquired', {
      accessToken: 'tok',
      refreshToken: '',
      expiresAt: Date.now() + 300_000,
      refreshExpiresAt: Date.now() + 65_000,
    })

    const sessionRow = document.querySelector('.npu-row-value')!
    expect(sessionRow.textContent).toBe('1m 05s')

    vi.advanceTimersByTime(10_000)
    expect(sessionRow.textContent).toBe('55s · expiring')

    vi.advanceTimersByTime(55_000)
    expect(sessionRow.textContent).toBe('Expired')
  })

  it('runs saved choices export and reports import validation errors inside settings', async () => {
    const onExport = vi.fn(async () => 'Exported 1 saved subject, 2 courses, and 1 exam.')
    const onImport = vi.fn(async () => {
      throw new Error('The selected file is not a supported NPU saved choices backup.')
    })
    createPanel({ onExportSavedChoices: onExport, onImportSavedChoices: onImport })

    panel!.expand()
    document.querySelector<HTMLButtonElement>('button[title="Settings"]')!.click()
    expect(document.querySelector<HTMLElement>('#npu-settings')!.hidden).toBe(false)

    document.querySelector<HTMLButtonElement>('#npu-export-saved-choices')!.click()
    await vi.waitFor(() => expect(onExport).toHaveBeenCalledOnce())
    await vi.waitFor(() =>
      expect(document.querySelector('#npu-saved-choices-status')?.textContent).toContain(
        'Exported 1 saved subject',
      ),
    )

    const importBtn = document.querySelector<HTMLButtonElement>('#npu-import-saved-choices')!
    importBtn.click()
    await vi.waitFor(() =>
      expect(document.querySelector('#npu-saved-choices-status')?.textContent).toContain(
        'not a supported NPU',
      ),
    )
    expect(importBtn.disabled).toBe(false)
  })
})
