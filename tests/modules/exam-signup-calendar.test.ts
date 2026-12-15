// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import {
  buildRegisteredExamCalendarEntries,
  renderExamCalendar,
} from '../../src/modules/exam-signup/calendar'
import type { ExamRowInfo } from '../../src/modules/exam-signup/state'

function rowInfo(
  date: string,
  registrationState: ExamRowInfo['registrationState'],
  type = 'Írásbeli',
): ExamRowInfo {
  const row = document.createElement('tr')
  return {
    row,
    date,
    type,
    capacity: '1 / 10',
    instructor: '',
    courseCode: 'V1',
    registrationState,
    felvetelBtn: null,
  }
}

describe('exam calendar model', () => {
  it('builds entries only from registered visible rows', () => {
    const entries = buildRegisteredExamCalendarEntries([
      { subjectCode: 'BMEVESAA010', info: rowInfo('2026. június 4. 13:00', 'registered') },
      { subjectCode: 'BMEVITMAB04', info: rowInfo('2026. június 8. 8:00', 'available') },
    ])

    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({
      subjectCode: 'BMEVESAA010',
      parsed: { day: '2026-06-04', time: '13:00' },
    })
  })

  it('returns null when there are no registered exams', () => {
    expect(renderExamCalendar([])).toBeNull()
  })

  it('renders a compact calendar with registered exam details and month navigation', () => {
    const entries = buildRegisteredExamCalendarEntries([
      { subjectCode: 'BMEVESAA010', info: rowInfo('2026. június 4. 13:00', 'registered') },
      { subjectCode: 'BMEVITMAB04', info: rowInfo('2026. június 11. 8:00', 'registered') },
    ])

    const calendar = renderExamCalendar(entries, new Date(2026, 4, 28))!

    expect(calendar.textContent).toContain('June 2026')
    expect(calendar.textContent).toContain('Registered exams')
    expect(calendar.textContent).toContain('BMEVESAA010')
    expect(calendar.textContent).toContain('Registered')

    // Clicking the 11th switches the details pane to that exam.
    const day11 = Array.from(calendar.querySelectorAll<HTMLButtonElement>('.npu-cal-day')).find(
      (btn) => btn.textContent?.trim() === '11',
    )
    day11?.click()
    expect(calendar.textContent).toContain('BMEVITMAB04')

    calendar.querySelector<HTMLButtonElement>('button[title="Next month"]')?.click()
    expect(calendar.textContent).toContain('July 2026')
  })
})
