import { getApi, getIsEnrolling } from './state'
import { loadSelections, clearSelections, removeSingleSubject } from './storage'
import { saveCurrentSelections } from './save'
import { loadStoredSelections } from './load'
import { loadAndEnroll, quickEnrollAll } from './enroll'
import { enrollPlannedCourses } from './planner-enroll'
import { clearCoursePreview, previewPlannedCourses, previewSavedCourses } from './preview'
import { isDebugEnabled } from '../../utils/debug'
import { button, card, disclosure, el, footnote, row } from '../../ui/dom'

function logged(label: string, action: () => Promise<unknown>): () => void {
  return () => {
    action().catch((err) => getApi()?.logger.error(`${label} failed:`, err))
  }
}

function guardedEnroll(label: string, action: () => Promise<unknown>): () => void {
  const run = logged(label, action)
  return () => {
    if (!getIsEnrolling()) run()
  }
}

function renderSavedSelections(selections: Record<string, string[]>): HTMLElement {
  return el(
    'div',
    { class: 'npu-card' },
    Object.entries(selections).map(([subject, courses]) => {
      const remove = el('button', {
        class: 'npu-remove',
        text: '\u2212',
        title: `Remove saved courses for ${subject}`,
      })
      remove.type = 'button'
      remove.addEventListener(
        'click',
        logged('remove subject', () => removeSingleSubject(subject).then(() => renderModuleUI())),
      )
      return row(
        el('span', { class: 'npu-row-title' }, [
          el('div', { class: 'npu-text-strong', text: subject }),
          el('div', { class: 'npu-footnote', text: courses.join(', ') }),
        ]),
        remove,
      )
    }),
  )
}

/**
 * Build and set the module content for the unified status panel.
 * The timetable planner is the primary workflow; local saves are the fallback.
 */
export async function renderModuleUI(): Promise<void> {
  const api = getApi()
  if (!api) return

  clearCoursePreview()

  const selections = await loadSelections()
  const subjectCount = Object.keys(selections).length
  const courseCount = Object.values(selections).reduce((sum, arr) => sum + arr.length, 0)
  const hasStored = subjectCount > 0

  const planner = card(
    [
      el('div', { class: 'npu-text-strong', text: 'Timetable planner' }),
      el('div', { class: 'npu-inline' }, [
        button('Preview Planner', {
          small: true,
          title:
            'Open Neptun timetable planner list view and highlight its exact planned courses without changing selections or enrolling',
          onClick: logged('planner preview', () => previewPlannedCourses()),
        }),
        button('Enroll Planner', {
          variant: 'filled',
          small: true,
          title:
            'Immediately revalidate the exact timetable-planner courses, then click every valid visible enrollment button sequentially',
          onClick: guardedEnroll('planner enrollment', () => enrollPlannedCourses()),
        }),
        button('Clear Preview', {
          variant: 'plain',
          small: true,
          onClick: () => {
            clearCoursePreview()
            api.statusPanel.addMessage('info', 'Course preview cleared.')
          },
        }),
      ]),
      footnote(
        'Put exact courses in Neptun’s timetable planner, then Preview Planner. Enroll Planner starts immediately, never changes planner or course selections, and continues through every still-valid subject. Disable Neptun’s own registration popup first. Privacy-safe diagnostics are always logged under [NPU:planner].',
      ),
    ],
    { padded: true, class: 'npu-stack' },
  )

  const localActions = el('div', { class: 'npu-inline' }, [
    button('Save Local', {
      small: true,
      title: 'Save selections from the currently loaded subject list as a local fallback',
      onClick: logged('save selections', () => saveCurrentSelections()),
    }),
  ])

  if (hasStored) {
    localActions.append(
      button('Load', {
        small: true,
        onClick: logged('load selections', () => loadStoredSelections()),
      }),
      button('Preview Saved', {
        small: true,
        title:
          'Expand saved subjects and highlight matches without clicking course or enrollment controls',
        onClick: logged('course preview', () => previewSavedCourses()),
      }),
      button('Local Load + Enroll', {
        variant: 'tinted',
        small: true,
        title:
          'Fallback: load locally saved courses from the subject list, then enroll each subject',
        onClick: guardedEnroll('load & enroll', () => loadAndEnroll()),
      }),
      button('Enroll Selected', {
        variant: 'tinted',
        small: true,
        title: 'Enroll subjects with courses already selected',
        onClick: guardedEnroll('quick enroll', () => quickEnrollAll()),
      }),
      button('Clear Saved', {
        variant: 'danger',
        small: true,
        onClick: logged('clear selections', () => handleClear()),
      }),
    )
  }

  const local = card([
    disclosure(
      el('span', { class: 'npu-row-title' }, [
        el('div', { text: 'Local fallback' }),
        el('div', {
          class: 'npu-footnote',
          text: hasStored
            ? `${subjectCount} subjects, ${courseCount} courses saved`
            : 'Local buttons are the fallback when the planner is empty.',
        }),
      ]),
      [
        el('div', { class: 'npu-stack' }, [
          hasStored && renderSavedSelections(selections),
          localActions,
          hasStored && footnote('Local buttons are the fallback when the planner is empty.'),
        ]),
      ],
      hasStored,
    ),
  ])

  const container = el('div', { class: 'npu-stack' }, [
    el('div', { class: 'npu-heading', text: 'Course Store' }),
    planner,
    local,
    isDebugEnabled() &&
      footnote(
        `Stored subjects: ${subjectCount} | Stored courses: ${courseCount} · Course Rush turns off after a run starts.`,
      ),
  ])

  api.statusPanel.setModuleContentElement(container)
}

async function handleClear(): Promise<void> {
  const api = getApi()
  await clearSelections()
  clearCoursePreview()
  api?.logger.info('cleared all stored course selections')
  api?.statusPanel.addMessage('info', 'All stored selections cleared.')
  await renderModuleUI()
}
