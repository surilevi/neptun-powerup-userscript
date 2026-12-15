import { delay } from '../../utils/async'
import { button, card, clearChildren, el, footnote, setDot, type DotState } from '../../ui/dom'
import { autoEnrollSaved } from './enroll'
import { getApi, getIsDisposed } from './state'
import { loadPreferences } from './storage'
import {
  EXAM_RUSH_TIMING,
  applicableClockOffset,
  computeFireAt,
  formatOpensAt,
  formatRemaining,
  loadOpensAt,
  measureServerClockOffset,
  parseDateTimeLocalValue,
  saveOpensAt,
  suggestOpensAt,
  toDateTimeLocalValue,
  waitUntil,
  type ClockEstimate,
} from './schedule'

export type RushAction = 'off' | 'wait' | 'fire-with-retries' | 'fire-now' | 'idle-after-fire'

export interface RushDecisionInput {
  rushOn: boolean
  opensAt: number | null
  fireAt: number | null
  now: number
  alreadyFired: boolean
  /** Only the first evaluation after page load may run an untimed rush. */
  allowUntimedFire: boolean
}

/**
 * What an armed Exam Rush should do right now. Pure, so rush-day behaviour can be
 * tested without a browser.
 *
 * Without a future opening time the rush keeps its original meaning — run once
 * when the exam page loads. With one, it waits on the page and fires at that
 * moment, then retries undefinitive rejections for a bounded window.
 */
export function decideRushAction(input: RushDecisionInput): RushAction {
  const { rushOn, opensAt, fireAt, now, alreadyFired, allowUntimedFire } = input
  if (!rushOn) return 'off'
  if (alreadyFired) return 'idle-after-fire'

  if (opensAt !== null && fireAt !== null) {
    if (now < fireAt) return 'wait'
    if (now < opensAt + EXAM_RUSH_TIMING.notOpenRetryWindowMs) return 'fire-with-retries'
  }

  return allowUntimedFire ? 'fire-now' : 'idle-after-fire'
}

let opensAt: number | null = null
let clockEstimate: ClockEstimate | null = null
let clockMeasureSeq = 0
let lastOffsetMeasuredAt = 0
let finalOffsetMeasured = false
let fired = false
let firedAtText: string | null = null
let allowUntimedFire = false
let supervisor: ReturnType<typeof setInterval> | null = null
let preciseWaitFor: number | null = null
let generation = 0
let statusEl: HTMLElement | null = null
let statusDot: HTMLElement | null = null
let savedTargetCount = 0
let untimedSettleMs = 0

const OFFSET_REMEASURE_MS = 10 * 60_000
const FINAL_OFFSET_LEAD_MS = 90_000

function isRushOn(): boolean {
  return getApi()?.statusPanel.getExamRushMode() ?? false
}

function currentFireAt(): number | null {
  return opensAt === null ? null : computeFireAt(opensAt, applicableClockOffset(clockEstimate))
}

function describeOffset(): string {
  if (!clockEstimate) return 'measuring server clock'
  const applied = computeFireAt(0, applicableClockOffset(clockEstimate)) !== computeFireAt(0, null)
  if (!applied) return 'clock matches Neptun within ~1 s'
  const seconds = (Math.abs(clockEstimate.offsetMs) / 1000).toFixed(1)
  return `your clock is ${seconds} s ${clockEstimate.offsetMs > 0 ? 'behind' : 'ahead of'} Neptun (corrected)`
}

interface StatusView {
  text: string
  detail?: string
  state: DotState
}

function describeStatus(action: RushAction, now: number): StatusView {
  switch (action) {
    case 'wait': {
      const fireAt = currentFireAt() ?? now
      const exams = `${savedTargetCount} saved exam${savedTargetCount === 1 ? '' : 's'}`
      const view: StatusView = {
        text: `Armed for ${formatOpensAt(opensAt!)}`,
        detail: `Fires in ${formatRemaining(fireAt - now)} · ${exams} · ${describeOffset()}`,
        state: 'ok',
      }
      if (document.hidden) {
        view.detail =
          'Tab is in the background: keep it visible so Chrome does not delay the timer.'
        view.state = 'warn'
      }
      return view
    }
    case 'fire-with-retries':
    case 'fire-now':
      return { text: 'Exam Rush running…', state: 'warn' }
    case 'idle-after-fire':
      return firedAtText
        ? { text: `Exam Rush ran at ${firedAtText}`, detail: 'See Activity below.', state: 'idle' }
        : { text: 'Exam Rush is on', detail: 'It runs when this page loads.', state: 'idle' }
    default:
      return {
        text: 'Not armed',
        detail:
          opensAt !== null && opensAt > now
            ? `Opening time set to ${formatOpensAt(opensAt)}.`
            : undefined,
        state: 'idle',
      }
  }
}

function renderStatus(action: RushAction, now: number): void {
  if (!statusEl || !statusDot) return
  const { text, detail, state } = describeStatus(action, now)
  clearChildren(statusEl)
  statusEl.append(el('div', { text }), detail ? footnote(detail) : '')
  setDot(statusDot, state)
}

async function refreshOffsetIfDue(now: number): Promise<void> {
  const fireAt = currentFireAt()
  const finalApproach = fireAt !== null && fireAt - now < FINAL_OFFSET_LEAD_MS
  if (finalApproach && !finalOffsetMeasured) {
    finalOffsetMeasured = true
  } else if (now - lastOffsetMeasuredAt < OFFSET_REMEASURE_MS) {
    return
  }
  lastOffsetMeasuredAt = now
  const measureSeq = ++clockMeasureSeq
  const measured = await measureServerClockOffset()
  if (measured !== null && measureSeq === clockMeasureSeq && !getIsDisposed()) {
    clockEstimate = measured
    getApi()?.logger.info(
      `[exam-rush-timer] server clock offset ${Math.round(measured.offsetMs)}ms ±${Math.round(measured.uncertaintyMs)}ms`,
    )
  }
}

function fire(retryUntil: number | undefined): void {
  const api = getApi()
  fired = true
  generation++
  const at = new Date()
  firedAtText = `${at.toLocaleTimeString('hu-HU')}.${String(at.getMilliseconds()).padStart(3, '0')}`
  api?.logger.info(
    `[exam-rush-timer] firing at ${at.toISOString()} (retry until ${retryUntil ? new Date(retryUntil).toISOString() : 'none'})`,
  )
  api?.statusPanel.addMessage('info', `Exam Rush firing (${firedAtText}).`)
  api?.statusPanel.expand()
  autoEnrollSaved(retryUntil === undefined ? {} : { retryUntil })
    .catch((err) => api?.logger.error('timed exam rush failed:', err))
    .finally(() => renderStatus(decide(Date.now()), Date.now()))
}

function decide(now: number): RushAction {
  return decideRushAction({
    rushOn: isRushOn(),
    opensAt,
    fireAt: currentFireAt(),
    now,
    alreadyFired: fired,
    allowUntimedFire,
  })
}

async function tick(): Promise<void> {
  if (getIsDisposed() || !getApi()) return
  const now = Date.now()
  const action = decide(now)
  renderStatus(action, now)

  if (action === 'off') {
    generation++
    preciseWaitFor = null
    return
  }

  if (action === 'wait') {
    allowUntimedFire = false
    await refreshOffsetIfDue(now)
    const fireAt = currentFireAt()
    if (fireAt === null) return
    if (fireAt - Date.now() <= EXAM_RUSH_TIMING.preciseWindowMs && preciseWaitFor !== fireAt) {
      preciseWaitFor = fireAt
      const myGeneration = generation
      const reached = await waitUntil(fireAt, {
        isCancelled: () => myGeneration !== generation || getIsDisposed() || !isRushOn(),
      })
      preciseWaitFor = null
      if (reached) await tick()
    }
    return
  }

  if (action === 'fire-with-retries') {
    allowUntimedFire = false
    fire(opensAt! + EXAM_RUSH_TIMING.notOpenRetryWindowMs)
    return
  }

  if (action === 'fire-now') {
    allowUntimedFire = false
    fired = true
    getApi()?.statusPanel.addMessage('info', 'Scanning visible exam tables...')
    await delay(untimedSettleMs)
    if (getIsDisposed() || !isRushOn()) {
      fired = false
      return
    }
    fire(undefined)
  }
}

/** The panel already loaded the preferences; let it hand over the count. */
export function noteSavedTargetCount(count: number): void {
  savedTargetCount = count
}

async function refreshSavedTargetCount(): Promise<void> {
  savedTargetCount = Object.keys(await loadPreferences()).length
}

/** Load persisted timer state. Call before the first UI render so the panel shows it. */
export async function prepareRushTimer(): Promise<void> {
  stopRushTimer()
  fired = false
  firedAtText = null
  allowUntimedFire = true
  finalOffsetMeasured = false
  lastOffsetMeasuredAt = 0
  opensAt = await loadOpensAt()
  await refreshSavedTargetCount()
}

/**
 * Start supervising the armed state. Returns once the first evaluation has been
 * scheduled; an untimed run-on-load rush continues in the background.
 */
export async function startRushTimer(options: { untimedSettleMs: number }): Promise<void> {
  untimedSettleMs = options.untimedSettleMs

  if (isRushOn() && opensAt !== null && opensAt > Date.now()) {
    getApi()?.statusPanel.addMessage(
      'info',
      `Exam Rush armed for ${formatOpensAt(opensAt)}. Keep this tab open.`,
    )
  }

  tick().catch((err) => getApi()?.logger.error('exam rush tick failed:', err))
  supervisor = setInterval(() => {
    tick().catch((err) => getApi()?.logger.error('exam rush tick failed:', err))
  }, EXAM_RUSH_TIMING.coarseTickMs)
  document.addEventListener('visibilitychange', onVisibilityChange)
}

function onVisibilityChange(): void {
  tick().catch((err) => getApi()?.logger.error('exam rush tick failed:', err))
}

export function stopRushTimer(): void {
  generation++
  clockMeasureSeq++
  preciseWaitFor = null
  statusEl = null
  statusDot = null
  if (supervisor) clearInterval(supervisor)
  supervisor = null
  document.removeEventListener('visibilitychange', onVisibilityChange)
}

async function arm(input: HTMLInputElement): Promise<void> {
  const api = getApi()
  if (!api) return
  const parsed = parseDateTimeLocalValue(input.value)
  if (parsed === null) {
    api.statusPanel.addMessage('warn', 'Set the registration opening time first.')
    return
  }
  if (parsed + EXAM_RUSH_TIMING.notOpenRetryWindowMs < Date.now()) {
    api.statusPanel.addMessage('warn', 'That time has already passed. Set a future opening time.')
    return
  }
  await refreshSavedTargetCount()
  if (savedTargetCount === 0) {
    api.statusPanel.addMessage('warn', 'No saved exams yet. Use Save under the exam dates first.')
    return
  }

  opensAt = parsed
  fired = false
  firedAtText = null
  allowUntimedFire = false
  finalOffsetMeasured = false
  lastOffsetMeasuredAt = 0
  await saveOpensAt(parsed)
  await api.statusPanel.setExamRushMode(true)
  api.statusPanel.addMessage(
    'info',
    `Exam Rush armed for ${formatOpensAt(parsed)} (${savedTargetCount} saved). Keep this tab open.`,
  )
  await tick()
}

async function disarm(): Promise<void> {
  const api = getApi()
  if (!api) return
  generation++
  await api.statusPanel.setExamRushMode(false)
  api.statusPanel.addMessage('info', 'Exam Rush disarmed.')
  await tick()
}

/** The panel block. Re-created on every module UI render; the timer keeps its state. */
export function renderRushScheduleBlock(): HTMLElement {
  const api = getApi()
  const logError = (label: string) => (err: unknown) => api?.logger.error(`${label} failed:`, err)

  const input = el('input', {
    class: 'npu-input npu-exam-rush-opens-at',
    title: 'When Neptun opens exam registration (local time)',
  })
  input.type = 'datetime-local'
  // Minute precision keeps the field readable; seconds still parse if typed.
  input.step = '60'
  input.value = toDateTimeLocalValue(opensAt ?? suggestOpensAt())
  // Keep Neptun's global key handlers away from typing in the panel.
  input.addEventListener('keydown', (event) => event.stopPropagation())

  const armBtn = button('Arm', {
    variant: 'filled',
    small: true,
    class: 'npu-exam-rush-arm npu-grow',
    title: 'At this time, click Felvétel for every saved exam visible on this page',
    onClick: () => arm(input).catch(logError('arm exam rush')),
  })
  const disarmBtn = button('Disarm', {
    small: true,
    class: 'npu-exam-rush-disarm',
    onClick: () => disarm().catch(logError('disarm exam rush')),
  })

  statusDot = el('span', { class: 'npu-dot' })
  statusEl = el('span', { class: 'npu-exam-rush-status' })
  renderStatus(decide(Date.now()), Date.now())

  return card(
    [
      el('div', { class: 'npu-text-strong', text: 'Timed Exam Rush' }),
      input,
      el('div', { class: 'npu-inline' }, [armBtn, disarmBtn]),
      el('div', { class: 'npu-status' }, [statusDot, statusEl]),
      footnote(
        `Stay on this page with the tab visible. Refusals without a final reason are retried for ${EXAM_RUSH_TIMING.notOpenRetryWindowMs / 1000} s, at most ${EXAM_RUSH_TIMING.maxAttemptsPerTarget} tries per exam.`,
      ),
    ],
    { padded: true, class: 'npu-stack npu-exam-rush-schedule' },
  )
}
