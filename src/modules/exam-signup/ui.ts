import { getApi } from './state'
import {
  getSubjectCode,
  getSubjectName,
  getExamRows,
  getRowSubjectCode,
  parseExamRow,
  highlightSavedRow,
  clearHighlights,
  addSaveButtonsToRows,
  watchTableForReRenders,
} from './dom'
import { buildRegisteredExamCalendarEntries, renderExamCalendar } from './calendar'
import { loadPreferences, savePreferences } from './storage'
import { autoEnrollSaved } from './enroll'
import { clearExamPreview, previewSavedExams } from './preview'
import { isDebugEnabled } from '../../utils/debug'
import { noteSavedTargetCount, renderRushScheduleBlock } from './rush-timer'
import { button, card, disclosure, el, footnote, row } from '../../ui/dom'
import type { ExamPreferences } from './state'

async function savePreferredExam(
  subjectCode: string,
  date: string,
  type: string,
  courseCode: string,
): Promise<void> {
  const api = getApi()
  const prefs = await loadPreferences()
  prefs[subjectCode] = { date, type, courseCode }
  await savePreferences(prefs)
  api?.logger.info(`saved exam preference for ${subjectCode}: ${date}`)
  api?.statusPanel.addMessage('info', `Saved exam date: ${date}`)
  await renderModuleUI()
}

async function clearPreference(subjectCode: string): Promise<void> {
  const api = getApi()
  const prefs = await loadPreferences()
  delete prefs[subjectCode]
  await savePreferences(prefs)
  api?.logger.info(`cleared exam preference for ${subjectCode}`)
  api?.statusPanel.addMessage('info', 'Saved exam date cleared.')
  clearHighlights()
  clearExamPreview()
  await renderModuleUI()
}

function logged(label: string, action: () => Promise<unknown>): () => void {
  return () => {
    action().catch((err) => getApi()?.logger.error(`${label} failed:`, err))
  }
}

function renderCurrentSubjectCard(subjectCode: string, date: string): HTMLElement {
  return card([
    row(
      el('span', { class: 'npu-row-title' }, [
        el('div', { class: 'npu-footnote', text: subjectCode }),
        el('div', { class: 'npu-text-strong', text: date }),
      ]),
      el('span', { class: 'npu-inline' }, [
        button('Try Enroll', {
          variant: 'filled',
          small: true,
          title: 'Click Felvétel for the saved exam date now',
          onClick: logged('auto-enroll', () => autoEnrollSaved()),
        }),
        button('Clear', {
          variant: 'danger',
          small: true,
          onClick: logged('clear', () => clearPreference(subjectCode)),
        }),
      ]),
    ),
  ])
}

function renderSavedList(prefs: ExamPreferences, currentCode: string | null): HTMLElement {
  const entries = Object.entries(prefs)
  return card([
    disclosure(
      [
        el('span', { class: 'npu-row-title', text: 'Saved exams' }),
        el('span', { class: 'npu-row-value', text: `${entries.length}` }),
      ],
      entries.map(([code, pref]) => {
        const remove = el('button', {
          class: 'npu-remove',
          text: '−',
          title: `Remove saved exam for ${code}`,
        })
        remove.type = 'button'
        remove.addEventListener(
          'click',
          logged('clear', () => clearPreference(code)),
        )
        return el('div', { class: 'npu-row' }, [
          remove,
          el('span', { class: 'npu-row-title' }, [
            el('div', {
              class: code === currentCode ? 'npu-text-strong' : '',
              text: pref.date,
            }),
            el('div', { class: 'npu-footnote', text: code }),
          ]),
        ])
      }),
    ),
  ])
}

export async function renderModuleUI(): Promise<void> {
  const api = getApi()
  if (!api) return

  clearExamPreview()

  const subjectCode = getSubjectCode()
  const subjectName = getSubjectName()
  const prefs = await loadPreferences()
  const currentPref = subjectCode ? prefs[subjectCode] : null
  const savedCount = Object.keys(prefs).length
  noteSavedTargetCount(savedCount)

  const container = el('div', { class: 'npu-stack' }, [
    el('div', { class: 'npu-heading', text: 'Exam Planner' }),
    renderRushScheduleBlock(),
  ])

  if (currentPref && subjectCode) {
    container.appendChild(renderCurrentSubjectCard(subjectCode, currentPref.date))
    highlightSavedRow(currentPref)
  }

  if (savedCount > 0) {
    container.appendChild(renderSavedList(prefs, subjectCode))
    container.appendChild(
      el('div', { class: 'npu-inline' }, [
        button('Preview Saved', {
          small: true,
          title: 'Highlight saved exam matches and enrollment buttons without clicking',
          onClick: logged('exam preview', () => previewSavedExams()),
        }),
        button('Clear Preview', {
          variant: 'plain',
          small: true,
          onClick: () => {
            clearExamPreview()
            api.statusPanel.addMessage('info', 'Exam preview cleared.')
          },
        }),
      ]),
    )
  } else {
    container.appendChild(footnote('Use Save under an exam date to remember it.'))
  }

  const calendar = renderExamCalendar(
    buildRegisteredExamCalendarEntries(
      getExamRows().map((examRow) => ({
        info: parseExamRow(examRow),
        subjectCode: getRowSubjectCode(examRow) ?? subjectCode,
      })),
    ),
  )
  if (calendar) container.appendChild(calendar)

  const onSave = (sc: string, date: string, type: string, courseCode: string): void => {
    savePreferredExam(sc, date, type, courseCode).catch((err) =>
      api.logger.error('save exam pref failed:', err),
    )
  }
  const injectionStats = addSaveButtonsToRows(subjectCode, onSave, prefs)
  // Angular re-renders the table at will; put the Save buttons back each time.
  watchTableForReRenders(subjectCode, onSave)

  if (isDebugEnabled()) {
    container.appendChild(
      footnote(
        [
          `Rows detected: ${injectionStats.rowCount} | Save buttons injected: ${injectionStats.addedCount}`,
          subjectCode
            ? `Current subject: ${subjectCode}`
            : 'Exam Rush scans visible subject tables for saved targets.',
          subjectName ? `Subject: ${subjectName}` : '',
        ]
          .filter(Boolean)
          .join(' · '),
      ),
    )
  }

  api.statusPanel.setModuleContentElement(container)
}
