import { vi } from 'vitest'
import type { EventBus } from '../../src/core/event-bus'
import type { Logger } from '../../src/core/logger'
import type { ModuleApi } from '../../src/types/modules'

export interface MockApiOptions {
  bus?: EventBus
  logger?: Logger
  domainStorage?: Record<string, unknown>
  courseRush?: boolean
  examRush?: boolean
}

export function createMockApi(options: MockApiOptions = {}): ModuleApi {
  const domain = options.domainStorage ?? {}
  let courseRush = options.courseRush ?? false
  let examRush = options.examRush ?? false

  return {
    bus: options.bus ?? {
      emit: vi.fn(),
      on: vi.fn(() => () => {}),
      off: vi.fn(),
    },
    storage: {
      get: vi.fn(async () => undefined),
      set: vi.fn(async () => {}),
      remove: vi.fn(async () => {}),
      getForDomain: vi.fn(
        async (key: string) => domain[key],
      ) as ModuleApi['storage']['getForDomain'],
      setForDomain: vi.fn(async (key: string, value: unknown) => {
        domain[key] = value
      }) as ModuleApi['storage']['setForDomain'],
    },
    logger: options.logger ?? {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    },
    statusPanel: {
      setSessionStatus: vi.fn(),
      addMessage: vi.fn(),
      setVersionWarning: vi.fn(),
      setModuleContentElement: vi.fn(),
      expand: vi.fn(),
      collapse: vi.fn(),
      toggle: vi.fn(),
      isExpanded: vi.fn(() => false),
      getCourseRushMode: vi.fn(() => courseRush),
      setCourseRushMode: vi.fn(async (on: boolean) => {
        courseRush = on
      }),
      getExamRushMode: vi.fn(() => examRush),
      setExamRushMode: vi.fn(async (on: boolean) => {
        examRush = on
      }),
      getThemeSettings: vi.fn(() => ({ enabled: false, color: 'pink' })),
      onThemeSettingsChange: vi.fn(() => () => {}),
      dispose: vi.fn(),
    },
  }
}
