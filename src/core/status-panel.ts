import type { EventBus } from './event-bus'
import type { ThemeSettings } from '../modules/pink-mode'
import { DEFAULT_THEME, THEME_PRESETS } from '../modules/pink-mode'
import { getScriptVersion } from '../utils/script-version'
import { pad2 } from '../utils/text'
import {
  button,
  card,
  clearChildren,
  el,
  footnote,
  row,
  sectionLabel,
  setDot,
  toggleSwitch,
  type DotState,
} from '../ui/dom'

// ---------------------------------------------------------------------------
// Rush mode callback types
// ---------------------------------------------------------------------------

export interface RushModeCallbacks {
  /** Returns once the new value is durably persisted, so a rush can disarm before it acts. */
  onCourseRushChange: (on: boolean) => void | Promise<void>
  onExamRushChange: (on: boolean) => void | Promise<void>
  onConsentReset?: () => void
  onThemeChange?: (settings: ThemeSettings) => void
  onExportSavedChoices?: () => string | null | Promise<string | null>
  onImportSavedChoices?: () => string | null | Promise<string | null>
}

export interface RushModeInitialState {
  courseRush: boolean
  examRush: boolean
}

export interface VersionWarning {
  title: string
  detail: string
  current: string
  previous?: string
  actionLabel: string
  onAction: () => void | Promise<void>
}

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export interface StatusPanel {
  setSessionStatus(
    state: 'active' | 'expiring' | 'expired' | 'refreshing',
    remainingMs?: number,
  ): void
  addMessage(level: 'info' | 'warn' | 'error', text: string): void
  setVersionWarning(warning: VersionWarning | null): void
  setModuleContentElement(element: HTMLElement): void
  expand(): void
  collapse(): void
  toggle(): void
  isExpanded(): boolean
  getCourseRushMode(): boolean
  /** Resolves once the change is persisted; await it before starting a rush run. */
  setCourseRushMode(on: boolean): Promise<void>
  getExamRushMode(): boolean
  setExamRushMode(on: boolean): Promise<void>
  getThemeSettings(): ThemeSettings
  onThemeSettingsChange(callback: (settings: ThemeSettings) => void): () => void
  dispose(): void
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

type MessageLevel = 'info' | 'warn' | 'error'
type SessionState = 'active' | 'expiring' | 'expired' | 'refreshing'

interface LogEntry {
  level: MessageLevel
  text: string
  time: string
}

const MAX_MESSAGES = 5
const TITLE = 'Neptun PowerUp!'
const FLASH_MS = 3000

const LEVEL_GLYPH: Record<MessageLevel, string> = { info: '✓', warn: '!', error: '✕' }

function formatTime(date: Date): string {
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`
}

function formatCountdown(ms: number): string {
  if (ms <= 0) return '0s'
  const totalSec = Math.ceil(ms / 1000)
  const min = Math.floor(totalSec / 60)
  const sec = totalSec % 60
  return min > 0 ? `${min}m ${pad2(sec)}s` : `${sec}s`
}

function isAutoExpandPath(path: string): boolean {
  return path.includes('/login') || path.includes('/subjects/registration')
}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

export function createStatusPanel(
  bus: EventBus,
  rushCallbacks?: RushModeCallbacks,
  rushInitial?: RushModeInitialState,
  themeInitial?: ThemeSettings,
): StatusPanel {
  // --- State ---
  let expanded = false
  let settingsVisible = false
  let sessionState: SessionState = 'active'
  let sessionRemainingMs = 0
  let countdownTimer: ReturnType<typeof setInterval> | null = null
  let flashTimer: ReturnType<typeof setTimeout> | null = null
  let isFlashing = false
  let courseRushOn = rushInitial?.courseRush ?? false
  let examRushOn = rushInitial?.examRush ?? false
  const themeSettings: ThemeSettings = themeInitial ? { ...themeInitial } : { ...DEFAULT_THEME }
  const themeChangeCallbacks: Array<(settings: ThemeSettings) => void> = []
  const messages: LogEntry[] = []
  const unsubs: (() => void)[] = []

  // --- DOM ---
  const badgeDot = el('span', { class: 'npu-dot' })
  const badge = el('div', { id: 'npu-badge', class: 'npu-badge npu-material', title: TITLE }, [
    el('span', { class: 'npu-badge-label', text: 'NPU' }),
    badgeDot,
  ])

  const headerDot = el('span', { class: 'npu-dot', title: 'Session' })
  const titleEl = el('span', { class: 'npu-title', text: TITLE })
  // Always visible: several builds of this script exist side by side, and the
  // version is the only reliable way to tell which one is actually running.
  const versionEl = el('span', {
    class: 'npu-pill',
    text: `v${getScriptVersion()}`,
    title: 'Installed Neptun PowerUp! userscript version',
  })
  const gearBtn = el('button', { class: 'npu-icon-btn', text: '⚙', title: 'Settings' })
  const closeBtn = el('button', { class: 'npu-icon-btn', text: '✕', title: 'Minimize' })
  gearBtn.type = 'button'
  closeBtn.type = 'button'

  const sessionValue = el('span', { class: 'npu-row-value', text: 'Waiting for token…' })
  const courseSwitch = toggleSwitch(
    courseRushOn,
    (on) => {
      courseRushOn = on
      renderIndicators()
      void rushCallbacks?.onCourseRushChange(on)
    },
    'Course Rush',
  )
  const examSwitch = toggleSwitch(
    examRushOn,
    (on) => {
      examRushOn = on
      renderIndicators()
      void rushCallbacks?.onExamRushChange(on)
    },
    'Exam Rush',
  )

  const controlsCard = card([
    row('Session', el('span', { class: 'npu-inline' }, [sessionValue]), {
      title:
        'Session keep-alive is best-effort. Neptun may still force logout during course or exam registration rushes.',
    }),
    row('Course Rush', courseSwitch.root, {
      title:
        'After login, enroll exact courses already added to Neptun timetable planner. Locally saved courses are the fallback when the planner is empty. Disable Neptun’s registration confirmation popup first.',
    }),
    row('Exam Rush', examSwitch.root, {
      title:
        'Click Felvétel for saved exam dates: at the time set in Timed Exam Rush, or when the exam page loads if no time is set.',
    }),
  ])

  const versionWarningSection = el('div', { id: 'npu-version-warning' })
  versionWarningSection.hidden = true
  const messageList = el('div', { id: 'npu-messages', class: 'npu-card npu-activity' })
  const activitySection = el('div', { class: 'npu-stack' }, [sectionLabel('Activity'), messageList])
  activitySection.hidden = true
  const moduleSection = el('div', { id: 'npu-module-section' })

  const normalContent = el('div', { id: 'npu-normal-content', class: 'npu-body' }, [
    controlsCard,
    versionWarningSection,
    moduleSection,
    activitySection,
  ])
  const settingsContainer = el('div', { id: 'npu-settings', class: 'npu-body' })
  settingsContainer.hidden = true
  buildSettingsContent(settingsContainer)

  const panel = el('div', { id: 'npu-panel', class: 'npu-panel npu-material' }, [
    el('div', { class: 'npu-header' }, [titleEl, versionEl, headerDot, gearBtn, closeBtn]),
    normalContent,
    settingsContainer,
  ])
  panel.hidden = true

  let root: HTMLElement | null = el('div', { id: 'npu-status-root', class: 'npu' }, [badge, panel])

  badge.addEventListener('click', () => toggle())
  gearBtn.addEventListener('click', () => showSettings(!settingsVisible))
  closeBtn.addEventListener('click', () => collapse())

  function mount(): void {
    if (!root) return
    try {
      document.body.appendChild(root)
    } catch {
      // Body is not ready yet; attach the panel after DOMContentLoaded.
      document.addEventListener('DOMContentLoaded', () => {
        if (root && !root.parentNode) document.body.appendChild(root)
      })
    }
  }

  // --- Settings ---

  function buildSettingsContent(container: HTMLElement): void {
    const swatches = el('div', { class: 'npu-inline' })
    const themeSwitch = toggleSwitch(
      themeSettings.enabled,
      (on) => {
        themeSettings.enabled = on
        notifyThemeChange()
      },
      'Theme',
    )

    function renderSwatches(): void {
      for (const swatch of Array.from(swatches.children)) {
        swatch.classList.toggle(
          'is-active',
          (swatch as HTMLElement).dataset.color === themeSettings.color,
        )
      }
    }

    for (const preset of THEME_PRESETS) {
      const swatch = el('button', { class: 'npu-swatch', title: preset.name })
      swatch.type = 'button'
      swatch.dataset.color = preset.key
      swatch.style.background = preset.primary
      swatch.addEventListener('click', () => {
        themeSettings.color = preset.key
        if (!themeSettings.enabled) {
          themeSettings.enabled = true
          themeSwitch.input.checked = true
        }
        renderSwatches()
        notifyThemeChange()
      })
      swatches.appendChild(swatch)
    }
    renderSwatches()

    container.append(
      sectionLabel('Appearance'),
      card([row('Neptun theme', themeSwitch.root), row(swatches)]),
    )

    const onExport = rushCallbacks?.onExportSavedChoices
    const onImport = rushCallbacks?.onImportSavedChoices
    if (onExport || onImport) {
      const actions = el('div', { class: 'npu-inline' })
      const status = el('div', { id: 'npu-saved-choices-status', class: 'npu-footnote' })
      status.setAttribute('aria-live', 'polite')

      async function runDataAction(
        target: HTMLButtonElement,
        pendingLabel: string,
        action: () => string | null | Promise<string | null>,
      ): Promise<void> {
        const originalLabel = target.textContent ?? ''
        const buttons = Array.from(actions.querySelectorAll('button'))
        buttons.forEach((b) => (b.disabled = true))
        target.textContent = pendingLabel
        status.textContent = ''
        status.className = 'npu-footnote'
        try {
          const message = await action()
          if (message) {
            status.classList.add('npu-text-ok')
            status.textContent = message
          }
        } catch (err) {
          status.classList.add('npu-text-error')
          status.textContent = err instanceof Error ? err.message : String(err)
        } finally {
          buttons.forEach((b) => (b.disabled = false))
          target.textContent = originalLabel
        }
      }

      if (onExport) {
        const exportBtn = button('Export JSON', { id: 'npu-export-saved-choices', small: true })
        exportBtn.addEventListener('click', () => {
          void runDataAction(exportBtn, 'Exporting…', onExport).catch(() => undefined)
        })
        actions.appendChild(exportBtn)
      }
      if (onImport) {
        const importBtn = button('Import JSON', { id: 'npu-import-saved-choices', small: true })
        importBtn.addEventListener('click', () => {
          void runDataAction(importBtn, 'Importing…', onImport).catch(() => undefined)
        })
        actions.appendChild(importBtn)
      }

      container.append(
        sectionLabel('Saved choices'),
        card(
          [
            footnote(
              'Back up or replace the saved course and exam choices for this Neptun domain.',
            ),
            actions,
            status,
          ],
          { padded: true, class: 'npu-stack' },
        ),
      )
    }

    const resetBtn = button('Show Consent Again', { variant: 'danger', small: true })
    resetBtn.addEventListener('click', () => {
      rushCallbacks?.onConsentReset?.()
      resetBtn.textContent = 'Consent will show again'
      resetBtn.disabled = true
      setTimeout(() => {
        resetBtn.textContent = 'Show Consent Again'
        resetBtn.disabled = false
      }, 2000)
    })
    container.append(
      sectionLabel('Consent'),
      card([resetBtn, footnote('The consent prompt appears on the next page load.')], {
        padded: true,
        class: 'npu-stack',
      }),
    )
  }

  function notifyThemeChange(): void {
    const copy = { ...themeSettings }
    for (const cb of themeChangeCallbacks) cb(copy)
    rushCallbacks?.onThemeChange?.(copy)
  }

  function showSettings(visible: boolean): void {
    settingsVisible = visible
    normalContent.hidden = visible
    settingsContainer.hidden = !visible
    titleEl.textContent = visible ? 'Settings' : TITLE
    gearBtn.textContent = visible ? '‹' : '⚙'
    gearBtn.title = visible ? 'Back' : 'Settings'
  }

  // --- Rendering ---

  function sessionDotState(): DotState {
    if (isFlashing) return 'error'
    switch (sessionState) {
      case 'active':
        return 'ok'
      case 'expired':
        return 'error'
      default:
        return 'warn'
    }
  }

  function renderIndicators(): void {
    const state = sessionDotState()
    setDot(badgeDot, state)
    setDot(headerDot, state)
    badge.classList.toggle('is-armed', courseRushOn || examRushOn)
  }

  function renderSessionLine(): void {
    sessionValue.className = 'npu-row-value'
    switch (sessionState) {
      case 'active':
        sessionValue.textContent =
          sessionRemainingMs > 0 ? formatCountdown(sessionRemainingMs) : 'Active'
        break
      case 'expiring':
        sessionValue.textContent = `${formatCountdown(sessionRemainingMs)} · expiring`
        sessionValue.classList.add('npu-text-warn')
        break
      case 'expired':
        sessionValue.textContent = 'Expired'
        sessionValue.classList.add('npu-text-error')
        break
      case 'refreshing':
        sessionValue.textContent = 'Refreshing…'
        sessionValue.classList.add('npu-text-warn')
        break
    }
  }

  function renderMessages(): void {
    clearChildren(messageList)
    activitySection.hidden = messages.length === 0
    for (const entry of messages) {
      messageList.appendChild(
        el('div', { class: 'npu-row' }, [
          el('span', {
            class: `npu-activity-icon${entry.level === 'info' ? '' : ` is-${entry.level}`}`,
            text: LEVEL_GLYPH[entry.level],
          }),
          el('span', { class: 'npu-activity-text', text: entry.text }),
          el('span', { class: 'npu-activity-time', text: entry.time }),
        ]),
      )
    }
  }

  function setVersionWarning(warning: VersionWarning | null): void {
    clearChildren(versionWarningSection)
    versionWarningSection.hidden = !warning
    if (!warning) return

    const action = button(warning.actionLabel, { variant: 'warning', small: true })
    action.addEventListener('click', async () => {
      action.disabled = true
      await warning.onAction()
    })

    const versions = warning.previous
      ? `Previous: ${warning.previous} | Current: ${warning.current}`
      : `Current: ${warning.current}`
    versionWarningSection.appendChild(
      card(
        [
          el('div', { class: 'npu-split' }, [
            el('div', { class: 'npu-row-title', title: versions }, [
              el('div', { class: 'npu-text-strong', text: warning.title }),
              footnote(warning.detail),
            ]),
            action,
          ]),
        ],
        { padded: true, class: 'is-warning' },
      ),
    )
  }

  // --- Session countdown ---

  function startCountdown(): void {
    stopCountdown()
    countdownTimer = setInterval(() => {
      if (sessionState !== 'active' && sessionState !== 'expiring') return
      sessionRemainingMs = Math.max(0, sessionRemainingMs - 1000)
      // Under a minute left on the session window: warn. At zero it is gone.
      if (sessionRemainingMs <= 60_000 && sessionState === 'active') sessionState = 'expiring'
      if (sessionRemainingMs <= 0) sessionState = 'expired'
      renderIndicators()
      renderSessionLine()
    }, 1000)
  }

  function stopCountdown(): void {
    if (countdownTimer !== null) clearInterval(countdownTimer)
    countdownTimer = null
  }

  function flashBadge(): void {
    if (isFlashing) return
    isFlashing = true
    renderIndicators()
    if (flashTimer) clearTimeout(flashTimer)
    flashTimer = setTimeout(() => {
      isFlashing = false
      flashTimer = null
      renderIndicators()
    }, FLASH_MS)
  }

  // --- Public methods ---

  function setSessionStatus(state: SessionState, remainingMs?: number): void {
    sessionState = state
    if (remainingMs !== undefined) sessionRemainingMs = remainingMs
    renderIndicators()
    renderSessionLine()
    if ((state === 'active' || state === 'expiring') && sessionRemainingMs > 0) startCountdown()
  }

  function addMessage(level: MessageLevel, text: string): void {
    messages.unshift({ level, text, time: formatTime(new Date()) })
    if (messages.length > MAX_MESSAGES) messages.pop()
    renderMessages()
    if (level !== 'info') flashBadge()
  }

  function setModuleContentElement(element: HTMLElement): void {
    // A module pushing content (e.g. a rush status) must be visible at once.
    if (settingsVisible) showSettings(false)
    clearChildren(moduleSection)
    moduleSection.appendChild(element)
  }

  function expand(): void {
    if (expanded) return
    expanded = true
    badge.hidden = true
    panel.hidden = false
  }

  function collapse(): void {
    if (!expanded) return
    expanded = false
    // Re-expanding always starts on the main view.
    if (settingsVisible) showSettings(false)
    badge.hidden = false
    panel.hidden = true
  }

  function toggle(): void {
    if (expanded) collapse()
    else expand()
  }

  /**
   * Programmatic rush-mode changes must persist exactly like a user toggle.
   * Assigning `checked` does not fire a `change` event, so the persistence
   * callback has to be invoked here. Without it a rush that "turns itself off"
   * stays armed in storage and re-runs on every later page load.
   */
  async function setCourseRushMode(on: boolean): Promise<void> {
    if (courseRushOn === on) return
    courseRushOn = on
    courseSwitch.input.checked = on
    renderIndicators()
    await rushCallbacks?.onCourseRushChange(on)
  }

  async function setExamRushMode(on: boolean): Promise<void> {
    if (examRushOn === on) return
    examRushOn = on
    examSwitch.input.checked = on
    renderIndicators()
    await rushCallbacks?.onExamRushChange(on)
  }

  function dispose(): void {
    stopCountdown()
    if (flashTimer) clearTimeout(flashTimer)
    flashTimer = null
    for (const unsub of unsubs) unsub()
    unsubs.length = 0
    themeChangeCallbacks.length = 0
    root?.remove()
    root = null
  }

  // --- Event bus ---

  function subscribe(): void {
    unsubs.push(
      bus.on('token:acquired', (payload) => {
        // Count down the rolling session window, not the 5-minute access token:
        // the access token refreshes silently and is not what users care about.
        // Before Angular writes the session expiry, show "active" without a count.
        const remaining = payload.refreshExpiresAt
          ? Math.max(0, payload.refreshExpiresAt - Date.now())
          : 0
        setSessionStatus('active', remaining)
      }),
      bus.on('token:expiring', (payload) => setSessionStatus('expiring', payload.remainingMs)),
      bus.on('token:expired', () => setSessionStatus('expired')),
      bus.on('page:changed', (payload) => {
        if (isAutoExpandPath(payload.path)) expand()
        // The newly activated module sets its own content.
        clearChildren(moduleSection)
      }),
      bus.on('module:error', (payload) => {
        const errMsg =
          payload.error instanceof Error ? payload.error.message : String(payload.error)
        addMessage('error', `[${payload.moduleId}] ${errMsg}`)
      }),
    )
  }

  // --- Init ---
  renderIndicators()
  mount()
  subscribe()
  if (isAutoExpandPath(window.location.pathname)) expand()

  return {
    setSessionStatus,
    addMessage,
    setVersionWarning,
    setModuleContentElement,
    expand,
    collapse,
    toggle,
    isExpanded: () => expanded,
    getCourseRushMode: () => courseRushOn,
    setCourseRushMode,
    getExamRushMode: () => examRushOn,
    setExamRushMode,
    getThemeSettings: () => ({ ...themeSettings }),
    onThemeSettingsChange: (cb: (settings: ThemeSettings) => void) => {
      themeChangeCallbacks.push(cb)
      return () => {
        const idx = themeChangeCallbacks.indexOf(cb)
        if (idx >= 0) themeChangeCallbacks.splice(idx, 1)
      }
    },
    dispose,
  }
}
