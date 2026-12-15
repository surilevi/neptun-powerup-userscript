// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ModuleApi } from '../../src/types/modules'
import type { PlannedSubject } from '../../src/modules/course-store/planner-api'
import { createMockApi } from '../helpers/mock-api'

/**
 * Regressions found by the live Course Rush smoke test on Neptun 2026.3.6
 * (2026-12-15), where a run that Neptun's own confirmation popup stopped was
 * reported as "1 enrolled".
 */

const plannerApi = vi.hoisted(() => ({
  fetchPlannedSubjects: vi.fn(),
  fetchWarningModalStates: vi.fn(),
}))

vi.mock('../../src/modules/course-store/planner-api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/modules/course-store/planner-api')>()),
  fetchPlannedSubjects: plannerApi.fetchPlannedSubjects,
  fetchWarningModalStates: plannerApi.fetchWarningModalStates,
}))

const { enrollPlannedCourses } = await import('../../src/modules/course-store/planner-enroll')
const { extractSubjectCode } = await import('../../src/modules/course-store/dom')
const { setApi } = await import('../../src/modules/course-store/state')
const { isElementAvailable } = await import('../../src/utils/element-availability')

function planned(code: string, isRegistered = false): PlannedSubject {
  return {
    code,
    title: code,
    scheduledCourseIds: ['course-1'],
    isRegistered,
    isWaiting: false,
    isInProgress: false,
    isCompleted: false,
    uiDisplayStateType: 0,
  }
}

/** The 2026.3.6 header: code in its own span, the planner count badge right after it. */
function plannerFixture(): string {
  return `
    <button class="timetable-planner__toggle-button" aria-label="Close timetable planner">
      Timetable planner
    </button>
    <neptun-timetable-planner>
      <neptun-timetable-planner-list-view>
        <neptun-subject-list-item>
          <mat-expansion-panel class="mat-expanded">
            <mat-expansion-panel-header><div class="subject-container__informations-item"><span class="cdk-visually-hidden">Tárgykód:</span><span>BMEVIHVAS00</span></div><span class="badge">1</span></mat-expansion-panel-header>
            <div class="course-list-item-container course-list-item-container--selected">
              <mat-checkbox>
                <label><input type="checkbox" checked><span class="mdc-label">G</span></label>
              </mat-checkbox>
            </div>
            <button class="enroll">Tárgy felvétele</button>
          </mat-expansion-panel>
        </neptun-subject-list-item>
      </neptun-timetable-planner-list-view>
    </neptun-timetable-planner>
  `
}

/** Neptun's real popup placement: inside Angular CDK's click-through overlay layers. */
function openCdkConfirmationDialog(): void {
  document.body.insertAdjacentHTML(
    'beforeend',
    `<div class="cdk-overlay-container" style="pointer-events: none">
      <div class="cdk-global-overlay-wrapper" style="pointer-events: none">
        <div class="cdk-overlay-pane" style="pointer-events: auto">
          <div role="dialog" style="pointer-events: auto">
            <h2>Tárgyfelvétel megerősítése</h2>
            <p>Egyszerre csak egy tárgyfelvételi folyamat indítható el.</p>
            <button>Mégse</button><button>Megerősítés</button>
          </div>
        </div>
      </div>
    </div>`,
  )
}

describe('Course Rush on Neptun 2026.3.6', () => {
  let api: ModuleApi

  beforeEach(() => {
    vi.useFakeTimers()
    document.body.innerHTML = plannerFixture()
    sessionStorage.setItem('access_token', 'test-token')
    plannerApi.fetchWarningModalStates.mockResolvedValue({
      scheduledCoursesInTimetableSuppressed: true,
      oneSubjectCanBeTakenSuppressed: true,
    })
    vi.spyOn(performance, 'getEntriesByType').mockReturnValue([] as PerformanceEntryList)
    api = createMockApi()
    setApi(api)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    plannerApi.fetchPlannedSubjects.mockReset()
    plannerApi.fetchWarningModalStates.mockReset()
    setApi(null)
    sessionStorage.clear()
    document.body.innerHTML = ''
  })

  async function runEnroll() {
    const promise = enrollPlannedCourses()
    await vi.advanceTimersByTimeAsync(60_000)
    return promise
  }

  it('reads the subject code without the planner count badge glued to it', () => {
    const panel = document.querySelector('mat-expansion-panel')!
    expect(panel.textContent).toContain('BMEVIHVAS001')
    expect(extractSubjectCode(panel)).toBe('BMEVIHVAS00')
  })

  it('sees a dialog inside the click-through CDK overlay layers', () => {
    openCdkConfirmationDialog()
    expect(isElementAvailable(document.querySelector<HTMLElement>('[role="dialog"]')!)).toBe(true)
  })

  it('still treats an element that is itself click-through as unavailable', () => {
    document.body.insertAdjacentHTML(
      'beforeend',
      '<button id="inert-button" style="pointer-events: none">x</button>',
    )
    expect(isElementAvailable(document.querySelector<HTMLElement>('#inert-button')!)).toBe(false)
  })

  it('stops at once when Neptun opens its confirmation popup in the overlay', async () => {
    plannerApi.fetchPlannedSubjects.mockResolvedValue({
      ok: true,
      failure: null,
      status: 200,
      subjects: [planned('BMEVIHVAS00')],
    })
    document.querySelector('.enroll')!.addEventListener('click', openCdkConfirmationDialog)

    const result = await runEnroll()

    expect(result).toMatchObject({ attempted: 1, enrolled: 0, aborted: true })
    expect(result.errors).toContain(
      'BMEVIHVAS00: Neptun registration confirmation popup is enabled',
    )
  })

  it('never reports a subject as enrolled when the planner list never knew its code', async () => {
    // The API knows the subject under a different code than the page shows, and
    // the click produces neither a request nor a dialog: Neptun's answer is unknown.
    plannerApi.fetchPlannedSubjects.mockResolvedValue({
      ok: true,
      failure: null,
      status: 200,
      subjects: [planned('BMEVIHVAS99')],
    })

    const result = await runEnroll()

    expect(result.enrolled).toBe(0)
    expect(result.unconfirmed).toBe(1)
  })

  it('still reports enrolled when a subject the list held disappears from it', async () => {
    plannerApi.fetchPlannedSubjects
      .mockResolvedValueOnce({
        ok: true,
        failure: null,
        status: 200,
        subjects: [planned('BMEVIHVAS00')],
      })
      .mockResolvedValue({ ok: true, failure: null, status: 200, subjects: [] })

    const result = await runEnroll()

    expect(result.enrolled).toBe(1)
    expect(result.unconfirmed).toBe(0)
  })
})
