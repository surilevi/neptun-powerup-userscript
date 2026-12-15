// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ModuleApi } from '../../src/types/modules'
import { enrollPlannedCourses } from '../../src/modules/course-store/planner-enroll'
import { setApi } from '../../src/modules/course-store/state'
import { createMockApi } from '../helpers/mock-api'

/**
 * Observed on a live Neptun instance with registration closed: every enrollment
 * answered HTTP 500 with the notification "Jelenleg nincs tárgyjelentkezési
 * időszak!". Treating 5xx as transient retried each subject three times, so two
 * planned subjects produced six submissions against an already-loaded server.
 *
 * Neptun does not use status codes semantically, so these tests pin that the
 * notification text is what decides whether an attempt is repeated.
 */

function plannerFixture(): string {
  return `
    <button class="timetable-planner__toggle-button" aria-label="Close timetable planner">
      Timetable planner
    </button>
    <neptun-timetable-planner>
      <neptun-timetable-planner-list-view>
        <neptun-subject-list-item>
          <mat-expansion-panel class="mat-expanded">
            <mat-expansion-panel-header>Quantum ABC12DE345</mat-expansion-panel-header>
            <div class="course-list-item-container course-list-item-container--selected">
              <mat-checkbox>
                <label><input type="checkbox" checked><span class="mdc-label">E</span></label>
              </mat-checkbox>
            </div>
            <button class="enroll-first">Enroll subject</button>
          </mat-expansion-panel>
        </neptun-subject-list-item>
        <neptun-subject-list-item>
          <mat-expansion-panel class="mat-expanded">
            <mat-expansion-panel-header>Mobile XYZ98FG765</mat-expansion-panel-header>
            <div class="course-list-item-container course-list-item-container--selected">
              <mat-checkbox>
                <label><input type="checkbox" checked><span class="mdc-label">EA</span></label>
              </mat-checkbox>
            </div>
            <button class="enroll-second">Enroll subject</button>
          </mat-expansion-panel>
        </neptun-subject-list-item>
      </neptun-timetable-planner-list-view>
    </neptun-timetable-planner>
  `
}

function showNotification(text: string): void {
  let host = document.querySelector('.cdk-overlay-pane')
  if (!host) {
    host = document.createElement('div')
    host.className = 'cdk-overlay-pane'
    document.body.appendChild(host)
  }
  host.textContent = text
}

describe('enrollment failure classification', () => {
  let api: ModuleApi

  beforeEach(() => {
    vi.useFakeTimers()
    document.body.innerHTML = plannerFixture()
    sessionStorage.setItem('access_token', 'test-token')
    api = createMockApi()
    setApi(api)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    setApi(null)
    sessionStorage.clear()
    document.body.innerHTML = ''
  })

  async function runEnroll() {
    const promise = enrollPlannedCourses()
    await vi.advanceTimersByTimeAsync(20_000)
    return promise
  }

  function wireButtons(status: number, notification: string, clicks: string[]): void {
    const requests: PerformanceResourceTiming[] = []
    vi.spyOn(performance, 'getEntriesByType').mockImplementation(
      () => requests as PerformanceEntryList,
    )

    for (const [selector, code] of [
      ['.enroll-first', 'ABC12DE345'],
      ['.enroll-second', 'XYZ98FG765'],
    ] as const) {
      document.querySelector<HTMLButtonElement>(selector)?.addEventListener('click', () => {
        clicks.push(code)
        requests.push({
          name: 'https://example.test/SubjectApplication/SubjectSignin',
          startTime: performance.now(),
          responseStatus: status,
        } as PerformanceResourceTiming)
        showNotification(notification)
      })
    }
  }

  it('stops the whole run when Neptun says there is no registration period', async () => {
    const clicks: string[] = []
    wireButtons(500, 'Sikertelen Jelenleg nincs tárgyjelentkezési időszak!', clicks)

    const result = await runEnroll()

    // One click total: the condition is global, so the second subject is never tried.
    expect(clicks).toEqual(['ABC12DE345'])
    expect(result.aborted).toBe(true)
    expect(result.enrolled).toBe(0)
  })

  it('does not retry a 500 that carries a business-rule rejection', async () => {
    const clicks: string[] = []
    wireButtons(500, 'Sikertelen: a kurzus létszámkorlátja betelt.', clicks)

    await runEnroll()

    // One click per subject, not three.
    expect(clicks).toEqual(['ABC12DE345', 'XYZ98FG765'])
  })

  it('waits for the enrollment failure when an older notification disappears first', async () => {
    const clicks: string[] = []
    showNotification('Értesítések: Korábbi üzenet')
    wireButtons(500, 'Értesítések', clicks)

    let notificationTimer: ReturnType<typeof setTimeout> | undefined
    document.querySelector('.enroll-first')?.addEventListener('click', () => {
      notificationTimer = setTimeout(() => {
        showNotification('Jelenleg nincs tárgyjelentkezési időszak!')
      }, 150)
    })

    try {
      const result = await runEnroll()

      expect(clicks).toEqual(['ABC12DE345'])
      expect(result.aborted).toBe(true)
    } finally {
      clearTimeout(notificationTimer)
    }
  })

  it('still retries a genuinely transient status with no explanation', async () => {
    const clicks: string[] = []
    wireButtons(503, '', clicks)

    await runEnroll()

    expect(clicks.filter((code) => code === 'ABC12DE345')).toHaveLength(3)
  })

  /**
   * Neptun 2026.2.11 renders result toasts in its own `neptun-push-notifications`
   * component, which carries no `aria-live` and lives in no overlay pane.
   * Verified live on 2026-08-26: the previous Material selectors matched nothing,
   * so every failure lost its explanation. A real run then clicked all six
   * planned subjects with registration closed instead of stopping at the first,
   * and Course Rush disabled itself afterwards with nothing enrolled.
   */
  it('reads the run-fatal reason from the 2026.2.11 push-notification host', async () => {
    const clicks: string[] = []
    const requests: PerformanceResourceTiming[] = []
    vi.spyOn(performance, 'getEntriesByType').mockImplementation(
      () => requests as PerformanceEntryList,
    )

    for (const [selector, code] of [
      ['.enroll-first', 'ABC12DE345'],
      ['.enroll-second', 'XYZ98FG765'],
    ] as const) {
      document.querySelector<HTMLButtonElement>(selector)?.addEventListener('click', () => {
        clicks.push(code)
        requests.push({
          name: 'https://example.test/SubjectApplication/SubjectSignin',
          startTime: performance.now(),
          responseStatus: 500,
        } as PerformanceResourceTiming)

        // The live host carries the wrapper class on the element itself.
        let host = document.querySelector('neptun-push-notifications')
        if (!host) {
          host = document.createElement('neptun-push-notifications')
          host.className = 'push-notifications'
          document.body.appendChild(host)
        }
        host.textContent = 'Sikertelen Jelenleg nincs tárgyjelentkezési időszak!'
      })
    }

    const result = await runEnroll()

    expect(clicks).toEqual(['ABC12DE345'])
    expect(result.aborted).toBe(true)
    expect(result.enrolled).toBe(0)
  })

  /**
   * The 2026.2.11 "Értesítések" tray does not auto-dismiss: six messages from an
   * earlier attempt were still on screen seven minutes later, verified live on
   * 2026-08-26. Asking whether a run-fatal marker is *present* would therefore
   * let one stale "nincs tárgyjelentkezési időszak" from a closed period abort a
   * later run once the period is open. Only a marker this click added counts.
   */
  it('ignores a stale run-fatal notification left over from an earlier attempt', async () => {
    const stale = document.createElement('neptun-push-notifications')
    stale.className = 'push-notifications'
    stale.textContent =
      'Értesítések Sikertelen Jelenleg nincs tárgyjelentkezési időszak! Sikertelen Jelenleg nincs tárgyjelentkezési időszak!'
    document.body.appendChild(stale)

    const clicks: string[] = []
    const requests: PerformanceResourceTiming[] = []
    vi.spyOn(performance, 'getEntriesByType').mockImplementation(
      () => requests as PerformanceEntryList,
    )

    for (const [selector, code] of [
      ['.enroll-first', 'ABC12DE345'],
      ['.enroll-second', 'XYZ98FG765'],
    ] as const) {
      document.querySelector<HTMLButtonElement>(selector)?.addEventListener('click', () => {
        clicks.push(code)
        requests.push({
          name: 'https://example.test/SubjectApplication/SubjectSignin',
          startTime: performance.now(),
          responseStatus: 500,
        } as PerformanceResourceTiming)
        // This attempt's own reason is a plain per-subject rejection.
        stale.textContent += ' Sikertelen: a kurzus létszámkorlátja betelt.'
      })
    }

    const result = await runEnroll()

    // The stale marker must not abort the run: both subjects are still tried.
    expect(clicks).toEqual(['ABC12DE345', 'XYZ98FG765'])
    expect(result.aborted).toBe(false)
  })
})
