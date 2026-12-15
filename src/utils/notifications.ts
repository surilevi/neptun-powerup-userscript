import { isElementAvailable } from './element-availability'
import { normalizeText } from './text'

/**
 * Where Neptun renders the toast that explains an enrollment or exam sign-up result.
 *
 * 2026.2.11 moved result toasts into its own `neptun-push-notifications`
 * component, which carries no `aria-live` and sits in no overlay pane, so the
 * original Material selectors matched nothing (verified live 2026-08-26;
 * re-confirmed on 2026.2.20, built 2026-11-04). Success and failure toasts both
 * land in that tray. Older selectors stay for portals that have not moved yet.
 */
const NOTIFICATION_SELECTOR = [
  'neptun-push-notifications',
  '.push-notifications-wrapper',
  '.push-notifications',
  '.cdk-overlay-pane',
  '[role="status"]',
  '[role="alert"]',
  '[aria-live="polite"]',
  '[aria-live="assertive"]',
].join(', ')

/**
 * Visible notification texts, deduplicated and in document order.
 *
 * The push tray accumulates instead of replacing and does not auto-dismiss, so
 * a caller must compare two readings rather than ask whether a text is present.
 */
export interface NotificationReadOptions {
  root?: ParentNode
  /** Skip elements that match the selector but are not notifications (e.g. a dialog). */
  exclude?: (element: HTMLElement) => boolean
}

/**
 * One element per notification in the 2026.2.11+ tray. The tray host's own text
 * also carries its "Értesítések" header and "Összes értesítés megnyitása"
 * footer, so reading items keeps messages clean (verified live on 2026.2.20).
 */
const NOTIFICATION_ITEM_SELECTOR = 'neptun-push-notification-item'

/** Separator between notifications in a state string. */
const SEPARATOR = ' | '

function readText(element: Element): string {
  return (element.textContent ?? '').replace(/\s+/g, ' ').trim()
}

export function readNotificationTexts(options: NotificationReadOptions = {}): string[] {
  const { root = document, exclude } = options
  const available = (element: HTMLElement): boolean =>
    isElementAvailable(element) && !exclude?.(element)

  // Identical items are separate events (the same refusal twice), so they are
  // not deduplicated: counting them is how an attempt's own toast is detected.
  const items = Array.from(root.querySelectorAll<HTMLElement>(NOTIFICATION_ITEM_SELECTOR))
    .filter(available)
    .map(readText)
    .filter(Boolean)
  if (items.length > 0) return items

  const texts = Array.from(root.querySelectorAll<HTMLElement>(NOTIFICATION_SELECTOR))
    .filter(available)
    .map(readText)
    .filter(Boolean)

  // A host frequently carries the wrapper class too, and nested matches repeat
  // their parent's text. Keep only texts not wholly contained in another one.
  const unique = Array.from(new Set(texts))
  return unique.filter((text) => !unique.some((other) => other !== text && other.includes(text)))
}

export function readNotificationState(options: NotificationReadOptions = {}): string {
  return readNotificationTexts(options).join(SEPARATOR)
}

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0
  let count = 0
  let index = haystack.indexOf(needle)
  while (index !== -1) {
    count++
    index = haystack.indexOf(needle, index + needle.length)
  }
  return count
}

/**
 * Count how often any marker appears, so two readings can be compared.
 *
 * Neptun 2026.2.11+ keeps every result in an "Értesítések" tray that does not
 * auto-dismiss — six messages from an earlier attempt were still present seven
 * minutes later. Asking whether a marker is *present* would let one stale
 * rejection decide a later attempt, so what matters is whether a click added one.
 */
export function countMarkerOccurrences(text: string, markers: readonly string[]): number {
  const normalized = normalizeText(text)
  return markers.reduce((total, marker) => total + countOccurrences(normalized, marker), 0)
}

/** True only when `after` holds more marker hits than `before`: this attempt added one. */
export function addedMarker(before: string, after: string, markers: readonly string[]): boolean {
  return countMarkerOccurrences(after, markers) > countMarkerOccurrences(before, markers)
}

/** Drop the words two texts share at the start and the end; what remains is new. */
function trimSharedWords(before: string, after: string): string {
  const old = before.split(' ')
  const now = after.split(' ')
  let start = 0
  while (start < old.length && start < now.length && old[start] === now[start]) start++
  let end = 0
  while (
    end < old.length - start &&
    end < now.length - start &&
    old[old.length - 1 - end] === now[now.length - 1 - end]
  ) {
    end++
  }
  return now.slice(start, now.length - end).join(' ')
}

/**
 * The notifications in `after` that were not in `before`, for showing the user.
 * Compared as a multiset, so a repeated identical refusal still counts as new.
 * When only a single container text is readable (older portals), the shared
 * header and footer words are trimmed away instead.
 */
export function newNotificationText(before: string, after: string): string | null {
  if (!after || after === before) return null

  const remaining = before ? before.split(SEPARATOR) : []
  const added: string[] = []
  for (const segment of after.split(SEPARATOR)) {
    const index = remaining.indexOf(segment)
    if (index >= 0) remaining.splice(index, 1)
    else added.push(segment)
  }

  if (added.length === 0) return null
  if (added.length === 1 && remaining.length === 1) {
    return trimSharedWords(remaining[0], added[0]) || null
  }
  return added.join(SEPARATOR)
}
