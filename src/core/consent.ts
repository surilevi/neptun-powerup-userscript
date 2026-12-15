import type { StorageService } from './storage'
import { button, card, el, footnote } from '../ui/dom'

const CONSENT_KEY = 'consentAccepted'

/**
 * Check if the user has already accepted the consent dialog.
 */
export async function hasConsent(storage: StorageService): Promise<boolean> {
  const accepted = await storage.getForDomain<boolean>(CONSENT_KEY)
  return accepted === true
}

/**
 * Store consent acceptance.
 */
export async function storeConsent(storage: StorageService): Promise<void> {
  await storage.setForDomain(CONSENT_KEY, true)
}

/**
 * Reset consent from the settings panel.
 */
export async function resetConsent(storage: StorageService): Promise<void> {
  await storage.setForDomain(CONSENT_KEY, false)
}

const CONSENT_POINTS: Array<{ bold: string; rest: string }> = [
  {
    bold: 'Session keep-alive is best-effort',
    rest: '; Neptun may still force logout during course or exam rushes',
  },
  { bold: 'Clicks course controls', rest: ' when you ask it to enroll saved selections' },
  { bold: 'Clicks exam controls', rest: ' when you ask it to enroll saved exam dates' },
  { bold: 'May conflict with rules', rest: ' at your university or faculty' },
]

/**
 * Show the consent dialog overlay. Returns a promise that resolves
 * true if accepted, false if declined.
 */
export function showConsentDialog(version: string): Promise<boolean> {
  return new Promise((resolve) => {
    const acceptBtn = button('Accept', { variant: 'filled', block: true })
    const declineBtn = button('Decline', { variant: 'gray', block: true })

    const overlay = el('div', { id: 'npu-consent-overlay', class: 'npu-overlay' }, [
      el('div', { class: 'npu-sheet npu-material' }, [
        el('div', { class: 'npu-sheet-title', text: 'Neptun PowerUp!' }),
        el('div', {
          class: 'npu-footnote',
          text: `v${version}`,
          attrs: { style: 'text-align:center' },
        }),
        el('p', {
          text: 'Before using NPU, please confirm that you understand what it does:',
          attrs: { style: 'margin: 14px 0 0' },
        }),
        el(
          'ul',
          {},
          CONSENT_POINTS.map((point) =>
            el('li', {}, [el('strong', { text: point.bold }), point.rest]),
          ),
        ),
        card(
          [
            footnote(
              'Use it only if it is allowed for your account. You are responsible for the result.',
            ),
          ],
          { padded: true, class: 'is-warning' },
        ),
        el('div', { class: 'npu-sheet-actions' }, [acceptBtn, declineBtn]),
        el('div', {
          class: 'npu-footnote',
          text: 'You can show this prompt again from Settings.',
          attrs: { style: 'text-align:center; margin-top: 10px' },
        }),
      ]),
    ])

    function cleanup(accepted: boolean): void {
      overlay.remove()
      resolve(accepted)
    }

    try {
      document.body.appendChild(overlay)
    } catch {
      document.addEventListener('DOMContentLoaded', () => {
        if (!overlay.parentNode) document.body.appendChild(overlay)
      })
    }

    acceptBtn.addEventListener('click', () => cleanup(true))
    declineBtn.addEventListener('click', () => cleanup(false))
  })
}
