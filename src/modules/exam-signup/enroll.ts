import { delay } from '../../utils/async'
import {
  getApi,
  getIsDisposed,
  getIsEnrollmentInProgress,
  setIsEnrollmentInProgress,
} from './state'
import {
  buildTableSubjectCodeMap,
  getExamRows,
  getRowSubjectCode,
  getSubjectCode,
  parseExamRow,
} from './dom'
import { loadPreferences } from './storage'
import type { ExamPreferences, ExamRowInfo } from './state'
import { waitForRequestComplete } from '../../utils/xhr'
import { SESSION_STORAGE_KEYS } from '../../types/neptun-api'
import { addedMarker, newNotificationText, readNotificationState } from '../../utils/notifications'
import { EXAM_RUSH_TIMING } from './schedule'
import { button, el } from '../../ui/dom'

interface SavedExamTarget {
  subjectCode: string
  pref: ExamPreferences[string]
}

/**
 * - `submitted`: Neptun accepted the sign-up (2xx) or the row now shows it as taken.
 * - `rejected`: Neptun said no for a reason that will not change by retrying.
 * - `retryable`: no definitive reason; worth another try while the rush window lasts.
 * - `stopped`: the page or module went away mid-attempt.
 */
type AttemptOutcome = 'submitted' | 'rejected' | 'retryable' | 'stopped'

interface EnrollmentAttemptResult {
  outcome: AttemptOutcome
  reason?: string
  /**
   * Neptun said registration is not open. That answer holds for every exam, so
   * the rest of the round is skipped instead of collecting the same refusal.
   */
  notOpen?: boolean
}

export interface AutoEnrollOptions {
  /**
   * Epoch ms until which a target without a definitive rejection is retried.
   * Only a timed Exam Rush sets this; a manual run tries each target once.
   */
  retryUntil?: number
}

/**
 * Reasons that a later retry cannot fix. Everything else seen right after the
 * window opens — "no registration period yet", generic errors, overload — is
 * treated as transient while the retry window lasts.
 *
 * Normalized: lower case, no diacritics.
 */
const DEFINITIVE_REJECTION_MARKERS = [
  'betelt',
  'megtelt',
  'nincs szabad hely',
  'letszam',
  'limit',
  'mar jelentkez',
  'mar fel',
  'mar van',
  'already',
  'feltetel',
  'requirement',
  'utkoz',
  'conflict',
  'tartozas',
  'nem teljesit',
] as const

/** Logged for diagnosis only; the retry decision does not depend on matching these. */
const NOT_OPEN_MARKERS = ['idoszak', 'nem kezdodott', 'meg nem', 'not started', 'period'] as const

const TRANSIENT_STATUSES = new Set([408, 425, 429, 502, 503, 504])

const EXAM_TABLE_WAIT_POLL_MS = 300
const SAVED_TARGET_WAIT_MS = 15_000
const SAVED_TARGET_POLL_MS = 300

function isCurrentEnrollmentRun(apiRef: ReturnType<typeof getApi>): boolean {
  return !getIsDisposed() && getApi() === apiRef
}

function resolveCurrentTargetInfo(target: SavedExamTarget): ExamRowInfo | null {
  const tableSubjectCodes = buildTableSubjectCodeMap()

  for (const row of getExamRows()) {
    const subjectCode = getRowSubjectCode(row, tableSubjectCodes)
    if (subjectCode !== target.subjectCode) continue

    const info = parseExamRow(row)
    if (info.date !== target.pref.date) continue

    return info
  }

  return null
}

function findSavedExamTargets(prefs: ExamPreferences): SavedExamTarget[] {
  const targets: SavedExamTarget[] = []
  const seen = new Set<string>()
  const tableSubjectCodes = buildTableSubjectCodeMap()

  for (const row of getExamRows()) {
    const subjectCode = getRowSubjectCode(row, tableSubjectCodes)
    if (!subjectCode || seen.has(subjectCode)) continue

    const pref = prefs[subjectCode]
    if (!pref) continue

    if (parseExamRow(row).date !== pref.date) continue

    seen.add(subjectCode)
    targets.push({ subjectCode, pref })
  }

  return targets
}

async function waitForSavedExamTargets(
  prefs: ExamPreferences,
  timeoutMs: number = SAVED_TARGET_WAIT_MS,
): Promise<SavedExamTarget[]> {
  const api = getApi()
  const start = Date.now()
  let pollCount = 0

  while (Date.now() - start < timeoutMs) {
    if (getIsDisposed()) return []

    const targets = findSavedExamTargets(prefs)
    if (targets.length > 0) {
      api?.logger.info(
        `[exam-enroll-debug] waitForSavedExamTargets: found ${targets.length} target(s) after ${pollCount} polls (${Date.now() - start}ms)`,
      )
      return targets
    }

    pollCount++
    await delay(SAVED_TARGET_POLL_MS)
  }

  const targets = findSavedExamTargets(prefs)
  if (targets.length > 0) {
    api?.logger.info(
      `[exam-enroll-debug] waitForSavedExamTargets: found ${targets.length} target(s) on final check (${Date.now() - start}ms)`,
    )
    return targets
  }

  api?.logger.info(
    `[exam-enroll-debug] waitForSavedExamTargets: no saved targets after ${pollCount} polls (${timeoutMs}ms)`,
  )
  return []
}

function hasSessionToken(): boolean {
  const api = getApi()

  try {
    const token = sessionStorage.getItem(SESSION_STORAGE_KEYS.accessToken)
    if (!token) {
      api?.logger.warn('no access_token in sessionStorage - session may have expired')
      api?.statusPanel.addMessage('error', 'Session expired. Log in again before enrolling.')
      return false
    }
  } catch (err) {
    api?.logger.warn('cannot check sessionStorage for access_token:', err)
  }

  return true
}

async function submitEnrollmentTarget(target: SavedExamTarget): Promise<EnrollmentAttemptResult> {
  const api = getApi()
  const { subjectCode, pref } = target
  const info = resolveCurrentTargetInfo(target)

  if (!info) {
    api?.logger.warn(
      `[exam-enroll-debug] submitEnrollmentTarget: live row not found for ${subjectCode} ${pref.date}`,
    )
    api?.statusPanel.addMessage('warn', `${subjectCode}: saved exam row is not visible.`)
    // Angular re-renders a row after any sign-up; a missing row is worth a second look.
    return { outcome: 'retryable', reason: 'row not visible' }
  }

  if (info.registrationState === 'registered') {
    api?.logger.info(
      `[exam-enroll-debug] submitEnrollmentTarget: ${subjectCode} ${pref.date} already registered`,
    )
    api?.statusPanel.addMessage('info', `${subjectCode}: already registered for ${pref.date}.`)
    return { outcome: 'submitted', reason: 'already registered' }
  }

  if (!info.felvetelBtn) {
    api?.logger.warn(
      `[exam-enroll-debug] submitEnrollmentTarget: button not found for ${subjectCode} ${pref.date}`,
    )
    api?.statusPanel.addMessage('warn', `${subjectCode}: enrollment button is missing.`)
    return { outcome: 'rejected', reason: 'button missing' }
  }

  if (!info.felvetelBtn.isConnected) {
    api?.logger.warn(
      `[exam-enroll-debug] submitEnrollmentTarget: button became detached for ${subjectCode} ${pref.date}`,
    )
    api?.statusPanel.addMessage('warn', `${subjectCode}: enrollment button changed before click.`)
    return { outcome: 'retryable', reason: 'button detached' }
  }

  if (info.felvetelBtn.disabled || info.felvetelBtn.hasAttribute('disabled')) {
    api?.logger.info(
      `[exam-enroll-debug] submitEnrollmentTarget: button disabled for ${subjectCode}`,
    )
    api?.statusPanel.addMessage('warn', `${subjectCode}: registration button is disabled.`)
    return { outcome: 'retryable', reason: 'button disabled' }
  }

  const capacityMatch = /(\d+)\s*\/\s*(\d+)/.exec(info.capacity)
  if (capacityMatch) {
    const current = parseInt(capacityMatch[1], 10)
    const limit = parseInt(capacityMatch[2], 10)
    api?.logger.info(
      `[exam-enroll-debug] submitEnrollmentTarget: ${subjectCode} capacity ${current}/${limit}`,
    )
    if (current >= limit) {
      api?.statusPanel.addMessage(
        'warn',
        `${subjectCode}: saved exam is full (${current}/${limit}).`,
      )
      return { outcome: 'rejected', reason: 'full' }
    }
  }

  api?.logger.info(
    `[exam-enroll-debug] submitEnrollmentTarget: clicking Felvétel for ${subjectCode} ${pref.date}`,
  )
  api?.statusPanel.addMessage('info', `Auto-enrolling ${subjectCode}: ${pref.date}...`)
  api?.statusPanel.expand()

  const notificationsBeforeClick = readNotificationState()
  const requestStartedAt = performance.now()
  const requestPromise = waitForRequestComplete(
    'ExamRegistration/SignUpForExam',
    30_000,
    requestStartedAt,
  )

  info.felvetelBtn.click()

  const requestResult = await requestPromise

  if (!isCurrentEnrollmentRun(api)) {
    return { outcome: 'stopped' }
  }

  if (!requestResult.completed) {
    api?.logger.warn(
      `[exam-enroll-debug] submitEnrollmentTarget: no server response for ${subjectCode}`,
    )
    // A lost response may still have registered; the next round re-reads the row
    // first, and a duplicate sign-up is refused by Neptun as already registered.
    api?.statusPanel.addMessage(
      'warn',
      `${subjectCode}: no server response after clicking Felvétel.`,
    )
    return { outcome: 'retryable', reason: 'no response' }
  }

  if (requestResult.status !== null && requestResult.status >= 400) {
    const classification = await classifyFailedAttempt(
      requestResult.status,
      notificationsBeforeClick,
      api,
    )
    if (!isCurrentEnrollmentRun(api)) {
      return { outcome: 'stopped' }
    }
    api?.logger.warn(
      `[exam-enroll-debug] submitEnrollmentTarget: ${subjectCode} status=${requestResult.status} -> ${classification.outcome}${classification.notOpen ? ' (not open yet)' : ''}`,
    )
    api?.statusPanel.addMessage(
      'warn',
      classification.text
        ? `${subjectCode}: ${classification.text}`
        : `${subjectCode}: server returned ${requestResult.status}.`,
    )
    return {
      outcome: classification.outcome,
      reason: classification.text ?? undefined,
      notOpen: classification.notOpen,
    }
  }

  api?.statusPanel.addMessage('info', `Enrollment submitted for ${subjectCode}: ${pref.date}.`)
  return { outcome: 'submitted' }
}

interface FailureClassification {
  outcome: 'rejected' | 'retryable'
  notOpen: boolean
  text: string | null
}

/**
 * Decide whether a failed sign-up is worth repeating.
 *
 * Neptun answers business-rule refusals with 5xx too, so the status alone says
 * little; the toast it renders afterwards says why. The tray keeps old toasts,
 * so only markers this attempt *added* count as evidence.
 */
async function classifyFailedAttempt(
  status: number,
  notificationsBeforeClick: string,
  apiRef: ReturnType<typeof getApi>,
): Promise<FailureClassification> {
  const deadline = Date.now() + EXAM_RUSH_TIMING.notificationSettleMs
  let current = readNotificationState()

  while (
    current === notificationsBeforeClick &&
    Date.now() < deadline &&
    isCurrentEnrollmentRun(apiRef)
  ) {
    await delay(EXAM_RUSH_TIMING.notificationPollMs)
    current = readNotificationState()
  }

  const text = newNotificationText(notificationsBeforeClick, current)
  const notOpen = addedMarker(notificationsBeforeClick, current, NOT_OPEN_MARKERS)

  const definitive = addedMarker(notificationsBeforeClick, current, DEFINITIVE_REJECTION_MARKERS)

  // A transient status or a "not open yet" reason outranks any definitive-looking
  // word in the same toast. Otherwise an explained refusal that matched nothing
  // known is, right after opening, more likely the opening race than a
  // permanent rule — the caller only retries inside a rush window anyway.
  if (definitive && !notOpen && !TRANSIENT_STATUSES.has(status)) {
    return { outcome: 'rejected', notOpen, text }
  }
  return { outcome: 'retryable', notOpen, text }
}

export async function autoEnrollSaved(options: AutoEnrollOptions = {}): Promise<void> {
  const api = getApi()
  if (getIsEnrollmentInProgress()) {
    api?.logger.warn('[exam-enroll-debug] autoEnrollSaved: enrollment already in progress')
    return
  }

  if (!hasSessionToken()) return

  setIsEnrollmentInProgress(true)

  try {
    const prefs = await loadPreferences()

    if (Object.keys(prefs).length === 0) {
      api?.logger.info('[exam-enroll-debug] autoEnrollSaved: no saved preferences found')
      api?.statusPanel.addMessage('info', 'No saved exam dates found.')
      return
    }

    const pageSubjectCode = getSubjectCode()
    let targets = findSavedExamTargets(prefs)
    api?.logger.info(
      `[exam-enroll-debug] autoEnrollSaved: found ${targets.length} saved targets on the current page`,
    )

    const mayStillRenderSavedTarget =
      Object.keys(prefs).length > 0 && (pageSubjectCode === null || Boolean(prefs[pageSubjectCode]))

    if (targets.length === 0 && mayStillRenderSavedTarget) {
      api?.statusPanel.addMessage('info', 'Waiting for saved exam rows to finish loading...')
      targets = await waitForSavedExamTargets(prefs)
      if (!isCurrentEnrollmentRun(api)) return
    }

    if (targets.length === 0) {
      if (pageSubjectCode && prefs[pageSubjectCode]) {
        api?.logger.warn(
          `[exam-enroll-debug] autoEnrollSaved: saved exam date "${prefs[pageSubjectCode].date}" not found on current page`,
        )
        api?.statusPanel.addMessage(
          'warn',
          `Saved exam date "${prefs[pageSubjectCode].date}" not found on this page.`,
        )
      } else {
        api?.logger.info(
          '[exam-enroll-debug] autoEnrollSaved: no saved exam targets visible on this page',
        )
        api?.statusPanel.addMessage('info', 'No saved exam dates are visible on this page.')
      }
      showRetryButton()
      return
    }

    api?.statusPanel.addMessage(
      'info',
      `Exam Rush: ${targets.length} saved target${targets.length === 1 ? '' : 's'} visible.`,
    )
    // Disarm durably *before* acting, so a reload mid-run cannot start a second rush.
    if (api?.statusPanel.getExamRushMode()) {
      await api.statusPanel.setExamRushMode(false)
      api.statusPanel.addMessage('info', 'Exam Rush started and turned itself off.')
    }

    const summary = await runEnrollmentRounds(targets, api, options.retryUntil ?? null)
    if (!isCurrentEnrollmentRun(api)) {
      return
    }

    const { submittedCount, failedCount, stoppedEarly } = summary
    if (submittedCount === 0 && failedCount === 0) {
      api?.statusPanel.addMessage('warn', 'Exam Rush did not submit any visible saved exams.')
      showRetryButton()
    } else if (stoppedEarly) {
      api?.statusPanel.addMessage(
        'warn',
        `Exam Rush stopped early: ${submittedCount} submitted, ${failedCount} failed.`,
      )
    } else if (failedCount > 0) {
      api?.statusPanel.addMessage(
        'warn',
        `Exam Rush finished: ${submittedCount} submitted, ${failedCount} failed.`,
      )
      showRetryButton()
    } else {
      api?.statusPanel.addMessage(
        'info',
        `Exam Rush submitted ${submittedCount} saved exam${submittedCount === 1 ? '' : 's'}.`,
      )
    }
  } finally {
    setIsEnrollmentInProgress(false)
  }
}

interface RoundsSummary {
  submittedCount: number
  failedCount: number
  stoppedEarly: boolean
}

/**
 * Try every target once, then — only while `retryUntil` lasts — try the ones
 * that failed without a definitive reason again, round by round.
 *
 * Rounds rather than per-target loops: while the window is still closed it is
 * closed for every exam, so one target must not burn the window for the rest.
 * Each target gets at most `maxAttemptsPerTarget` requests in total.
 */
async function runEnrollmentRounds(
  targets: SavedExamTarget[],
  apiRef: ReturnType<typeof getApi>,
  retryUntil: number | null,
): Promise<RoundsSummary> {
  const attempts = new Map<SavedExamTarget, number>()
  let pending = [...targets]
  let submittedCount = 0
  let failedCount = 0
  let round = 0

  while (pending.length > 0) {
    const retryLater: SavedExamTarget[] = []

    for (const [index, target] of pending.entries()) {
      if (!isCurrentEnrollmentRun(apiRef)) {
        return { submittedCount, failedCount, stoppedEarly: true }
      }

      const result = await submitEnrollmentTarget(target)

      if (result.outcome === 'stopped') {
        return { submittedCount, failedCount, stoppedEarly: true }
      }

      if (!result.notOpen) {
        // "Not open yet" says nothing about this exam, so it does not use up the
        // exam's own tries; the retry window alone bounds how long that lasts.
        attempts.set(target, (attempts.get(target) ?? 0) + 1)
      }

      const mayRetry =
        result.outcome === 'retryable' &&
        retryUntil !== null &&
        Date.now() < retryUntil &&
        (attempts.get(target) ?? 0) < EXAM_RUSH_TIMING.maxAttemptsPerTarget

      if (result.outcome === 'submitted') {
        submittedCount++
      } else if (mayRetry) {
        retryLater.push(target)
        if (result.notOpen) {
          // Closed for one exam means closed for all: carry the rest over untried.
          const untried = pending.slice(index + 1)
          retryLater.push(...untried)
          if (untried.length > 0) {
            apiRef?.logger.info(
              `[exam-enroll-debug] not open yet; ${untried.length} target(s) carried over untried`,
            )
          }
          break
        }
      } else {
        failedCount++
      }
      await delay(EXAM_RUSH_TIMING.betweenTargetsMs)
    }

    if (retryLater.length === 0) break

    const delays = EXAM_RUSH_TIMING.retryRoundDelaysMs
    const wait = delays[Math.min(round, delays.length - 1)]
    round++
    if (retryUntil === null || Date.now() + wait >= retryUntil) {
      failedCount += retryLater.length
      break
    }

    apiRef?.logger.info(
      `[exam-enroll-debug] retry round ${round}: ${retryLater.length} target(s) in ${wait}ms`,
    )
    apiRef?.statusPanel.addMessage(
      'info',
      `Retrying ${retryLater.length} exam${retryLater.length === 1 ? '' : 's'} in ${(wait / 1000).toFixed(1)}s...`,
    )
    await delay(wait)
    pending = retryLater
  }

  return { submittedCount, failedCount, stoppedEarly: false }
}

export function showRetryButton(): void {
  const api = getApi()
  if (!api) return
  document.querySelector('.npu-exam-retry')?.remove()

  const host = el('div', { class: 'npu npu-floating npu-exam-retry' })
  host.appendChild(
    button('Retry Enrollment', {
      variant: 'warning',
      class: 'npu-exam-retry-btn',
      onClick: () => {
        host.remove()
        autoEnrollSaved().catch((err) => api?.logger.error('retry auto-enroll failed:', err))
      },
    }),
  )
  document.body.appendChild(host)
}

export async function waitForExamTable(timeoutMs: number): Promise<boolean> {
  const api = getApi()
  const start = Date.now()
  let pollCount = 0
  let observer: MutationObserver | null = null
  let mutationCount = 0

  function hasRows(): boolean {
    return getExamRows().length > 0
  }

  api?.logger.info(`[exam-enroll-debug] waitForExamTable: starting poll, timeout=${timeoutMs}ms`)

  const observerTarget = document.querySelector('main') ?? document.body ?? document.documentElement
  if (observerTarget) {
    try {
      observer = new MutationObserver((mutations) => {
        mutationCount += mutations.length
      })
      observer.observe(observerTarget, { childList: true, subtree: true })
    } catch (err) {
      api?.logger.warn('[exam-enroll-debug] waitForExamTable: failed to observe DOM changes', err)
    }
  }

  while (Date.now() - start < timeoutMs) {
    if (hasRows()) {
      const rowCount = getExamRows().length
      observer?.disconnect()
      api?.logger.info(
        `[exam-enroll-debug] waitForExamTable: found ${rowCount} rows after ${pollCount} polls (${Date.now() - start}ms, mutations=${mutationCount})`,
      )
      return true
    }
    pollCount++
    await delay(EXAM_TABLE_WAIT_POLL_MS)
  }

  if (hasRows()) {
    const rowCount = getExamRows().length
    observer?.disconnect()
    api?.logger.info(
      `[exam-enroll-debug] waitForExamTable: found ${rowCount} rows on final check (${Date.now() - start}ms, mutations=${mutationCount})`,
    )
    return true
  }

  observer?.disconnect()
  api?.logger.warn(
    `[exam-enroll-debug] waitForExamTable: timed out after ${pollCount} polls (${timeoutMs}ms, mutations=${mutationCount})`,
  )
  return false
}
