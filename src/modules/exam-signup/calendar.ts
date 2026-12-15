import { card, clearChildren, el, row } from '../../ui/dom'
import type { ExamRowInfo } from './state'
import { parseExamDateText, type ParsedExamDate } from './date'
import { pad2 } from '../../utils/text'

export interface ExamCalendarEntry {
  id: string
  subjectCode: string
  rawDate: string
  parsed: ParsedExamDate
  type: string
  courseCode: string
}

const MONTH_LABELS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
]

const WEEKDAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

function todayKey(now: Date): string {
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`
}

function compareEntries(a: ExamCalendarEntry, b: ExamCalendarEntry): number {
  return (
    a.parsed.day.localeCompare(b.parsed.day) ||
    a.parsed.time.localeCompare(b.parsed.time) ||
    a.subjectCode.localeCompare(b.subjectCode)
  )
}

function getInitialMonth(entries: ExamCalendarEntry[], now: Date): { year: number; month: number } {
  const today = todayKey(now)
  const sorted = [...entries].sort(compareEntries)
  const upcoming = sorted.find((entry) => entry.parsed.day >= today) ?? sorted[sorted.length - 1]

  return {
    year: upcoming.parsed.year,
    month: upcoming.parsed.month,
  }
}

function getDaysInMonth(year: number, month: number): number {
  return new Date(year, month, 0).getDate()
}

function getMonthStartOffset(year: number, month: number): number {
  return (new Date(year, month - 1, 1).getDay() + 6) % 7
}

function groupByDay(entries: ExamCalendarEntry[]): Map<string, ExamCalendarEntry[]> {
  const map = new Map<string, ExamCalendarEntry[]>()
  for (const entry of entries) {
    const dayEntries = map.get(entry.parsed.day) ?? []
    dayEntries.push(entry)
    map.set(entry.parsed.day, dayEntries)
  }

  for (const dayEntries of map.values()) {
    dayEntries.sort(compareEntries)
  }

  return map
}

export function buildRegisteredExamCalendarEntries(
  rows: Array<{ info: ExamRowInfo; subjectCode: string | null }>,
): ExamCalendarEntry[] {
  const entries: ExamCalendarEntry[] = []

  for (const { info, subjectCode } of rows) {
    if (info.registrationState !== 'registered') continue
    const parsed = parseExamDateText(info.date)
    if (!parsed) continue

    const resolvedSubjectCode = subjectCode ?? 'Unknown subject'
    entries.push({
      id: `registered:${resolvedSubjectCode}:${parsed.day}:${parsed.time}`,
      subjectCode: resolvedSubjectCode,
      rawDate: info.date,
      parsed,
      type: info.type,
      courseCode: info.courseCode,
    })
  }

  return entries.sort(compareEntries)
}

function dayKey(year: number, month: number, day: number): string {
  return `${year}-${pad2(month)}-${pad2(day)}`
}

export function renderExamCalendar(
  entries: ExamCalendarEntry[],
  now: Date = new Date(),
): HTMLElement | null {
  if (entries.length === 0) return null

  const today = todayKey(now)
  const entriesByDay = groupByDay(entries)
  let { year, month } = getInitialMonth(entries, now)
  let selectedDay =
    entries.find((entry) => entry.parsed.day >= today)?.parsed.day ?? entries[0]?.parsed.day

  const title = el('div', { class: 'npu-cal-title' })
  const prevBtn = el('button', { class: 'npu-icon-btn', text: '\u2039', title: 'Previous month' })
  const nextBtn = el('button', { class: 'npu-icon-btn', text: '\u203A', title: 'Next month' })
  prevBtn.type = 'button'
  nextBtn.type = 'button'
  const grid = el('div', { class: 'npu-cal-grid' })
  const details = el('div', { class: 'npu-cal-details' })

  const root = el('div', { class: 'npu-stack' }, [
    el('div', { class: 'npu-section-label', text: 'Registered exams' }),
    card([el('div', { class: 'npu-cal-head' }, [title, prevBtn, nextBtn]), grid, details]),
  ])

  function renderDetails(): void {
    clearChildren(details)
    const dayEntries = selectedDay ? (entriesByDay.get(selectedDay) ?? []) : []
    if (dayEntries.length === 0) {
      details.appendChild(row(el('span', { class: 'npu-footnote', text: 'No exam selected.' })))
      return
    }

    for (const entry of dayEntries) {
      details.appendChild(
        row(
          el('span', { class: 'npu-row-title npu-inline' }, [
            el('span', { class: 'npu-text-strong npu-mono', text: entry.parsed.time }),
            el('span', {
              text: `${entry.subjectCode}${entry.courseCode ? ` (${entry.courseCode})` : ''}`,
            }),
          ]),
          el('span', {
            class: 'npu-footnote npu-text-ok',
            text: 'Registered',
          }),
        ),
      )
    }
  }

  function renderMonth(): void {
    title.textContent = `${MONTH_LABELS[month - 1]} ${year}`
    clearChildren(grid)

    for (const label of WEEKDAY_LABELS) {
      grid.appendChild(el('div', { class: 'npu-cal-weekday', text: label }))
    }
    for (let i = 0; i < getMonthStartOffset(year, month); i++) {
      grid.appendChild(el('div'))
    }

    for (let day = 1; day <= getDaysInMonth(year, month); day++) {
      const key = dayKey(year, month, day)
      const dayEntries = entriesByDay.get(key) ?? []
      const classes = ['npu-cal-day']
      if (dayEntries.length === 0) classes.push('is-muted')
      if (selectedDay === key) classes.push('is-selected')
      if (today === key) classes.push('is-today')

      const marks = el('span', { class: 'npu-cal-marks' }, [
        dayEntries.length > 0 && el('span', { class: 'npu-cal-mark is-registered' }),
      ])
      const btn = el('button', { class: classes.join(' ') }, [
        el('span', { text: `${day}` }),
        marks,
      ])
      btn.type = 'button'
      btn.title = dayEntries.map((entry) => `${entry.parsed.time} ${entry.subjectCode}`).join('\n')
      btn.addEventListener('click', () => {
        selectedDay = key
        renderMonth()
        renderDetails()
      })
      grid.appendChild(btn)
    }
  }

  prevBtn.addEventListener('click', () => {
    month--
    if (month < 1) {
      month = 12
      year--
    }
    renderMonth()
  })

  nextBtn.addEventListener('click', () => {
    month++
    if (month > 12) {
      month = 1
      year++
    }
    renderMonth()
  })

  renderMonth()
  renderDetails()
  return root
}
