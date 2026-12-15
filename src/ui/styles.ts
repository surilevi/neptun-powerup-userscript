/**
 * The one stylesheet for everything NPU draws.
 *
 * Apple-style system: system font, translucent material, grouped inset cards,
 * iOS switches and filled/tinted/gray buttons. Light and dark follow the OS.
 * Panel rules are scoped under `.npu`; the few classes NPU puts on Neptun's own
 * rows (`npu-row-*`) are prefixed so they cannot collide with the portal.
 */
export const NPU_STYLE_ID = 'npu-styles'

const CSS = `
.npu, .npu-overlay {
  --npu-font: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif;
  --npu-material: rgba(246, 246, 248, 0.82);
  --npu-card: rgba(255, 255, 255, 0.92);
  --npu-label: #1d1d1f;
  --npu-secondary: rgba(60, 60, 67, 0.62);
  --npu-tertiary: rgba(60, 60, 67, 0.34);
  --npu-separator: rgba(60, 60, 67, 0.14);
  --npu-fill: rgba(118, 118, 128, 0.12);
  --npu-fill-strong: rgba(118, 118, 128, 0.2);
  --npu-blue: #007aff;
  --npu-green: #34c759;
  --npu-orange: #ff9500;
  --npu-red: #ff3b30;
  --npu-shadow: 0 24px 60px -18px rgba(0, 0, 0, 0.32), 0 0 0 0.5px rgba(0, 0, 0, 0.1);
  --npu-radius: 18px;
  --npu-radius-card: 12px;
  font-family: var(--npu-font);
  font-size: 13px;
  line-height: 1.38;
  letter-spacing: -0.005em;
  color: var(--npu-label);
  -webkit-font-smoothing: antialiased;
  text-align: left;
}
@media (prefers-color-scheme: dark) {
  .npu, .npu-overlay {
    --npu-material: rgba(30, 30, 32, 0.82);
    --npu-card: rgba(58, 58, 60, 0.72);
    --npu-label: #f5f5f7;
    --npu-secondary: rgba(235, 235, 245, 0.62);
    --npu-tertiary: rgba(235, 235, 245, 0.3);
    --npu-separator: rgba(84, 84, 88, 0.6);
    --npu-fill: rgba(118, 118, 128, 0.24);
    --npu-fill-strong: rgba(118, 118, 128, 0.36);
    --npu-blue: #0a84ff;
    --npu-green: #30d158;
    --npu-orange: #ff9f0a;
    --npu-red: #ff453a;
    --npu-shadow: 0 24px 60px -18px rgba(0, 0, 0, 0.7), 0 0 0 0.5px rgba(255, 255, 255, 0.12);
  }
}
.npu *, .npu-overlay * { box-sizing: border-box; font-family: inherit; letter-spacing: inherit; }
.npu button, .npu input, .npu-overlay button { font: inherit; margin: 0; }

/* ---------- Root, badge, panel ---------- */
.npu { position: fixed; right: 18px; bottom: 18px; z-index: 99999; }
.npu.npu-floating { bottom: 76px; z-index: 99998; }
.npu-floating .npu-btn { box-shadow: var(--npu-shadow); padding: 8px 14px; border-radius: 980px; }
.npu-material {
  background: var(--npu-material);
  -webkit-backdrop-filter: saturate(180%) blur(24px);
  backdrop-filter: saturate(180%) blur(24px);
  box-shadow: var(--npu-shadow);
}
.npu-badge {
  width: 46px; height: 46px; border-radius: 50%;
  display: flex; align-items: center; justify-content: center;
  cursor: pointer; position: relative; user-select: none;
  transition: transform 0.2s cubic-bezier(0.2, 0.8, 0.2, 1);
}
.npu-badge:hover { transform: scale(1.06); }
.npu-badge-label { font-size: 11px; font-weight: 700; color: var(--npu-blue); letter-spacing: 0.02em; }
.npu-badge .npu-dot { position: absolute; top: 5px; right: 5px; }
.npu-badge.is-armed { animation: npu-armed 2.4s ease-in-out infinite; }
@keyframes npu-armed {
  0%, 100% { box-shadow: var(--npu-shadow), 0 0 0 0 rgba(0, 122, 255, 0.35); }
  50% { box-shadow: var(--npu-shadow), 0 0 0 7px rgba(0, 122, 255, 0); }
}
.npu-panel {
  width: 360px; max-height: min(76vh, 680px);
  border-radius: var(--npu-radius);
  display: flex; flex-direction: column; overflow: hidden;
  animation: npu-in 0.22s cubic-bezier(0.2, 0.8, 0.2, 1);
}
@keyframes npu-in { from { opacity: 0; transform: translateY(8px) scale(0.98); } to { opacity: 1; transform: none; } }
.npu-panel[hidden], .npu-badge[hidden], .npu [hidden] { display: none !important; }
.npu-header {
  display: flex; align-items: center; gap: 8px;
  padding: 14px 14px 10px 16px; flex-shrink: 0;
}
.npu-title { flex: 1; font-size: 15px; font-weight: 600; letter-spacing: -0.015em; }
.npu-pill {
  font-size: 11px; font-weight: 500; color: var(--npu-secondary);
  background: var(--npu-fill); border-radius: 980px; padding: 1px 7px;
}
.npu-icon-btn {
  width: 26px; height: 26px; border-radius: 50%; border: 0; cursor: pointer;
  background: var(--npu-fill); color: var(--npu-secondary);
  display: inline-flex; align-items: center; justify-content: center;
  font-size: 13px; line-height: 1; padding: 0;
  transition: background 0.15s;
}
.npu-icon-btn:hover { background: var(--npu-fill-strong); color: var(--npu-label); }
.npu-body { overflow-y: auto; padding: 0 12px 12px; display: flex; flex-direction: column; gap: 10px; }
.npu-body > * { flex-shrink: 0; }
.npu-body::-webkit-scrollbar { width: 6px; }
.npu-body::-webkit-scrollbar-thumb { background: var(--npu-tertiary); border-radius: 3px; }

/* ---------- Dots ---------- */
.npu-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--npu-green); flex-shrink: 0; }
.npu-dot.is-warn { background: var(--npu-orange); }
.npu-dot.is-error { background: var(--npu-red); }
.npu-dot.is-idle { background: var(--npu-tertiary); }

/* ---------- Grouped cards and list rows ---------- */
.npu-card { background: var(--npu-card); border-radius: var(--npu-radius-card); overflow: hidden; }
.npu-card.is-padded { padding: 10px 12px; }
.npu-card.is-warning { background: color-mix(in srgb, var(--npu-orange) 14%, var(--npu-card)); }
.npu-row {
  display: flex; align-items: center; gap: 10px;
  min-height: 40px; padding: 8px 12px; position: relative;
}
.npu-row + .npu-row::before {
  content: ''; position: absolute; top: 0; left: 12px; right: 0;
  border-top: 0.5px solid var(--npu-separator);
}
.npu-row-title { flex: 1; min-width: 0; }
.npu-row-value { color: var(--npu-secondary); font-variant-numeric: tabular-nums; }
.npu-section-label {
  font-size: 11px; font-weight: 500; text-transform: uppercase; letter-spacing: 0.04em;
  color: var(--npu-secondary); padding: 2px 12px 0;
}
.npu-heading { font-size: 15px; font-weight: 600; letter-spacing: -0.015em; margin: 2px 2px 0; }
.npu-footnote { font-size: 11px; color: var(--npu-secondary); line-height: 1.4; }
.npu-text-strong { font-weight: 600; }
.npu-text-ok { color: var(--npu-green); }
.npu-text-warn { color: var(--npu-orange); }
.npu-text-error { color: var(--npu-red); }
.npu-mono { font-variant-numeric: tabular-nums; }
.npu-stack { display: flex; flex-direction: column; gap: 8px; }
.npu-inline { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.npu-inline > .npu-grow { flex: 1; }
.npu-split { display: flex; align-items: center; justify-content: space-between; gap: 8px; }

/* ---------- Buttons ---------- */
.npu-btn {
  border: 0; cursor: pointer; border-radius: 8px;
  padding: 6px 12px; font-size: 13px; font-weight: 500; line-height: 1.2;
  display: inline-flex; align-items: center; justify-content: center; gap: 4px;
  transition: filter 0.15s, opacity 0.15s, background 0.15s;
  white-space: nowrap;
}
.npu-btn:hover { filter: brightness(1.06); }
.npu-btn:active { filter: brightness(0.92); }
.npu-btn:disabled { opacity: 0.45; cursor: default; filter: none; }
.npu-btn.is-small { padding: 4px 10px; font-size: 12px; border-radius: 7px; }
.npu-btn.is-block { width: 100%; }
.npu-btn.is-filled { background: var(--npu-blue); color: #fff; }
.npu-btn.is-tinted { background: color-mix(in srgb, var(--npu-blue) 15%, transparent); color: var(--npu-blue); }
.npu-btn.is-gray { background: var(--npu-fill); color: var(--npu-label); }
.npu-btn.is-danger { background: color-mix(in srgb, var(--npu-red) 13%, transparent); color: var(--npu-red); }
.npu-btn.is-plain { background: transparent; color: var(--npu-blue); padding-left: 4px; padding-right: 4px; }
.npu-btn.is-warning { background: var(--npu-orange); color: #fff; }
.npu-remove {
  width: 20px; height: 20px; border-radius: 50%; border: 0; cursor: pointer; padding: 0;
  background: var(--npu-red); color: #fff; font-size: 14px; line-height: 20px; font-weight: 600;
  flex-shrink: 0;
}

/* ---------- iOS switch ---------- */
.npu-switch { position: relative; display: inline-flex; flex-shrink: 0; cursor: pointer; }
.npu-switch input { position: absolute; opacity: 0; width: 0; height: 0; }
.npu-switch-track {
  width: 42px; height: 26px; border-radius: 13px; background: var(--npu-fill-strong);
  transition: background 0.25s; position: relative;
}
.npu-switch-track::after {
  content: ''; position: absolute; top: 2px; left: 2px; width: 22px; height: 22px; border-radius: 50%;
  background: #fff; box-shadow: 0 2px 6px rgba(0, 0, 0, 0.18), 0 0 0 0.5px rgba(0, 0, 0, 0.04);
  transition: transform 0.25s cubic-bezier(0.3, 0.7, 0.3, 1);
}
.npu-switch input:checked + .npu-switch-track { background: var(--npu-green); }
.npu-switch input:checked + .npu-switch-track::after { transform: translateX(16px); }
.npu-switch input:focus-visible + .npu-switch-track { outline: 2px solid var(--npu-blue); outline-offset: 2px; }

/* ---------- Inputs ---------- */
.npu-input {
  border: 0; border-radius: 8px; background: var(--npu-fill); color: var(--npu-label);
  padding: 7px 10px; font-size: 13px; min-width: 0; width: 100%;
  font-variant-numeric: tabular-nums; color-scheme: light dark;
}
.npu-input:focus { outline: 2px solid color-mix(in srgb, var(--npu-blue) 55%, transparent); }

/* ---------- Activity feed ---------- */
.npu-activity .npu-row { min-height: 0; padding: 7px 12px; align-items: flex-start; font-size: 12px; }
.npu-activity-icon {
  width: 16px; height: 16px; border-radius: 50%; flex-shrink: 0; margin-top: 1px;
  display: inline-flex; align-items: center; justify-content: center;
  font-size: 9px; font-weight: 700; color: #fff; background: var(--npu-green);
}
.npu-activity-icon.is-warn { background: var(--npu-orange); }
.npu-activity-icon.is-error { background: var(--npu-red); }
.npu-activity-text { flex: 1; word-break: break-word; }
.npu-activity-time { font-size: 11px; color: var(--npu-tertiary); font-variant-numeric: tabular-nums; flex-shrink: 0; }

/* ---------- Status line with leading dot ---------- */
.npu-status { display: flex; gap: 8px; align-items: flex-start; font-size: 12px; }
.npu-status .npu-dot { margin-top: 4px; }

/* ---------- Disclosure ---------- */
.npu-disclosure > summary {
  list-style: none; cursor: pointer; display: flex; align-items: center; gap: 8px;
  padding: 9px 12px; user-select: none;
}
.npu-disclosure > summary::-webkit-details-marker { display: none; }
.npu-disclosure > summary::after {
  content: '\\203A'; margin-left: auto; color: var(--npu-tertiary); font-size: 18px; line-height: 1;
  transition: transform 0.2s;
}
.npu-disclosure[open] > summary::after { transform: rotate(90deg); }
.npu-disclosure-body { padding: 0 12px 10px; }

/* ---------- Color swatches ---------- */
.npu-swatch {
  width: 22px; height: 22px; border-radius: 50%; border: 0; cursor: pointer; padding: 0;
  box-shadow: inset 0 0 0 0.5px rgba(0, 0, 0, 0.15); transition: transform 0.15s;
}
.npu-swatch.is-active { box-shadow: 0 0 0 2px var(--npu-card), 0 0 0 4px var(--npu-blue); }

/* ---------- Calendar ---------- */
.npu-cal-head { display: flex; align-items: center; gap: 6px; padding: 10px 12px 6px; }
.npu-cal-title { flex: 1; font-weight: 600; }
.npu-cal-grid { display: grid; grid-template-columns: repeat(7, 1fr); gap: 2px; padding: 0 8px 6px; }
.npu-cal-weekday { font-size: 10px; font-weight: 600; color: var(--npu-tertiary); text-align: center; padding: 2px 0; }
.npu-cal-day {
  height: 32px; border: 0; background: transparent; color: var(--npu-label); cursor: pointer; padding: 0;
  display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 1px;
  font-size: 13px; font-variant-numeric: tabular-nums; border-radius: 50%;
}
.npu-cal-day > span:first-child { width: 26px; height: 26px; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center; }
.npu-cal-day.is-muted { color: var(--npu-tertiary); }
.npu-cal-day.is-today > span:first-child { color: var(--npu-red); font-weight: 600; }
.npu-cal-day.is-selected > span:first-child { background: var(--npu-blue); color: #fff; font-weight: 600; }
.npu-cal-day.is-today.is-selected > span:first-child { background: var(--npu-red); }
.npu-cal-marks { display: flex; gap: 2px; height: 4px; }
.npu-cal-mark { width: 4px; height: 4px; border-radius: 50%; background: var(--npu-blue); }
.npu-cal-mark.is-registered { background: var(--npu-green); }
.npu-cal-details { border-top: 0.5px solid var(--npu-separator); max-height: 120px; overflow-y: auto; }

/* ---------- Consent sheet ---------- */
.npu-overlay {
  position: fixed; inset: 0; z-index: 999999; display: flex; align-items: center; justify-content: center;
  background: rgba(0, 0, 0, 0.28);
  -webkit-backdrop-filter: blur(6px); backdrop-filter: blur(6px);
}
.npu-sheet { width: min(400px, 92vw); border-radius: 22px; padding: 22px 20px 16px; }
.npu-sheet-title { font-size: 20px; font-weight: 700; text-align: center; letter-spacing: -0.02em; }
.npu-sheet ul { margin: 12px 0; padding: 0; list-style: none; }
.npu-sheet li { padding: 8px 0 8px 22px; position: relative; font-size: 13px; }
.npu-sheet li::before { content: '\\2022'; position: absolute; left: 6px; color: var(--npu-orange); font-weight: 700; }
.npu-sheet-actions { display: flex; flex-direction: column; gap: 8px; margin-top: 14px; }
.npu-sheet-actions .npu-btn { padding: 10px 12px; font-size: 15px; border-radius: 12px; }

/* ---------- Things NPU adds to Neptun's own tables & preview overlays ---------- */
.npu-row-save-slot { position: absolute; top: 8px; right: 8px; z-index: 3; }
.npu-row-save {
  font: 500 11px/1.2 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
  border: 0; border-radius: 980px; padding: 3px 9px; cursor: pointer;
  background: rgba(0, 122, 255, 0.12); color: #007aff; transition: background 0.15s;
}
.npu-row-save:hover { background: rgba(0, 122, 255, 0.2); }
.npu-row-save.is-saved { background: #007aff; color: #fff; }
tr.npu-row-highlight { background-color: rgba(0, 122, 255, 0.06) !important; box-shadow: inset 3px 0 0 #007aff; }
[data-npu-course-preview="subject"] { outline: 2px solid #4f8cff !important; outline-offset: 2px !important; }
[data-npu-course-preview="unavailable-subject"] { outline: 2px solid #d64545 !important; outline-offset: 2px !important; }
[data-npu-course-preview="course"], [data-npu-exam-preview="row"] {
  box-shadow: inset 4px 0 0 #4f8cff !important; background: rgba(79, 140, 255, 0.12) !important;
}
[data-npu-course-preview="selected-course"] {
  box-shadow: inset 4px 0 0 #22a06b !important; background: rgba(34, 160, 107, 0.14) !important;
}
[data-npu-course-preview="enrollment-button"], [data-npu-exam-preview="enrollment-button"] {
  outline: 3px solid #ffb020 !important; outline-offset: 2px !important;
}
[data-npu-exam-preview="unavailable-row"] {
  box-shadow: inset 4px 0 0 #d64545 !important; background: rgba(214, 69, 69, 0.12) !important;
}
[data-npu-course-preview="unavailable-enrollment-button"], [data-npu-exam-preview="unavailable-enrollment-button"] {
  outline: 3px solid #d64545 !important; outline-offset: 2px !important;
}
`

export function ensureStyles(doc: Document = document): void {
  if (doc.getElementById(NPU_STYLE_ID)) return
  const style = doc.createElement('style')
  style.id = NPU_STYLE_ID
  style.textContent = CSS
  ;(doc.head ?? doc.documentElement).appendChild(style)
}
