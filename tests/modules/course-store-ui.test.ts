// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ModuleApi } from '../../src/types/modules'
import { renderModuleUI } from '../../src/modules/course-store/ui'
import { setApi } from '../../src/modules/course-store/state'
import { createMockApi as createBaseMockApi } from '../helpers/mock-api'

function createMockApi(selections?: Record<string, string[]>): ModuleApi {
  return createBaseMockApi({
    domainStorage: selections ? { courseSelections: selections } : {},
  })
}

function renderedContent(api: ModuleApi): HTMLElement {
  const mock = vi.mocked(api.statusPanel.setModuleContentElement)
  return mock.mock.calls.at(-1)?.[0] as HTMLElement
}

function buttonLabels(root: HTMLElement): string[] {
  return Array.from(root.querySelectorAll('button')).map(
    (button) => button.textContent?.trim() ?? '',
  )
}

describe('course-store planner-first UI', () => {
  afterEach(() => {
    setApi(null)
    document.head.innerHTML = ''
    document.body.innerHTML = ''
  })

  it('always exposes planner preview and enrollment even without local saves', async () => {
    const api = createMockApi()
    setApi(api)

    await renderModuleUI()

    const content = renderedContent(api)
    expect(buttonLabels(content)).toEqual([
      'Preview Planner',
      'Enroll Planner',
      'Clear Preview',
      'Save Local',
    ])
    expect(content.textContent).toContain('Disable Neptun’s own registration popup first')
    expect(content.textContent).toContain('Local buttons are the fallback')
  })

  it('labels the existing saved-selection enrollment as a local fallback', async () => {
    const api = createMockApi({ BMEVIAUAC00: ['A1'] })
    setApi(api)

    await renderModuleUI()

    const content = renderedContent(api)
    expect(buttonLabels(content)).toContain('Local Load + Enroll')
    expect(buttonLabels(content)).toContain('Preview Saved')
    expect(buttonLabels(content)).toContain('Clear Saved')
  })
})
