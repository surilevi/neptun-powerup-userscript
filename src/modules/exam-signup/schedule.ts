import { getPortalPrefix } from '../../core/rush-navigation'
import { delay } from '../../utils/async'
import { pad2 } from '../../utils/text'
import { getApi } from './state'

/**
 * Every wait in the timed Exam Rush comes from here.
 *
 * Neptun 2026.2.20 renders the `Felvétel` button for every exam that has not
 * happened yet, whether or not the faculty's registration window is open, and
 * clicking it posts `ExamRegistration/SignUpForExam` straight away with no
 * confirmation dialog. So the buttons are already on the page before the window
 * opens, and the only thing that decides success is *when* they are clicked.
 */
export const EXAM_RUSH_TIMING = Object.freeze({
  /** Fire this long after the opening moment, so a clock a hair early is not wasted. */
  fireOffsetMs: 300,
  /** Coarse tick while far from the opening moment. */
  coarseTickMs: 1_000,
  /** Switch from the coarse tick to a single precise timer this close to firing. */
  preciseWindowMs: 3_000,
  /**
   * After opening, a target that Neptun rejects without a definitive reason is
   * retried for this long. Covers a server clock a few seconds behind and the
   * first-second overload, without turning into a polling loop.
   */
  notOpenRetryWindowMs: 90_000,
  /** Gaps between retry rounds. The last value repeats until the window closes. */
  retryRoundDelaysMs: [800, 1_200, 2_000, 3_000, 5_000, 8_000, 12_000, 15_000] as readonly number[],
  /**
   * Cap on sign-up requests per exam that Neptun refused for that exam's own
   * sake. "Not open yet" refusals are not counted: they are global, and the
   * growing round gaps keep them to about a dozen within the window.
   */
  maxAttemptsPerTarget: 8,
  /**
   * How long Neptun's explanatory toast is given to render after a failure.
   * Measured live on 2026.2.20: 0.4 s on a fresh page, but 1–2 s once the tray
   * holds a few dozen messages, because Neptun re-renders the whole tray.
   */
  notificationSettleMs: 2_000,
  /** Pause between two exams, so Angular finishes the previous click's re-render. */
  betweenTargetsMs: 250,
  notificationPollMs: 100,
  /**
   * Only a gross local clock error is corrected. Measured live on 2026.2.20:
   * successive estimates from Neptun's Date header slid from −0.2 s to −0.7 s
   * within ten seconds, so it is no sub-second reference. Below this the fire
   * offset and the retry window absorb the difference.
   */
  minClockOffsetToApplyMs: 2_000,
  /** Clock samples per measurement, and their spacing across sub-second phases. */
  clockSamples: 5,
  clockSampleSpacingMs: 230,
  /** Larger offsets mean a broken measurement, not a real clock difference. */
  maxClockOffsetToApplyMs: 120_000,
})

export const OPENS_AT_STORAGE_KEY = 'examRushOpensAt'

export async function loadOpensAt(): Promise<number | null> {
  const api = getApi()
  if (!api) return null
  const raw = await api.storage.getForDomain<string>(OPENS_AT_STORAGE_KEY)
  if (typeof raw !== 'string' || !raw) return null
  const parsed = Date.parse(raw)
  return Number.isFinite(parsed) ? parsed : null
}

export async function saveOpensAt(value: number | null): Promise<void> {
  const api = getApi()
  if (!api) return
  await api.storage.setForDomain(
    OPENS_AT_STORAGE_KEY,
    value === null ? '' : new Date(value).toISOString(),
  )
}

/** `<input type="datetime-local">` value in local time, seconds included. */
export function toDateTimeLocalValue(ms: number): string {
  const d = new Date(ms)
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`
}

/** Parse a `datetime-local` value as local wall-clock time. */
export function parseDateTimeLocalValue(value: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value.trim())
  if (!match) return null
  const [, y, mo, d, h, mi, s] = match
  const date = new Date(
    Number(y),
    Number(mo) - 1,
    Number(d),
    Number(h),
    Number(mi),
    s === undefined ? 0 : Number(s),
    0,
  )
  return Number.isFinite(date.getTime()) ? date.getTime() : null
}

export function formatOpensAt(ms: number): string {
  const d = new Date(ms)
  return `${d.getFullYear()}. ${pad2(d.getMonth() + 1)}. ${pad2(d.getDate())}. ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`
}

export function formatRemaining(ms: number): string {
  if (ms <= 0) return '0s'
  const total = Math.ceil(ms / 1000)
  const days = Math.floor(total / 86_400)
  const hours = Math.floor((total % 86_400) / 3_600)
  const minutes = Math.floor((total % 3_600) / 60)
  const seconds = total % 60
  if (days > 0) return `${days}d ${hours}h ${minutes}m`
  if (hours > 0) return `${hours}h ${minutes}m ${seconds}s`
  if (minutes > 0) return `${minutes}m ${seconds}s`
  return `${seconds}s`
}

/** Default suggestion for the input: the next 18:00 local time. */
export function suggestOpensAt(now: number = Date.now()): number {
  const d = new Date(now)
  d.setHours(18, 0, 0, 0)
  if (d.getTime() <= now) d.setDate(d.getDate() + 1)
  return d.getTime()
}

/**
 * When to click, in local clock time.
 *
 * `serverOffsetMs` is server time minus local time. A local clock that runs
 * behind the server must fire earlier by that much; small offsets are ignored
 * because the Date header only has one-second resolution.
 */
export function computeFireAt(opensAt: number, serverOffsetMs: number | null): number {
  let adjusted = opensAt
  if (
    serverOffsetMs !== null &&
    Math.abs(serverOffsetMs) >= EXAM_RUSH_TIMING.minClockOffsetToApplyMs &&
    Math.abs(serverOffsetMs) <= EXAM_RUSH_TIMING.maxClockOffsetToApplyMs
  ) {
    adjusted = opensAt - serverOffsetMs
  }
  return adjusted + EXAM_RUSH_TIMING.fireOffsetMs
}

export interface ClockSample {
  /** Local clock when the request left. */
  sentAt: number
  /** Local clock when the response arrived. */
  receivedAt: number
  /** The response's Date header, which truncates the server clock to whole seconds. */
  serverDateMs: number
}

export interface ClockEstimate {
  /** Server clock minus local clock. */
  offsetMs: number
  /** Half-width of the interval the true offset lies in. */
  uncertaintyMs: number
}

/**
 * Narrow the server clock offset from several whole-second Date headers.
 *
 * Each sample says the server stamped a time in [D, D + 1 s) at some local
 * moment between send and receive, so the offset lies in
 * (D − received, D + 1 s − sent). Samples taken at different sub-second phases
 * cut that interval down; their intersection is far tighter than any one
 * header's ±0.5 s. If the intervals disagree (a request queued server-side),
 * fall back to the median of per-sample midpoints with a wide uncertainty.
 */
export function estimateClockOffset(samples: readonly ClockSample[]): ClockEstimate | null {
  const usable = samples.filter(
    (sample) => Number.isFinite(sample.serverDateMs) && sample.receivedAt >= sample.sentAt,
  )
  if (usable.length === 0) return null

  const lower = Math.max(...usable.map((sample) => sample.serverDateMs - sample.receivedAt))
  const upper = Math.min(...usable.map((sample) => sample.serverDateMs + 1000 - sample.sentAt))
  if (lower <= upper) {
    return { offsetMs: (lower + upper) / 2, uncertaintyMs: (upper - lower) / 2 }
  }

  const midpoints = usable
    .map((sample) => sample.serverDateMs + 500 - (sample.sentAt + sample.receivedAt) / 2)
    .sort((a, b) => a - b)
  return { offsetMs: midpoints[Math.floor(midpoints.length / 2)], uncertaintyMs: 1000 }
}

/**
 * Sample the API server's clock — the one that decides whether registration is
 * open. Neptun's static files come from a different server whose clock was
 * measured ~1 s apart on 2026.2.20, so a static asset is the wrong reference.
 * `General/EnvironmentData` is the anonymous call Neptun itself makes on every
 * page load.
 */
export async function measureServerClockOffset(
  url: string = `${window.location.origin}/${getPortalPrefix()}/api/General/EnvironmentData`,
  sampleCount: number = EXAM_RUSH_TIMING.clockSamples,
): Promise<ClockEstimate | null> {
  const samples: ClockSample[] = []
  for (let i = 0; i < sampleCount; i++) {
    try {
      const sentAt = Date.now()
      const response = await fetch(url, { cache: 'no-store', credentials: 'same-origin' })
      const receivedAt = Date.now()
      const header = response.headers.get('date')
      if (header) samples.push({ sentAt, receivedAt, serverDateMs: Date.parse(header) })
    } catch {
      // One failed sample only widens the estimate.
    }
    // Spread samples across sub-second phases so their intervals cut each other.
    if (i < sampleCount - 1) await delay(EXAM_RUSH_TIMING.clockSampleSpacingMs)
  }
  return estimateClockOffset(samples)
}

/** The offset worth acting on: only one the estimate is sure of and that matters. */
export function applicableClockOffset(estimate: ClockEstimate | null): number | null {
  if (!estimate) return null
  if (Math.abs(estimate.offsetMs) <= estimate.uncertaintyMs) return null
  return estimate.offsetMs
}

export interface PreciseWaitOptions {
  isCancelled: () => boolean
  onTick?: (remainingMs: number) => void
  now?: () => number
}

/**
 * Resolve true at `targetMs`, or false as soon as `isCancelled` says so.
 *
 * Ticks coarsely while far away (so the countdown can render), then hands over
 * to one timer aimed at the target. Each step re-reads the clock instead of
 * trusting timer accuracy, which background tabs and sleep both break.
 */
export function waitUntil(targetMs: number, options: PreciseWaitOptions): Promise<boolean> {
  const now = options.now ?? Date.now
  return new Promise((resolve) => {
    const step = (): void => {
      if (options.isCancelled()) {
        resolve(false)
        return
      }
      const remaining = targetMs - now()
      options.onTick?.(remaining)
      if (remaining <= 0) {
        resolve(true)
        return
      }
      const next =
        remaining > EXAM_RUSH_TIMING.preciseWindowMs
          ? Math.min(EXAM_RUSH_TIMING.coarseTickMs, remaining - EXAM_RUSH_TIMING.preciseWindowMs)
          : remaining
      setTimeout(step, Math.max(0, next))
    }
    step()
  })
}
