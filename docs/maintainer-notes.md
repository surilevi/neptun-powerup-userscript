# Maintainer Notes

Things worth remembering between releases. Not user documentation.

## Version numbers

- **3.6.0 is the public release that follows 3.5.2.** During the December 2026 exam-registration work, development builds **3.7.0–3.7.3** were installed by hand on the maintainer's own Tampermonkey (built from the uncommitted working tree before the release was cleaned up and renumbered).
- Tampermonkey never "updates" to a lower version. A copy that has any 3.7.x installed stays on it until it is reinstalled from the raw `dist/npu.user.js` link on `main`.
- **The next public release must be numbered above 3.7.3** (e.g. 3.8.0), so that every copy, including those 3.7.x builds, picks it up automatically.

## Neptun 2026.2.20 facts (measured live, December 2026)

Build: `Verzió: 2026.2.20 (2026. 11. 04. 12:50:15)`, BME student portal.

### Exam registration

- `Felvétel` is rendered for every exam that has not happened yet, whether or not the registration window is open. Clicking it posts `ExamRegistration/SignUpForExam` (`{ examId, courseId }`) immediately; there is **no confirmation dialog**.
- No per-exam window was set (`Egyedi jelentkezés kezdete: -`); the faculty-wide opening time applies.
- Outside the window the server answers HTTP 500 in ~30 ms with the toast _"Sikertelen — A vizsgajelentkezés nem engedélyezett. Nincs vizsgajelentkezési időszak!"_
- Neptun handles **one sign-up at a time**: clicks on other exams while a request is in flight are silently ignored (no request, no error). Parallel clicking through the UI is not possible.
- Each accepted click blocks the page for ~0.4–0.5 s (Neptun's own click handling).
- The browser's resource-timing entry for the response (what `waitForRequestComplete` observes) arrives ~0.9–1.1 s after the click, although the response itself is back after ~0.04 s.

### Notifications

- Result toasts live in `neptun-push-notifications`, one `neptun-push-notification-item` per message, between an "Értesítések" header and an "Összes értesítés megnyitása" footer. The tray accumulates and does not auto-dismiss.
- A toast appears ~0.4 s after the click on a fresh page, but 1–2 s once the tray holds a few dozen items: Neptun re-renders the whole tray.

### Clock

- Neptun's static files and its API are served with clocks about 1 s apart.
- Successive estimates from the API's `Date` header drift by ~0.5 s within seconds, so it is no sub-second reference. Timed Exam Rush therefore only corrects a local clock that is at least 2 s off and relies on its retry window for the rest.

## Neptun 2026.3.6 (built 2026-12-09, checked live 2026-12-15)

- Exam registration page: unchanged for NPU (rows, subject codes, `Leadás`, notification tray). Adds a "Vizsganaptár" button.
- Course planner header: the subject code sits in its own `<span>`, followed by a planner count badge. `textContent` glues them (`BMEVIHVAS00` + `1` → `BMEVIHVAS001`); read header text with node boundaries (`readSpacedText`).
- Neptun's course-registration confirmation popup ("Tárgyfelvétel megerősítése", Mégse / Megerősítés) is a `[role="dialog"]` inside `.cdk-overlay-container` and `.cdk-global-overlay-wrapper`, both `pointer-events: none`; the dialog itself is `auto`. Visibility checks must not judge `pointer-events` on ancestors.
