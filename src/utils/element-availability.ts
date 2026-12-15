/**
 * Treat controls inside hidden, inert, or disabled containers as unavailable too.
 * Checking only the control's own computed style misses hidden tab/panel content.
 *
 * `pointer-events` is the exception: it is inherited, so the element's own
 * computed value already reflects its ancestors unless it overrides them. Angular
 * CDK overlays depend on exactly that override — `.cdk-overlay-container` and
 * `.cdk-global-overlay-wrapper` are `pointer-events: none` while the dialog inside
 * is `auto` — so judging ancestors hid every Neptun dialog (verified live on
 * Neptun 2026.3.6 with the course-registration confirmation popup).
 */
export function isElementAvailable(element: HTMLElement): boolean {
  if (!element.isConnected) return false

  if (element instanceof HTMLButtonElement && element.disabled) return false

  let current: HTMLElement | null = element
  while (current) {
    if (
      current.hidden ||
      current.hasAttribute('hidden') ||
      current.hasAttribute('inert') ||
      current.getAttribute('aria-hidden') === 'true' ||
      current.getAttribute('aria-disabled') === 'true'
    ) {
      return false
    }

    const style = window.getComputedStyle(current)
    if (
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      style.visibility === 'collapse' ||
      (current === element && style.pointerEvents === 'none')
    ) {
      return false
    }

    current = current.parentElement
  }

  return true
}
