import { afterEach, describe, expect, it } from 'vitest'
import { loadPreferences } from '../../src/modules/exam-signup/storage'
import { setApi } from '../../src/modules/exam-signup/state'
import { createMockApi } from '../helpers/mock-api'

describe('exam-signup storage', () => {
  afterEach(() => {
    setApi(null)
  })

  it('normalizes saved dates that include visible registration status text', async () => {
    setApi(
      createMockApi({
        domainStorage: {
          examPreferences: {
            BMEVESAA010: {
              date: '2026. június 4. 13:00 Felvéve',
              type: 'Írásbeli',
              courseCode: '10',
            },
          },
        },
      }),
    )

    await expect(loadPreferences()).resolves.toEqual({
      BMEVESAA010: {
        date: '2026. június 4. 13:00',
        type: 'Írásbeli',
        courseCode: '10',
      },
    })
  })
})
