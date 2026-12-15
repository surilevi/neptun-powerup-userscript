# Parked Ideas

Features explored during development that are intentionally left out of the current release to keep the userscript simple and focused.

## Saved Exams Overlaid in the Exam Calendar

- **Idea**: Show locally saved (not yet registered) exam dates alongside registered exams in the compact `Exam Planner` calendar, using a distinct dot color and label (`Saved` vs `Registered`), with registered entries taking precedence when both exist for the same subject/date/time.
- **Why parked**: The v3.6.0 release focuses on the live-tested `Timed Exam Rush` workflow and keeping the panel compact; saved exams already have their own collapsible list above the calendar.
- **Re-entry point**: `src/modules/exam-signup/calendar.ts` (`renderExamCalendar` / `buildRegisteredExamCalendarEntries`) and `src/modules/exam-signup/ui.ts`.
