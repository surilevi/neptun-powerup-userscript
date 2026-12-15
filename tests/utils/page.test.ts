// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createEventBus } from '../../src/core/event-bus'
import { extractPath, observeRouteChanges } from '../../src/utils/page'

describe('extractPath', () => {
  it('extracts path from full URL', () => {
    expect(extractPath('https://example.hu/hallgato_ng/login')).toBe('/hallgato_ng/login')
  })

  it('strips query strings', () => {
    expect(extractPath('https://example.hu/hallgato_ng/courses?term=2')).toBe(
      '/hallgato_ng/courses',
    )
  })

  it('handles root path', () => {
    expect(extractPath('https://example.hu/')).toBe('/')
  })
})

describe('observeRouteChanges', () => {
  let stop: (() => void) | null = null

  afterEach(() => {
    stop?.()
    stop = null
    window.history.replaceState({}, '', '/')
  })

  it('emits page:changed on pushState and restores history on cleanup', () => {
    const bus = createEventBus()
    const onChange = vi.fn()
    bus.on('page:changed', onChange)

    stop = observeRouteChanges(bus)
    window.history.pushState({}, '', '/hallgatoi/exams/overview/registration')

    expect(onChange).toHaveBeenCalledOnce()
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ path: '/hallgatoi/exams/overview/registration' }),
    )

    stop()
    stop = null
    window.history.pushState({}, '', '/hallgatoi/dashboard')
    expect(onChange).toHaveBeenCalledOnce()
  })
})
