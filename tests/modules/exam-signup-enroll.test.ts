// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { autoEnrollSaved, waitForExamTable } from '../../src/modules/exam-signup/enroll'
import {
  setApi,
  setCachedSubjectCode,
  setIsDisposed,
  setIsEnrollmentInProgress,
} from '../../src/modules/exam-signup/state'
import { createMockApi } from '../helpers/mock-api'

const SUBJECTS = ['BMEVIAUAC15', 'BMEVIMIAC22'] as const
const DATES: Record<string, string> = {
  BMEVIAUAC15: '2027. január 11. 8:00',
  BMEVIMIAC22: '2027. január 5. 10:00',
}

// Verbatim from Neptun 2026.2.20, observed live on 2026-12-06.
const NOT_OPEN = 'A vizsgajelentkezés nem engedélyezett. Nincs vizsgajelentkezési időszak!'

/** The 2026.2.20 exam registration list: subject code paragraph, then its table. */
function renderPage(): void {
  document.body.innerHTML = `<main></main>
    <neptun-push-notifications class="push-notifications">
      <section class="push-notifications__container">
        <h2>Értesítések</h2>
        <div class="items"></div>
        <a>Összes értesítés megnyitása</a>
      </section>
    </neptun-push-notifications>`
  const main = document.querySelector('main')!
  for (const code of SUBJECTS) {
    const p = document.createElement('p')
    p.className = 'title-wrapper__description'
    p.textContent = code
    const table = document.createElement('table')
    table.innerHTML = `<tr>
      <td><button>${DATES[code]}</button></td><td>Írásbeli</td><td>0 / 75</td><td>Oktató</td><td>E</td>
      <td><button class="felvetel">Felvétel</button><button>Részletek</button></td>
    </tr>`
    table.querySelector('.felvetel')!.setAttribute('data-code', code)
    main.append(p, table)
  }
}

function pushNotification(text: string): void {
  const items = document.querySelector('neptun-push-notifications .items')!
  const toast = document.createElement('neptun-push-notification-item')
  toast.innerHTML = `<div class="push-notification-item__content"><b>Sikertelen</b> <span>${text}</span></div>`
  items.prepend(toast)
}

type Reply = { status: number; toast?: string }

let removeClickHandler: (() => void) | null = null

/**
 * Wire Felvétel clicks to scripted server replies, delivered the way NPU sees
 * them: a resource timing entry for SignUpForExam, then a push toast.
 */
function scriptServer(replies: Record<string, Reply[]>): string[] {
  const clicks: string[] = []
  let pendingStatus: number | null = null
  let observers: Array<(status: number) => void> = []

  vi.stubGlobal(
    'PerformanceObserver',
    class {
      private callback: PerformanceObserverCallback
      constructor(callback: PerformanceObserverCallback) {
        this.callback = callback
        observers.push((status) =>
          this.callback(
            {
              getEntries: () => [
                {
                  name: 'https://neptun.bme.hu/hallgatoi/api/ExamRegistration/SignUpForExam',
                  responseStatus: status,
                  startTime: performance.now(),
                },
              ],
            } as unknown as PerformanceObserverEntryList,
            this as unknown as PerformanceObserver,
          ),
        )
      }
      observe() {}
      disconnect() {}
    },
  )

  const onClick = (event: Event): void => {
    const button = (event.target as Element).closest('button.felvetel')
    if (!button) return
    const code = button.getAttribute('data-code')!
    clicks.push(code)
    const reply = replies[code].shift() ?? { status: 500, toast: 'Hiba' }
    pendingStatus = reply.status
    setTimeout(() => {
      const notify = observers
      observers = []
      notify.forEach((fn) => fn(pendingStatus!))
      if (reply.toast) setTimeout(() => pushNotification(reply.toast!), 50)
      if (reply.status < 400) {
        button.textContent = 'Leadás'
        button.classList.remove('felvetel')
      }
    }, 30)
  }
  document.addEventListener('click', onClick, true)
  removeClickHandler = () => document.removeEventListener('click', onClick, true)
  return clicks
}

function prefsFor(...codes: string[]) {
  return Object.fromEntries(
    codes.map((code) => [code, { date: DATES[code], type: 'Írásbeli', courseCode: '' }]),
  )
}

describe('exam-signup enrollment and rush retry rounds', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 11, 8, 18, 0, 0, 300))
    sessionStorage.setItem('access_token', 'token')
    setCachedSubjectCode(undefined)
    renderPage()
  })

  afterEach(() => {
    removeClickHandler?.()
    removeClickHandler = null
    vi.useRealTimers()
    vi.unstubAllGlobals()
    setIsDisposed(false)
    setIsEnrollmentInProgress(false)
    setCachedSubjectCode(undefined)
    setApi(null)
    sessionStorage.clear()
    document.body.innerHTML = ''
  })

  it('does not attempt exam enrollment without a session token', async () => {
    sessionStorage.clear()
    const api = createMockApi({ domainStorage: { examPreferences: prefsFor('BMEVIAUAC15') } })
    setApi(api)

    await autoEnrollSaved()

    expect(api.logger.warn).toHaveBeenCalledWith(
      'no access_token in sessionStorage - session may have expired',
    )
    expect(api.statusPanel.addMessage).toHaveBeenCalledWith(
      'error',
      'Session expired. Log in again before enrolling.',
    )
  })

  it('waits for saved exam targets that render after the first scan', async () => {
    document.body.innerHTML = '<main></main>'
    const api = createMockApi({
      domainStorage: { examPreferences: prefsFor('BMEVIAUAC15') },
      examRush: true,
    })
    setApi(api)
    const clicks = scriptServer({
      BMEVIAUAC15: [{ status: 200 }],
      BMEVIMIAC22: [],
    })

    const run = autoEnrollSaved()

    setTimeout(() => {
      const main = document.querySelector('main')!
      main.innerHTML = `
        <p>BMEVIAUAC15</p>
        <table>
          <tr>
            <td>${DATES.BMEVIAUAC15}</td>
            <td>Írásbeli</td>
            <td>0 / 20</td>
            <td><button class="felvetel" data-code="BMEVIAUAC15">Felvétel</button></td>
          </tr>
        </table>`
    }, 6_000)

    await vi.advanceTimersByTimeAsync(7_000)
    await run

    expect(clicks).toEqual(['BMEVIAUAC15'])
    expect(api.statusPanel.addMessage).toHaveBeenCalledWith(
      'info',
      'Waiting for saved exam rows to finish loading...',
    )
    expect(api.statusPanel.addMessage).toHaveBeenCalledWith(
      'info',
      `Enrollment submitted for BMEVIAUAC15: ${DATES.BMEVIAUAC15}.`,
    )
  })

  it('waits for exam rows that render after a delayed Angular load', async () => {
    document.body.innerHTML = '<main></main>'
    setApi(createMockApi())

    const promise = waitForExamTable(10_000)

    setTimeout(() => {
      document.body.innerHTML = `
        <main>
          <div>BMEGT00A001-01</div>
          <table>
            <tr>
              <td>2026.06.01. 08:00</td>
              <td>Írásbeli</td>
              <td>0 / 20</td>
              <td><button>Felvétel</button></td>
            </tr>
          </table>
        </main>`
    }, 6_500)

    await vi.advanceTimersByTimeAsync(7_000)
    await expect(promise).resolves.toBe(true)
  })

  it('retries while Neptun says the window is not open yet, without clicking the rest', async () => {
    const api = createMockApi({
      domainStorage: { examPreferences: prefsFor(...SUBJECTS) },
      examRush: true,
    })
    setApi(api)
    const clicks = scriptServer({
      BMEVIAUAC15: [
        { status: 500, toast: NOT_OPEN },
        { status: 200, toast: 'Sikeres jelentkezés' },
      ],
      BMEVIMIAC22: [
        { status: 500, toast: NOT_OPEN },
        { status: 200, toast: 'Sikeres jelentkezés' },
      ],
    })

    const run = autoEnrollSaved({ retryUntil: Date.now() + 90_000 })
    await vi.advanceTimersByTimeAsync(20_000)
    await run

    expect(clicks).toEqual(['BMEVIAUAC15', 'BMEVIAUAC15', 'BMEVIMIAC22', 'BMEVIMIAC22'])
    expect(api.statusPanel.setExamRushMode).toHaveBeenCalledWith(false)
    expect(api.statusPanel.addMessage).toHaveBeenCalledWith(
      'info',
      'Exam Rush submitted 2 saved exams.',
    )
    expect(api.statusPanel.addMessage).toHaveBeenCalledWith(
      'warn',
      `BMEVIAUAC15: Sikertelen ${NOT_OPEN}`,
    )
  })

  it('keeps going through the other exams after a definitive refusal', async () => {
    const api = createMockApi({
      domainStorage: { examPreferences: prefsFor(...SUBJECTS) },
      examRush: true,
    })
    setApi(api)
    const clicks = scriptServer({
      BMEVIAUAC15: [{ status: 500, toast: 'A vizsga létszáma betelt.' }],
      BMEVIMIAC22: [{ status: 200 }],
    })

    const run = autoEnrollSaved({ retryUntil: Date.now() + 90_000 })
    await vi.advanceTimersByTimeAsync(20_000)
    await run

    expect(clicks).toEqual(['BMEVIAUAC15', 'BMEVIMIAC22'])
    expect(api.statusPanel.addMessage).toHaveBeenCalledWith(
      'warn',
      'Exam Rush finished: 1 submitted, 1 failed.',
    )
  })

  it('does not retry a definitive rejection', async () => {
    const api = createMockApi({
      domainStorage: { examPreferences: prefsFor('BMEVIAUAC15') },
      examRush: true,
    })
    setApi(api)
    const clicks = scriptServer({
      BMEVIAUAC15: [{ status: 500, toast: 'A vizsga létszáma betelt.' }],
      BMEVIMIAC22: [],
    })

    const run = autoEnrollSaved({ retryUntil: Date.now() + 90_000 })
    await vi.advanceTimersByTimeAsync(20_000)
    await run

    expect(clicks).toEqual(['BMEVIAUAC15'])
    expect(api.statusPanel.addMessage).toHaveBeenCalledWith(
      'warn',
      'BMEVIAUAC15: Sikertelen A vizsga létszáma betelt.',
    )
  })

  it('ignores a stale definitive toast left in the tray by an earlier attempt', async () => {
    pushNotification('A vizsga létszáma betelt.')
    const api = createMockApi({
      domainStorage: { examPreferences: prefsFor('BMEVIAUAC15') },
      examRush: true,
    })
    setApi(api)
    const clicks = scriptServer({
      BMEVIAUAC15: [{ status: 500, toast: NOT_OPEN }, { status: 200 }],
      BMEVIMIAC22: [],
    })

    const run = autoEnrollSaved({ retryUntil: Date.now() + 90_000 })
    await vi.advanceTimersByTimeAsync(20_000)
    await run

    expect(clicks).toEqual(['BMEVIAUAC15', 'BMEVIAUAC15'])
  })

  it('caps the number of requests per exam for exam-specific refusals', async () => {
    const api = createMockApi({
      domainStorage: { examPreferences: prefsFor('BMEVIAUAC15') },
      examRush: true,
    })
    setApi(api)
    const clicks = scriptServer({
      BMEVIAUAC15: Array.from({ length: 50 }, () => ({ status: 503 })),
      BMEVIMIAC22: [],
    })

    const run = autoEnrollSaved({ retryUntil: Date.now() + 10 * 60_000 })
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    await run

    expect(clicks).toHaveLength(8)
  })

  it('does not count not-open responses against the per-exam retry cap', async () => {
    const api = createMockApi({
      domainStorage: { examPreferences: prefsFor('BMEVIAUAC15') },
      examRush: true,
    })
    setApi(api)
    const clicks = scriptServer({
      BMEVIAUAC15: [
        ...Array.from({ length: 7 }, () => ({ status: 503 })),
        { status: 500, toast: NOT_OPEN },
        { status: 200 },
      ],
      BMEVIMIAC22: [],
    })

    const run = autoEnrollSaved({ retryUntil: Date.now() + 10 * 60_000 })
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    await run

    // 7 transient failures + 1 free not-open + 8th (winning) attempt = 9 clicks.
    expect(clicks).toHaveLength(9)
    expect(api.statusPanel.addMessage).toHaveBeenCalledWith(
      'info',
      'Exam Rush submitted 1 saved exam.',
    )
  })

  it('keeps probing a closed window without dropping the first exam', async () => {
    const api = createMockApi({
      domainStorage: { examPreferences: prefsFor(...SUBJECTS) },
      examRush: true,
    })
    setApi(api)
    const clicks = scriptServer({
      BMEVIAUAC15: [
        ...Array.from({ length: 10 }, () => ({ status: 500, toast: NOT_OPEN })),
        { status: 200 },
      ],
      BMEVIMIAC22: [{ status: 200 }],
    })

    const run = autoEnrollSaved({ retryUntil: Date.now() + 90_000 })
    await vi.advanceTimersByTimeAsync(120_000)
    await run

    expect(clicks.filter((code) => code === 'BMEVIMIAC22')).toHaveLength(1)
    expect(clicks).toHaveLength(12)
    expect(api.statusPanel.addMessage).toHaveBeenCalledWith(
      'info',
      'Exam Rush submitted 2 saved exams.',
    )
  })

  it('stops retrying when the window closes', async () => {
    const api = createMockApi({
      domainStorage: { examPreferences: prefsFor('BMEVIAUAC15') },
      examRush: true,
    })
    setApi(api)
    const clicks = scriptServer({
      BMEVIAUAC15: Array.from({ length: 50 }, () => ({ status: 500, toast: NOT_OPEN })),
      BMEVIMIAC22: [],
    })

    const run = autoEnrollSaved({ retryUntil: Date.now() + 5_000 })
    await vi.advanceTimersByTimeAsync(60_000)
    await run

    expect(clicks.length).toBeGreaterThan(1)
    expect(clicks.length).toBeLessThan(5)
  })

  it('tries each exam once on a manual run without claiming Exam Rush turned off', async () => {
    const api = createMockApi({
      domainStorage: { examPreferences: prefsFor('BMEVIAUAC15') },
      examRush: false,
    })
    setApi(api)
    const clicks = scriptServer({
      BMEVIAUAC15: [{ status: 500, toast: NOT_OPEN }, { status: 200 }],
      BMEVIMIAC22: [],
    })

    const run = autoEnrollSaved()
    await vi.advanceTimersByTimeAsync(20_000)
    await run

    expect(clicks).toEqual(['BMEVIAUAC15'])
    expect(api.statusPanel.setExamRushMode).not.toHaveBeenCalled()
    expect(api.statusPanel.addMessage).not.toHaveBeenCalledWith(
      'info',
      'Exam Rush started and turned itself off.',
    )
  })
})
