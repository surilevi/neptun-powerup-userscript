// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import {
  addedMarker,
  newNotificationText,
  readNotificationState,
} from '../../src/utils/notifications'

const NOT_OPEN =
  'Sikertelen A vizsgajelentkezés nem engedélyezett. Nincs vizsgajelentkezési időszak!'

function tray(items: string[]): void {
  document.body.innerHTML = `<neptun-push-notifications class="push-notifications">
    <h2>Értesítések</h2>
    ${items.map((text) => `<neptun-push-notification-item>${text}</neptun-push-notification-item>`).join('')}
    <a>Összes értesítés megnyitása</a>
  </neptun-push-notifications>`
}

describe('notification tray reading', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('reads one entry per item, without the tray header and footer', () => {
    tray([NOT_OPEN])
    expect(readNotificationState()).toBe(NOT_OPEN)
  })

  it('counts a repeated identical refusal as a new one', () => {
    tray([NOT_OPEN])
    const before = readNotificationState()
    tray([NOT_OPEN, NOT_OPEN])
    const after = readNotificationState()
    expect(addedMarker(before, after, ['idoszak'])).toBe(true)
    expect(newNotificationText(before, after)).toBe(NOT_OPEN)
  })

  it('falls back to the container text on portals without items', () => {
    document.body.innerHTML = `<div role="alert">Értesítések Hiba történt Összes</div>`
    expect(readNotificationState()).toBe('Értesítések Hiba történt Összes')
    expect(
      newNotificationText(
        'Értesítések Régi üzenet Összes',
        'Értesítések Új üzenet Régi üzenet Összes',
      ),
    ).toBe('Új üzenet')
  })

  it('reports nothing new when nothing changed', () => {
    expect(newNotificationText('a', 'a')).toBeNull()
    expect(newNotificationText('a | b', 'b | a')).toBeNull()
    expect(newNotificationText('', '')).toBeNull()
  })
})
