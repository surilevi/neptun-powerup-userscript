// ==UserScript==
// @name         Neptun PowerUp! Userscript
// @namespace    https://github.com/surilevi/neptun-powerup-userscript
// @version      3.6.0
// @author       surilevi
// @description  Neptun PowerUp! userscript for course and exam workflows
// @license      MIT
// @icon         https://www.google.com/s2/favicons?sz=64&domain=neptun.net
// @homepage     https://github.com/surilevi/neptun-powerup-userscript#readme
// @homepageURL  https://github.com/surilevi/neptun-powerup-userscript#readme
// @source       https://github.com/surilevi/neptun-powerup-userscript.git
// @supportURL   https://github.com/surilevi/neptun-powerup-userscript/issues
// @downloadURL  https://github.com/surilevi/neptun-powerup-userscript/raw/main/dist/npu.user.js
// @updateURL    https://github.com/surilevi/neptun-powerup-userscript/raw/main/dist/npu.user.js
// @match        https://*/hallgato*/*
// @match        https://*/ujhallgato/*
// @grant        GM.getValue
// @grant        GM.info
// @grant        GM.setValue
// @noframes
// ==/UserScript==

(function() {
	"use strict";
	function createEventBus() {
		const handlers = new Map();
		const wildcards = new Map();
		function on(event, handler) {
			if (event.endsWith(":*")) {
				const ns = event.slice(0, -2);
				if (!wildcards.has(ns)) wildcards.set(ns, new Set());
				wildcards.get(ns).add(handler);
				return () => wildcards.get(ns)?.delete(handler);
			}
			if (!handlers.has(event)) handlers.set(event, new Set());
			handlers.get(event).add(handler);
			return () => handlers.get(event)?.delete(handler);
		}
		function off(event, handler) {
			if (event.endsWith(":*")) {
				const ns = event.slice(0, -2);
				wildcards.get(ns)?.delete(handler);
			} else handlers.get(event)?.delete(handler);
		}
		function emit(event, payload) {
			handlers.get(event)?.forEach((h) => {
				try {
					h(payload);
				} catch (err) {
					console.error("[NPU:event-bus] handler error:", err);
				}
			});
			const ns = event.split(":")[0];
			wildcards.get(ns)?.forEach((h) => {
				try {
					h(payload);
				} catch (err) {
					console.error("[NPU:event-bus] wildcard handler error:", err);
				}
			});
		}
		return {
			on,
			off,
			emit
		};
	}
	var DEBUG_STORAGE_KEY = "npu_debug";
	var DEBUG_MESSAGE_TAGS = [
		"[dom-debug]",
		"[session-debug]",
		"[enroll-debug]",
		"[exam-enroll-debug]",
		"[exam-dom-debug]",
		"[interceptor-debug]"
	];
	function isDebugEnabled() {
		try {
			return window.localStorage.getItem(DEBUG_STORAGE_KEY) === "true";
		} catch {
			return false;
		}
	}
	function isDebugMessage(args) {
		for (const arg of args) {
			if (typeof arg !== "string") continue;
			if (DEBUG_MESSAGE_TAGS.some((tag) => arg.includes(tag))) return true;
		}
		return false;
	}
	function createLogger(namespace) {
		const prefix = `[NPU:${namespace}]`;
		return {
			info: (...args) => {
				if (!isDebugEnabled()) return;
				console.log(prefix, ...args);
			},
			warn: (...args) => {
				if (!isDebugEnabled() && isDebugMessage(args)) return;
				console.warn(prefix, ...args);
			},
			error: (...args) => console.error(prefix, ...args)
		};
	}
	var writeQueue = Promise.resolve();
	function createStorageService(gm, domain) {
		async function loadAll() {
			const raw = await gm.getValue("npu3");
			if (!raw) return {};
			try {
				return JSON.parse(raw);
			} catch (err) {
				console.error("[NPU:storage] failed to parse stored data:", err);
				return {};
			}
		}
		async function saveAll(data) {
			try {
				await gm.setValue("npu3", JSON.stringify(data));
			} catch (err) {
				console.error("[NPU:storage] failed to save data:", err);
				throw err;
			}
		}
		function updateAll(mutator) {
			writeQueue = writeQueue.catch(() => void 0).then(async () => {
				const data = await loadAll();
				mutator(data);
				await saveAll(data);
			});
			return writeQueue;
		}
		return {
			async get(key) {
				return (await loadAll())[key];
			},
			async set(key, value) {
				await updateAll((data) => {
					data[key] = value;
				});
			},
			async remove(key) {
				await updateAll((data) => {
					delete data[key];
				});
			},
			async getForDomain(key) {
				return ((await loadAll())[`domain:${domain}`] ?? {})[key];
			},
			async setForDomain(key, value) {
				await updateAll((data) => {
					const domainData = data[`domain:${domain}`] ?? {};
					domainData[key] = value;
					data[`domain:${domain}`] = domainData;
				});
			},
			async setForDomainValues(values) {
				await updateAll((data) => {
					const domainData = data[`domain:${domain}`] ?? {};
					Object.assign(domainData, values);
					data[`domain:${domain}`] = domainData;
				});
			}
		};
	}
	function createModuleRegistry(bus, gmStorage, statusPanel) {
		const modules = [];
		const activated = new Set();
		let isActivating = false;
		const panel = statusPanel ?? {
			setSessionStatus: () => {},
			addMessage: () => {},
			setVersionWarning: () => {},
			setModuleContentElement: () => {},
			expand: () => {},
			collapse: () => {},
			toggle: () => {},
			isExpanded: () => false,
			getCourseRushMode: () => false,
			setCourseRushMode: () => Promise.resolve(),
			getExamRushMode: () => false,
			setExamRushMode: () => Promise.resolve(),
			getThemeSettings: () => ({
				enabled: false,
				color: "pink"
			}),
			onThemeSettingsChange: () => () => {},
			dispose: () => {}
		};
		function register(module) {
			modules.push(module);
		}
		async function activateAll(context) {
			if (isActivating) return;
			isActivating = true;
			try {
				for (const mod of modules) {
					if (activated.has(mod.id)) continue;
					if (!mod.shouldActivate(context)) continue;
					const logger = createLogger(mod.id);
					const api = {
						bus,
						storage: createStorageService(gmStorage ?? {
							getValue: async () => void 0,
							setValue: async () => {}
						}, context.domain),
						logger,
						statusPanel: panel
					};
					try {
						await mod.initialize(api);
						activated.add(mod.id);
						logger.info("activated");
					} catch (error) {
						bus.emit("module:error", {
							moduleId: mod.id,
							error
						});
						logger.error("failed to activate:", error);
					}
				}
			} finally {
				isActivating = false;
			}
		}
		function disposeAll() {
			for (const mod of modules) {
				if (!activated.has(mod.id)) continue;
				activated.delete(mod.id);
				try {
					mod.dispose?.();
				} catch (error) {
					createLogger(mod.id).error("failed to dispose:", error);
				}
			}
		}
		return {
			register,
			activateAll,
			disposeAll
		};
	}
	var STYLE_ID = "npu-theme-mode";
	var THEME_PRESETS = [
		{
			name: "Pink",
			key: "pink",
			primary: "#e91e63",
			dark: "#880e4f",
			light: "#f48fb1",
			bgTint: "#fdf2f6",
			link: "#c2185b",
			tableHeader: "#ec407a",
			footerText: "#fce4ec"
		},
		{
			name: "Purple",
			key: "purple",
			primary: "#9c27b0",
			dark: "#4a148c",
			light: "#ce93d8",
			bgTint: "#f3e5f5",
			link: "#7b1fa2",
			tableHeader: "#ab47bc",
			footerText: "#e1bee7"
		},
		{
			name: "Teal",
			key: "teal",
			primary: "#009688",
			dark: "#004d40",
			light: "#80cbc4",
			bgTint: "#e0f2f1",
			link: "#00796b",
			tableHeader: "#26a69a",
			footerText: "#b2dfdb"
		},
		{
			name: "Orange",
			key: "orange",
			primary: "#ff5722",
			dark: "#bf360c",
			light: "#ffab91",
			bgTint: "#fbe9e7",
			link: "#e64a19",
			tableHeader: "#ff7043",
			footerText: "#ffccbc"
		},
		{
			name: "Red",
			key: "red",
			primary: "#f44336",
			dark: "#b71c1c",
			light: "#ef9a9a",
			bgTint: "#ffebee",
			link: "#d32f2f",
			tableHeader: "#ef5350",
			footerText: "#ffcdd2"
		}
	];
	var DEFAULT_THEME = {
		enabled: false,
		color: "pink"
	};
	var THEME_CSS = `
/* NPU Theme Mode — accent colors via CSS custom properties */
/* Rule: ONLY color accents. Don't change backgrounds of content areas. */
/* Rule: NEVER touch #npu-status-root */

body:not(#npu-status-root) {
  background-color: var(--npu-bg-tint) !important;
}

neptun-header,
neptun-header header,
neptun-header .header,
neptun-header .header__inner {
  background-color: var(--npu-accent) !important;
  color: white !important;
}

footer {
  background-color: var(--npu-accent-dark) !important;
  color: var(--npu-footer-text) !important;
}

button[type="submit"],
button[color="primary"],
.mat-mdc-raised-button[color="primary"],
.mat-mdc-unelevated-button[color="primary"] {
  background-color: var(--npu-accent) !important;
  color: white !important;
}

table th,
.mat-mdc-header-cell {
  background-color: var(--npu-table-header) !important;
  color: white !important;
}

a:not(#npu-status-root a) {
  color: var(--npu-link) !important;
}

.mdc-checkbox--selected .mdc-checkbox__background {
  background-color: var(--npu-accent) !important;
  border-color: var(--npu-accent) !important;
}

mat-expansion-panel {
  border-left: 3px solid var(--npu-accent-light) !important;
}

::-webkit-scrollbar-thumb {
  background: var(--npu-accent-light) !important;
}

.mat-mdc-badge-content {
  background-color: var(--npu-accent) !important;
}
`;
	var api$4 = null;
	var styleElement = null;
	var unsubTheme = null;
	function getPreset(key) {
		return THEME_PRESETS.find((p) => p.key === key) ?? THEME_PRESETS[0];
	}
	function setCustomProperties(preset) {
		const root = document.documentElement;
		root.style.setProperty("--npu-accent", preset.primary);
		root.style.setProperty("--npu-accent-dark", preset.dark);
		root.style.setProperty("--npu-accent-light", preset.light);
		root.style.setProperty("--npu-bg-tint", preset.bgTint);
		root.style.setProperty("--npu-link", preset.link);
		root.style.setProperty("--npu-table-header", preset.tableHeader);
		root.style.setProperty("--npu-footer-text", preset.footerText);
	}
	function clearCustomProperties() {
		const root = document.documentElement;
		root.style.removeProperty("--npu-accent");
		root.style.removeProperty("--npu-accent-dark");
		root.style.removeProperty("--npu-accent-light");
		root.style.removeProperty("--npu-bg-tint");
		root.style.removeProperty("--npu-link");
		root.style.removeProperty("--npu-table-header");
		root.style.removeProperty("--npu-footer-text");
	}
	function inject(preset) {
		setCustomProperties(preset);
		if (document.getElementById(STYLE_ID)) return;
		styleElement = document.createElement("style");
		styleElement.id = STYLE_ID;
		styleElement.textContent = THEME_CSS;
		document.head.appendChild(styleElement);
	}
	function remove() {
		styleElement?.remove();
		styleElement = null;
		document.getElementById(STYLE_ID)?.remove();
		clearCustomProperties();
	}
	var pinkModeModule = {
		id: "pink-mode",
		name: "Theme",
		description: "Color accent theme for Neptun",
		shouldActivate(_context) {
			return true;
		},
		initialize(moduleApi) {
			api$4 = moduleApi;
			const settings = api$4.statusPanel.getThemeSettings();
			if (settings.enabled) {
				const preset = getPreset(settings.color);
				inject(preset);
				api$4.logger.info(`theme activated: ${preset.name}`);
			}
			unsubTheme = api$4.statusPanel.onThemeSettingsChange((newSettings) => {
				if (newSettings.enabled) {
					const preset = getPreset(newSettings.color);
					inject(preset);
					api$4?.logger.info(`theme changed to ${preset.name}`);
				} else {
					remove();
					api$4?.logger.info("theme deactivated");
				}
			});
		},
		dispose() {
			unsubTheme?.();
			unsubTheme = null;
			remove();
			api$4 = null;
		}
	};
	function getScriptVersion() {
		try {
			if (typeof GM !== "undefined" && GM.info?.script?.version) return GM.info.script.version;
		} catch {}
		return "dev";
	}
	function normalizeText$1(text) {
		return text.normalize("NFD").replace(/\p{Diacritic}/gu, "").replace(/\s+/g, " ").trim().toLowerCase();
	}
	function readSpacedText(root) {
		const parts = [];
		const walker = (root.ownerDocument ?? document).createTreeWalker(root, NodeFilter.SHOW_TEXT);
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			const text = node.textContent?.trim();
			if (text) parts.push(text);
		}
		return parts.join(" ");
	}
	function pad2(value) {
		return value < 10 ? `0${value}` : `${value}`;
	}
	var NPU_STYLE_ID = "npu-styles";
	var CSS = `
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
`;
	function ensureStyles(doc = document) {
		if (doc.getElementById("npu-styles")) return;
		const style = doc.createElement("style");
		style.id = NPU_STYLE_ID;
		style.textContent = CSS;
		(doc.head ?? doc.documentElement).appendChild(style);
	}
	function el(tag, props = {}, children = []) {
		ensureStyles();
		const node = document.createElement(tag);
		if (props.class) node.className = props.class;
		if (props.id) node.id = props.id;
		if (props.title) node.title = props.title;
		if (props.text !== void 0) node.textContent = props.text;
		for (const [name, value] of Object.entries(props.attrs ?? {})) node.setAttribute(name, value);
		for (const child of children) {
			if (child === null || child === void 0 || child === false) continue;
			node.append(child);
		}
		return node;
	}
	function clearChildren(node) {
		while (node.firstChild) node.removeChild(node.firstChild);
	}
	function button(label, options = {}) {
		const classes = ["npu-btn", `is-${options.variant ?? "gray"}`];
		if (options.small) classes.push("is-small");
		if (options.block) classes.push("is-block");
		if (options.class) classes.push(options.class);
		const node = el("button", {
			class: classes.join(" "),
			text: label,
			title: options.title,
			id: options.id
		});
		node.type = "button";
		if (options.onClick) node.addEventListener("click", options.onClick);
		return node;
	}
	function toggleSwitch(checked, onChange, label) {
		const input = el("input", { attrs: { "aria-label": label } });
		input.type = "checkbox";
		input.checked = checked;
		input.addEventListener("change", () => onChange(input.checked));
		return {
			root: el("label", { class: "npu-switch" }, [input, el("span", { class: "npu-switch-track" })]),
			input
		};
	}
	function row(title, accessory, options = {}) {
		return el("div", {
			class: "npu-row",
			title: options.title
		}, [typeof title === "string" ? el("span", {
			class: "npu-row-title",
			text: title
		}) : title, accessory]);
	}
	function card(children, options = {}) {
		const classes = ["npu-card"];
		if (options.padded) classes.push("is-padded");
		if (options.class) classes.push(options.class);
		return el("div", { class: classes.join(" ") }, children);
	}
	function sectionLabel(text) {
		return el("div", {
			class: "npu-section-label",
			text
		});
	}
	function footnote(text) {
		return el("div", {
			class: "npu-footnote",
			text
		});
	}
	function setDot(dot, state) {
		dot.classList.toggle("is-warn", state === "warn");
		dot.classList.toggle("is-error", state === "error");
		dot.classList.toggle("is-idle", state === "idle");
	}
	function disclosure(summary, body, open = false) {
		const node = el("details", { class: "npu-disclosure" }, [el("summary", {}, Array.isArray(summary) ? summary : [summary]), el("div", { class: "npu-disclosure-body" }, body)]);
		node.open = open;
		return node;
	}
	var MAX_MESSAGES = 5;
	var TITLE = "Neptun PowerUp!";
	var FLASH_MS = 3e3;
	var LEVEL_GLYPH = {
		info: "✓",
		warn: "!",
		error: "✕"
	};
	function formatTime(date) {
		return `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
	}
	function formatCountdown(ms) {
		if (ms <= 0) return "0s";
		const totalSec = Math.ceil(ms / 1e3);
		const min = Math.floor(totalSec / 60);
		const sec = totalSec % 60;
		return min > 0 ? `${min}m ${pad2(sec)}s` : `${sec}s`;
	}
	function isAutoExpandPath(path) {
		return path.includes("/login") || path.includes("/subjects/registration");
	}
	function createStatusPanel(bus, rushCallbacks, rushInitial, themeInitial) {
		let expanded = false;
		let settingsVisible = false;
		let sessionState = "active";
		let sessionRemainingMs = 0;
		let countdownTimer = null;
		let flashTimer = null;
		let isFlashing = false;
		let courseRushOn = rushInitial?.courseRush ?? false;
		let examRushOn = rushInitial?.examRush ?? false;
		const themeSettings = themeInitial ? { ...themeInitial } : { ...DEFAULT_THEME };
		const themeChangeCallbacks = [];
		const messages = [];
		const unsubs = [];
		const badgeDot = el("span", { class: "npu-dot" });
		const badge = el("div", {
			id: "npu-badge",
			class: "npu-badge npu-material",
			title: TITLE
		}, [el("span", {
			class: "npu-badge-label",
			text: "NPU"
		}), badgeDot]);
		const headerDot = el("span", {
			class: "npu-dot",
			title: "Session"
		});
		const titleEl = el("span", {
			class: "npu-title",
			text: TITLE
		});
		const versionEl = el("span", {
			class: "npu-pill",
			text: `v${getScriptVersion()}`,
			title: "Installed Neptun PowerUp! userscript version"
		});
		const gearBtn = el("button", {
			class: "npu-icon-btn",
			text: "⚙",
			title: "Settings"
		});
		const closeBtn = el("button", {
			class: "npu-icon-btn",
			text: "✕",
			title: "Minimize"
		});
		gearBtn.type = "button";
		closeBtn.type = "button";
		const sessionValue = el("span", {
			class: "npu-row-value",
			text: "Waiting for token…"
		});
		const courseSwitch = toggleSwitch(courseRushOn, (on) => {
			courseRushOn = on;
			renderIndicators();
			rushCallbacks?.onCourseRushChange(on);
		}, "Course Rush");
		const examSwitch = toggleSwitch(examRushOn, (on) => {
			examRushOn = on;
			renderIndicators();
			rushCallbacks?.onExamRushChange(on);
		}, "Exam Rush");
		const controlsCard = card([
			row("Session", el("span", { class: "npu-inline" }, [sessionValue]), { title: "Session keep-alive is best-effort. Neptun may still force logout during course or exam registration rushes." }),
			row("Course Rush", courseSwitch.root, { title: "After login, enroll exact courses already added to Neptun timetable planner. Locally saved courses are the fallback when the planner is empty. Disable Neptun’s registration confirmation popup first." }),
			row("Exam Rush", examSwitch.root, { title: "Click Felvétel for saved exam dates: at the time set in Timed Exam Rush, or when the exam page loads if no time is set." })
		]);
		const versionWarningSection = el("div", { id: "npu-version-warning" });
		versionWarningSection.hidden = true;
		const messageList = el("div", {
			id: "npu-messages",
			class: "npu-card npu-activity"
		});
		const activitySection = el("div", { class: "npu-stack" }, [sectionLabel("Activity"), messageList]);
		activitySection.hidden = true;
		const moduleSection = el("div", { id: "npu-module-section" });
		const normalContent = el("div", {
			id: "npu-normal-content",
			class: "npu-body"
		}, [
			controlsCard,
			versionWarningSection,
			moduleSection,
			activitySection
		]);
		const settingsContainer = el("div", {
			id: "npu-settings",
			class: "npu-body"
		});
		settingsContainer.hidden = true;
		buildSettingsContent(settingsContainer);
		const panel = el("div", {
			id: "npu-panel",
			class: "npu-panel npu-material"
		}, [
			el("div", { class: "npu-header" }, [
				titleEl,
				versionEl,
				headerDot,
				gearBtn,
				closeBtn
			]),
			normalContent,
			settingsContainer
		]);
		panel.hidden = true;
		let root = el("div", {
			id: "npu-status-root",
			class: "npu"
		}, [badge, panel]);
		badge.addEventListener("click", () => toggle());
		gearBtn.addEventListener("click", () => showSettings(!settingsVisible));
		closeBtn.addEventListener("click", () => collapse());
		function mount() {
			if (!root) return;
			try {
				document.body.appendChild(root);
			} catch {
				document.addEventListener("DOMContentLoaded", () => {
					if (root && !root.parentNode) document.body.appendChild(root);
				});
			}
		}
		function buildSettingsContent(container) {
			const swatches = el("div", { class: "npu-inline" });
			const themeSwitch = toggleSwitch(themeSettings.enabled, (on) => {
				themeSettings.enabled = on;
				notifyThemeChange();
			}, "Theme");
			function renderSwatches() {
				for (const swatch of Array.from(swatches.children)) swatch.classList.toggle("is-active", swatch.dataset.color === themeSettings.color);
			}
			for (const preset of THEME_PRESETS) {
				const swatch = el("button", {
					class: "npu-swatch",
					title: preset.name
				});
				swatch.type = "button";
				swatch.dataset.color = preset.key;
				swatch.style.background = preset.primary;
				swatch.addEventListener("click", () => {
					themeSettings.color = preset.key;
					if (!themeSettings.enabled) {
						themeSettings.enabled = true;
						themeSwitch.input.checked = true;
					}
					renderSwatches();
					notifyThemeChange();
				});
				swatches.appendChild(swatch);
			}
			renderSwatches();
			container.append(sectionLabel("Appearance"), card([row("Neptun theme", themeSwitch.root), row(swatches)]));
			const onExport = rushCallbacks?.onExportSavedChoices;
			const onImport = rushCallbacks?.onImportSavedChoices;
			if (onExport || onImport) {
				const actions = el("div", { class: "npu-inline" });
				const status = el("div", {
					id: "npu-saved-choices-status",
					class: "npu-footnote"
				});
				status.setAttribute("aria-live", "polite");
				async function runDataAction(target, pendingLabel, action) {
					const originalLabel = target.textContent ?? "";
					const buttons = Array.from(actions.querySelectorAll("button"));
					buttons.forEach((b) => b.disabled = true);
					target.textContent = pendingLabel;
					status.textContent = "";
					status.className = "npu-footnote";
					try {
						const message = await action();
						if (message) {
							status.classList.add("npu-text-ok");
							status.textContent = message;
						}
					} catch (err) {
						status.classList.add("npu-text-error");
						status.textContent = err instanceof Error ? err.message : String(err);
					} finally {
						buttons.forEach((b) => b.disabled = false);
						target.textContent = originalLabel;
					}
				}
				if (onExport) {
					const exportBtn = button("Export JSON", {
						id: "npu-export-saved-choices",
						small: true
					});
					exportBtn.addEventListener("click", () => {
						runDataAction(exportBtn, "Exporting…", onExport).catch(() => void 0);
					});
					actions.appendChild(exportBtn);
				}
				if (onImport) {
					const importBtn = button("Import JSON", {
						id: "npu-import-saved-choices",
						small: true
					});
					importBtn.addEventListener("click", () => {
						runDataAction(importBtn, "Importing…", onImport).catch(() => void 0);
					});
					actions.appendChild(importBtn);
				}
				container.append(sectionLabel("Saved choices"), card([
					footnote("Back up or replace the saved course and exam choices for this Neptun domain."),
					actions,
					status
				], {
					padded: true,
					class: "npu-stack"
				}));
			}
			const resetBtn = button("Show Consent Again", {
				variant: "danger",
				small: true
			});
			resetBtn.addEventListener("click", () => {
				rushCallbacks?.onConsentReset?.();
				resetBtn.textContent = "Consent will show again";
				resetBtn.disabled = true;
				setTimeout(() => {
					resetBtn.textContent = "Show Consent Again";
					resetBtn.disabled = false;
				}, 2e3);
			});
			container.append(sectionLabel("Consent"), card([resetBtn, footnote("The consent prompt appears on the next page load.")], {
				padded: true,
				class: "npu-stack"
			}));
		}
		function notifyThemeChange() {
			const copy = { ...themeSettings };
			for (const cb of themeChangeCallbacks) cb(copy);
			rushCallbacks?.onThemeChange?.(copy);
		}
		function showSettings(visible) {
			settingsVisible = visible;
			normalContent.hidden = visible;
			settingsContainer.hidden = !visible;
			titleEl.textContent = visible ? "Settings" : TITLE;
			gearBtn.textContent = visible ? "‹" : "⚙";
			gearBtn.title = visible ? "Back" : "Settings";
		}
		function sessionDotState() {
			if (isFlashing) return "error";
			switch (sessionState) {
				case "active": return "ok";
				case "expired": return "error";
				default: return "warn";
			}
		}
		function renderIndicators() {
			const state = sessionDotState();
			setDot(badgeDot, state);
			setDot(headerDot, state);
			badge.classList.toggle("is-armed", courseRushOn || examRushOn);
		}
		function renderSessionLine() {
			sessionValue.className = "npu-row-value";
			switch (sessionState) {
				case "active":
					sessionValue.textContent = sessionRemainingMs > 0 ? formatCountdown(sessionRemainingMs) : "Active";
					break;
				case "expiring":
					sessionValue.textContent = `${formatCountdown(sessionRemainingMs)} · expiring`;
					sessionValue.classList.add("npu-text-warn");
					break;
				case "expired":
					sessionValue.textContent = "Expired";
					sessionValue.classList.add("npu-text-error");
					break;
				case "refreshing":
					sessionValue.textContent = "Refreshing…";
					sessionValue.classList.add("npu-text-warn");
			}
		}
		function renderMessages() {
			clearChildren(messageList);
			activitySection.hidden = messages.length === 0;
			for (const entry of messages) messageList.appendChild(el("div", { class: "npu-row" }, [
				el("span", {
					class: `npu-activity-icon${entry.level === "info" ? "" : ` is-${entry.level}`}`,
					text: LEVEL_GLYPH[entry.level]
				}),
				el("span", {
					class: "npu-activity-text",
					text: entry.text
				}),
				el("span", {
					class: "npu-activity-time",
					text: entry.time
				})
			]));
		}
		function setVersionWarning(warning) {
			clearChildren(versionWarningSection);
			versionWarningSection.hidden = !warning;
			if (!warning) return;
			const action = button(warning.actionLabel, {
				variant: "warning",
				small: true
			});
			action.addEventListener("click", async () => {
				action.disabled = true;
				await warning.onAction();
			});
			const versions = warning.previous ? `Previous: ${warning.previous} | Current: ${warning.current}` : `Current: ${warning.current}`;
			versionWarningSection.appendChild(card([el("div", { class: "npu-split" }, [el("div", {
				class: "npu-row-title",
				title: versions
			}, [el("div", {
				class: "npu-text-strong",
				text: warning.title
			}), footnote(warning.detail)]), action])], {
				padded: true,
				class: "is-warning"
			}));
		}
		function startCountdown() {
			stopCountdown();
			countdownTimer = setInterval(() => {
				if (sessionState !== "active" && sessionState !== "expiring") return;
				sessionRemainingMs = Math.max(0, sessionRemainingMs - 1e3);
				if (sessionRemainingMs <= 6e4 && sessionState === "active") sessionState = "expiring";
				if (sessionRemainingMs <= 0) sessionState = "expired";
				renderIndicators();
				renderSessionLine();
			}, 1e3);
		}
		function stopCountdown() {
			if (countdownTimer !== null) clearInterval(countdownTimer);
			countdownTimer = null;
		}
		function flashBadge() {
			if (isFlashing) return;
			isFlashing = true;
			renderIndicators();
			if (flashTimer) clearTimeout(flashTimer);
			flashTimer = setTimeout(() => {
				isFlashing = false;
				flashTimer = null;
				renderIndicators();
			}, FLASH_MS);
		}
		function setSessionStatus(state, remainingMs) {
			sessionState = state;
			if (remainingMs !== void 0) sessionRemainingMs = remainingMs;
			renderIndicators();
			renderSessionLine();
			if ((state === "active" || state === "expiring") && sessionRemainingMs > 0) startCountdown();
		}
		function addMessage(level, text) {
			messages.unshift({
				level,
				text,
				time: formatTime(new Date())
			});
			if (messages.length > MAX_MESSAGES) messages.pop();
			renderMessages();
			if (level !== "info") flashBadge();
		}
		function setModuleContentElement(element) {
			if (settingsVisible) showSettings(false);
			clearChildren(moduleSection);
			moduleSection.appendChild(element);
		}
		function expand() {
			if (expanded) return;
			expanded = true;
			badge.hidden = true;
			panel.hidden = false;
		}
		function collapse() {
			if (!expanded) return;
			expanded = false;
			if (settingsVisible) showSettings(false);
			badge.hidden = false;
			panel.hidden = true;
		}
		function toggle() {
			if (expanded) collapse();
			else expand();
		}
		async function setCourseRushMode(on) {
			if (courseRushOn === on) return;
			courseRushOn = on;
			courseSwitch.input.checked = on;
			renderIndicators();
			await rushCallbacks?.onCourseRushChange(on);
		}
		async function setExamRushMode(on) {
			if (examRushOn === on) return;
			examRushOn = on;
			examSwitch.input.checked = on;
			renderIndicators();
			await rushCallbacks?.onExamRushChange(on);
		}
		function dispose() {
			stopCountdown();
			if (flashTimer) clearTimeout(flashTimer);
			flashTimer = null;
			for (const unsub of unsubs) unsub();
			unsubs.length = 0;
			themeChangeCallbacks.length = 0;
			root?.remove();
			root = null;
		}
		function subscribe() {
			unsubs.push(bus.on("token:acquired", (payload) => {
				setSessionStatus("active", payload.refreshExpiresAt ? Math.max(0, payload.refreshExpiresAt - Date.now()) : 0);
			}), bus.on("token:expiring", (payload) => setSessionStatus("expiring", payload.remainingMs)), bus.on("token:expired", () => setSessionStatus("expired")), bus.on("page:changed", (payload) => {
				if (isAutoExpandPath(payload.path)) expand();
				clearChildren(moduleSection);
			}), bus.on("module:error", (payload) => {
				const errMsg = payload.error instanceof Error ? payload.error.message : String(payload.error);
				addMessage("error", `[${payload.moduleId}] ${errMsg}`);
			}));
		}
		renderIndicators();
		mount();
		subscribe();
		if (isAutoExpandPath(window.location.pathname)) expand();
		return {
			setSessionStatus,
			addMessage,
			setVersionWarning,
			setModuleContentElement,
			expand,
			collapse,
			toggle,
			isExpanded: () => expanded,
			getCourseRushMode: () => courseRushOn,
			setCourseRushMode,
			getExamRushMode: () => examRushOn,
			setExamRushMode,
			getThemeSettings: () => ({ ...themeSettings }),
			onThemeSettingsChange: (cb) => {
				themeChangeCallbacks.push(cb);
				return () => {
					const idx = themeChangeCallbacks.indexOf(cb);
					if (idx >= 0) themeChangeCallbacks.splice(idx, 1);
				};
			},
			dispose
		};
	}
	var SESSION_STORAGE_KEYS = {
		accessToken: "access_token",
		accessTokenExpiration: "access_token_expiration_date",
		sessionExpiration: "session_expiration_date",
		refreshTokenExpiration: "refresh_token_expiration",
		loginType: "login_type",
		tabId: "tabId"
	};
	var SESSION_EXPIRATION_KEYS = [SESSION_STORAGE_KEYS.sessionExpiration, SESSION_STORAGE_KEYS.refreshTokenExpiration];
	function readSessionExpiresAt(storage) {
		for (const key of SESSION_EXPIRATION_KEYS) {
			let raw;
			try {
				raw = storage.getItem(key);
			} catch {
				return 0;
			}
			if (!raw) continue;
			const parsed = Date.parse(raw);
			if (Number.isFinite(parsed)) return parsed;
		}
		return 0;
	}
	var POLL_INTERVAL_MS = 2e3;
	function decodeJwt(token) {
		try {
			const parts = token.split(".");
			if (parts.length !== 3) return null;
			const payload = parts[1];
			const json = atob(payload.replace(/-/g, "+").replace(/_/g, "/"));
			return JSON.parse(json);
		} catch {
			return null;
		}
	}
	function setupInterceptor(bus, logger) {
		let lastToken = null;
		let pollTimer = null;
		let storageInaccessible = false;
		function readSessionStorage(key) {
			try {
				return sessionStorage.getItem(key);
			} catch (err) {
				if (err instanceof DOMException && err.name === "SecurityError") {
					if (!storageInaccessible) {
						storageInaccessible = true;
						logger.warn("sessionStorage is inaccessible (private browsing?), stopping poll:", err);
						if (pollTimer !== null) {
							clearInterval(pollTimer);
							pollTimer = null;
						}
					}
				} else logger.warn("sessionStorage access failed (transient):", err);
				return null;
			}
		}
		function checkToken() {
			if (storageInaccessible) return;
			const token = readSessionStorage(SESSION_STORAGE_KEYS.accessToken);
			if (!token) {
				if (lastToken !== null) {
					lastToken = null;
					logger.info("[interceptor-debug] checkToken: access token removed from sessionStorage (logout?)");
				}
				return;
			}
			if (token === lastToken) return;
			lastToken = token;
			const parts = token.split(".");
			logger.info(`[interceptor-debug] checkToken: new token detected, parts=${parts.length}`);
			const jwt = decodeJwt(token);
			if (!jwt) {
				logger.warn(`[interceptor-debug] checkToken: decode failed for token with ${parts.length} parts`);
				return;
			}
			logger.info(`[interceptor-debug] checkToken: decoded JWT, exp=${jwt.exp}`);
			const expiresAt = jwt.exp * 1e3;
			if (!Number.isFinite(expiresAt)) {
				logger.warn(`JWT exp claim is not a finite number (got ${jwt.exp}), skipping token`);
				return;
			}
			let refreshExpiration = null;
			let refreshExpiresAt = 0;
			for (const key of SESSION_EXPIRATION_KEYS) {
				const raw = readSessionStorage(key);
				if (!raw) continue;
				refreshExpiration = raw;
				const parsed = Date.parse(raw);
				if (Number.isFinite(parsed)) {
					refreshExpiresAt = parsed;
					break;
				}
				logger.warn(`[interceptor-debug] ${key} is not a valid date: "${raw}"`);
			}
			logger.info(`token detected, access expires at ${new Date(expiresAt).toISOString()}, refresh expires at ${refreshExpiresAt ? new Date(refreshExpiresAt).toISOString() : "unknown"}`);
			bus.emit("token:acquired", {
				accessToken: token,
				refreshToken: refreshExpiration ?? "",
				expiresAt,
				refreshExpiresAt
			});
		}
		checkToken();
		if (!storageInaccessible) {
			pollTimer = setInterval(checkToken, POLL_INTERVAL_MS);
			logger.info("sessionStorage token watcher started");
		}
		return () => {
			if (pollTimer !== null) {
				clearInterval(pollTimer);
				pollTimer = null;
			}
			logger.info("sessionStorage token watcher stopped");
		};
	}
	function extractDomain(url) {
		const hostname = new URL(url).hostname;
		const parts = hostname.split(".");
		if (parts.length < 2) return hostname;
		const last2 = parts.slice(-2).join(".");
		if (parts.length >= 3) {
			if (parts[parts.length - 3].startsWith("uni-")) return parts.slice(-3).join(".");
		}
		return last2;
	}
	var SUPPORTED_PORTAL_PREFIXES = [
		"/hallgatoi",
		"/hallgato_ng",
		"/hallgatoing",
		"/ujhallgato"
	];
	function safeLower(value) {
		return (value ?? "").toLowerCase();
	}
	function hasNeptunTitle(doc) {
		return /\bneptun(?:\s+web|\.net)?\b/i.test(doc.title);
	}
	function hasNeptunAssetMarker(doc) {
		return Array.from(doc.querySelectorAll("script[src], link[href], img[src], meta[content]")).some((node) => {
			return [
				"src" in node ? node.getAttribute("src") : null,
				"href" in node ? node.getAttribute("href") : null,
				node.getAttribute("content")
			].some((value) => {
				const marker = safeLower(value);
				return marker.includes("neptun") || marker.includes("/hallgato");
			});
		});
	}
	function hasNeptunAppShell(doc) {
		return Boolean(doc.querySelector([
			"app-root",
			"app-login",
			"app-footer",
			"app-header",
			"[data-neptun]",
			"[ng-version]"
		].join(",")));
	}
	function isSupportedPortalPath(pathname) {
		const path = safeLower(pathname);
		return SUPPORTED_PORTAL_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
	}
	function hasNeptunFingerprint(doc = document) {
		if (hasNeptunTitle(doc)) return true;
		return hasNeptunAppShell(doc) && hasNeptunAssetMarker(doc);
	}
	function hasNeptunSessionStorage(storage = sessionStorage) {
		try {
			return [
				"access_token",
				"access_token_expiration_date",
				"session_expiration_date",
				"refresh_token_expiration",
				"login_type",
				"tabId"
			].some((key) => storage.getItem(key) !== null);
		} catch {
			return false;
		}
	}
	function isLikelyNeptunPortal(locationLike = window.location, doc = document, storage = sessionStorage) {
		if (!isSupportedPortalPath(locationLike.pathname)) return false;
		return hasNeptunSessionStorage(storage) || hasNeptunFingerprint(doc);
	}
	function extractPath(url) {
		return new URL(url).pathname;
	}
	function observeRouteChanges(bus) {
		let lastPath = window.location.pathname;
		function checkAndEmit() {
			const currentPath = window.location.pathname;
			if (currentPath !== lastPath) {
				lastPath = currentPath;
				bus.emit("page:changed", {
					url: window.location.href,
					path: currentPath
				});
			}
		}
		const originalPushState = history.pushState.bind(history);
		const originalReplaceState = history.replaceState.bind(history);
		history.pushState = function(...args) {
			originalPushState(...args);
			checkAndEmit();
		};
		history.replaceState = function(...args) {
			originalReplaceState(...args);
			checkAndEmit();
		};
		window.addEventListener("popstate", checkAndEmit);
		return () => {
			history.pushState = originalPushState;
			history.replaceState = originalReplaceState;
			window.removeEventListener("popstate", checkAndEmit);
		};
	}
	function getStoredRefreshExpiresAt() {
		try {
			return readSessionExpiresAt(sessionStorage);
		} catch {
			return 0;
		}
	}
	function readStoredSessionExpirationRaw() {
		for (const key of SESSION_EXPIRATION_KEYS) try {
			const raw = sessionStorage.getItem(key);
			if (raw) return raw;
		} catch {
			return null;
		}
		return null;
	}
	function formatRemaining$1(ms) {
		return Number.isFinite(ms) && ms >= 0 ? `${Math.round(ms / 1e3)}s` : "unknown";
	}
	var ACCESS_REFRESH_BUFFER_MS = 3e4;
	var SESSION_REFRESH_BUFFER_MS = 15e4;
	var WATCHDOG_INTERVAL_MS = 15e3;
	var ACTIVITY_PULSE_INTERVAL_MS = 24e4;
	var NATIVE_REFRESH_SETTLE_MS = 6e3;
	var FALLBACK_RETRY_MS = 1e4;
	var watchdogTimer = null;
	var activityPulseTimer = null;
	var fallbackRetryTimer = null;
	var nativeRefreshSettleTimer = null;
	var keepAliveInFlight = false;
	var currentExpiresAt = 0;
	var currentRefreshExpiresAt = 0;
	var sessionExpiredEmitted = false;
	var api$3 = null;
	var unsubscribe = null;
	var visibilityHandler = null;
	var sessionModalObserver = null;
	function getExistingTokenPayload() {
		try {
			const accessToken = sessionStorage.getItem(SESSION_STORAGE_KEYS.accessToken);
			if (!accessToken) return null;
			const jwt = decodeJwt(accessToken);
			if (!jwt) return null;
			const expiresAt = jwt.exp * 1e3;
			if (!Number.isFinite(expiresAt)) return null;
			const refreshExpiration = readStoredSessionExpirationRaw();
			const refreshExpiresAt = readSessionExpiresAt(sessionStorage);
			return {
				accessToken,
				refreshToken: refreshExpiration ?? "",
				expiresAt,
				refreshExpiresAt
			};
		} catch {
			return null;
		}
	}
	function getRefreshExpiresAt() {
		const storedRefreshExpiresAt = getStoredRefreshExpiresAt();
		if (storedRefreshExpiresAt > 0) currentRefreshExpiresAt = storedRefreshExpiresAt;
		return currentRefreshExpiresAt;
	}
	function getSessionRemaining() {
		const refreshExpiresAt = getRefreshExpiresAt();
		return refreshExpiresAt > 0 ? refreshExpiresAt - Date.now() : -1;
	}
	function getRefreshDecision(now = Date.now()) {
		const accessRemainingMs = currentExpiresAt > 0 ? currentExpiresAt - now : -1;
		const refreshExpiresAt = getRefreshExpiresAt();
		const sessionRemainingMs = refreshExpiresAt > 0 ? refreshExpiresAt - now : -1;
		if (sessionRemainingMs >= 0) {
			if (sessionRemainingMs <= SESSION_REFRESH_BUFFER_MS) return {
				shouldRefresh: true,
				reason: "session-timeout",
				accessRemainingMs,
				sessionRemainingMs
			};
			return {
				shouldRefresh: false,
				reason: null,
				accessRemainingMs,
				sessionRemainingMs
			};
		}
		if (currentExpiresAt > 0 && accessRemainingMs <= ACCESS_REFRESH_BUFFER_MS) return {
			shouldRefresh: true,
			reason: "access-token",
			accessRemainingMs,
			sessionRemainingMs
		};
		return {
			shouldRefresh: false,
			reason: null,
			accessRemainingMs,
			sessionRemainingMs
		};
	}
	function restoreSessionStatusAfterRefreshFailure() {
		if (!api$3) return;
		const sessionRemaining = getSessionRemaining();
		if (sessionRemaining > 0) {
			api$3.statusPanel.setSessionStatus(sessionRemaining <= SESSION_REFRESH_BUFFER_MS ? "expiring" : "active", sessionRemaining);
			return;
		}
		const accessRemaining = currentExpiresAt - Date.now();
		if (currentRefreshExpiresAt <= 0 && accessRemaining > 0) {
			api$3.statusPanel.setSessionStatus(accessRemaining <= ACCESS_REFRESH_BUFFER_MS ? "expiring" : "active", accessRemaining);
			return;
		}
		emitTokenExpired();
	}
	function emitTokenExpired() {
		if (sessionExpiredEmitted) return;
		sessionExpiredEmitted = true;
		api$3?.bus.emit("token:expired", {});
	}
	function getStoredAccessToken() {
		try {
			return sessionStorage.getItem(SESSION_STORAGE_KEYS.accessToken);
		} catch {
			return null;
		}
	}
	function hasStoredAccessToken() {
		if (getStoredAccessToken()) return true;
		if (!sessionExpiredEmitted) api$3?.logger.warn("[session-debug] access token missing from sessionStorage, session lost");
		emitTokenExpired();
		return false;
	}
	function dispatchNeptunActivityEvent() {
		const target = document.querySelector(".footer__version") ?? document.querySelector("app-footer") ?? document.body ?? document.documentElement ?? document;
		const activityEvent = typeof window.MouseEvent === "function" ? new window.MouseEvent("mousedown", {
			bubbles: true,
			cancelable: true
		}) : new window.Event("mousedown", {
			bubbles: true,
			cancelable: true
		});
		target.dispatchEvent(activityEvent);
	}
	function requestNeptunNativeRefresh() {
		if (document.visibilityState === "visible") try {
			const visibilityEvent = typeof window.Event === "function" ? new window.Event("visibilitychange") : new Event("visibilitychange");
			document.dispatchEvent(visibilityEvent);
		} catch (err) {
			api$3?.logger.warn("[session-debug] failed to dispatch Neptun visibility refresh:", err);
		}
		try {
			dispatchNeptunActivityEvent();
		} catch (err) {
			api$3?.logger.warn("[session-debug] failed to dispatch Neptun activity refresh:", err);
		}
	}
	function stopWatchdog() {
		if (watchdogTimer !== null) {
			clearInterval(watchdogTimer);
			watchdogTimer = null;
		}
		if (activityPulseTimer !== null) {
			clearInterval(activityPulseTimer);
			activityPulseTimer = null;
		}
		if (fallbackRetryTimer !== null) {
			clearTimeout(fallbackRetryTimer);
			fallbackRetryTimer = null;
		}
		if (nativeRefreshSettleTimer !== null) {
			clearTimeout(nativeRefreshSettleTimer);
			nativeRefreshSettleTimer = null;
		}
	}
	function startWatchdog() {
		if (watchdogTimer !== null) return;
		api$3?.logger.info("[session-debug] startWatchdog: starting 15s interval");
		watchdogTimer = setInterval(() => {
			if (!currentExpiresAt || !api$3) return;
			if (keepAliveInFlight) return;
			if (!hasStoredAccessToken()) return;
			const decision = getRefreshDecision();
			api$3.logger.info(`[session-debug] watchdog tick: access=${formatRemaining$1(decision.accessRemainingMs)}, session=${formatRemaining$1(decision.sessionRemainingMs)}, accessBuffer=30s, sessionBuffer=150s`);
			if (currentRefreshExpiresAt > 0 && decision.sessionRemainingMs <= 0) {
				api$3.logger.warn("[session-debug] refresh token expired, session lost");
				emitTokenExpired();
				return;
			}
			if (decision.shouldRefresh && decision.reason) {
				api$3.logger.info(`[session-debug] watchdog tick: ${decision.reason} is inside refresh buffer`);
				triggerKeepAlive(decision.reason);
			} else api$3.logger.info("[session-debug] watchdog tick: token still fresh, skipping refresh");
		}, WATCHDOG_INTERVAL_MS);
	}
	function startActivityPulse() {
		if (activityPulseTimer !== null) return;
		api$3?.logger.info("[session-debug] startActivityPulse: starting 4m native activity interval");
		activityPulseTimer = setInterval(() => {
			if (!currentExpiresAt || !api$3) return;
			if (keepAliveInFlight) return;
			if (!hasStoredAccessToken()) return;
			const decision = getRefreshDecision();
			if (currentRefreshExpiresAt > 0 && decision.sessionRemainingMs <= 0) {
				api$3.logger.warn("[session-debug] activity pulse skipped because refresh token is expired");
				emitTokenExpired();
				return;
			}
			api$3.logger.info(`[session-debug] activity pulse: access=${formatRemaining$1(decision.accessRemainingMs)}, session=${formatRemaining$1(decision.sessionRemainingMs)}`);
			requestNeptunNativeRefresh();
		}, ACTIVITY_PULSE_INTERVAL_MS);
	}
	function warnRegistrationRushLimit() {
		const path = window.location.pathname.toLowerCase();
		if (!path.includes("/subjects/registration") && !path.includes("/exams/overview/registration")) return;
		api$3?.statusPanel.addMessage("warn", "Session keep-alive is best-effort; Neptun may still force logout during registration rushes.");
	}
	function triggerKeepAlive(reason = "access-token") {
		if (!api$3) return;
		if (keepAliveInFlight) return;
		const previousAccessToken = getStoredAccessToken();
		if (!previousAccessToken) {
			api$3.logger.warn("[session-debug] cannot refresh session: no access token in sessionStorage");
			emitTokenExpired();
			return;
		}
		const previousRefreshExpiresAt = getRefreshExpiresAt();
		keepAliveInFlight = true;
		const accessRemainingMs = Math.max(0, currentExpiresAt - Date.now());
		const sessionRemainingMs = getSessionRemaining();
		const visibleRemainingMs = sessionRemainingMs >= 0 ? sessionRemainingMs : accessRemainingMs;
		api$3.bus.emit("token:expiring", {
			expiresAt: currentRefreshExpiresAt || currentExpiresAt,
			remainingMs: visibleRemainingMs
		});
		api$3.statusPanel.setSessionStatus("refreshing");
		api$3.logger.info(`[session-debug] requesting native Neptun refresh (${reason}) with access=${formatRemaining$1(accessRemainingMs)}, session=${formatRemaining$1(sessionRemainingMs)}`);
		requestNeptunNativeRefresh();
		nativeRefreshSettleTimer = setTimeout(() => {
			nativeRefreshSettleTimer = null;
			const payload = getExistingTokenPayload();
			const latestAccessToken = getStoredAccessToken();
			const latestRefreshExpiresAt = getRefreshExpiresAt();
			if (payload && (latestAccessToken !== previousAccessToken || latestRefreshExpiresAt > previousRefreshExpiresAt)) {
				keepAliveInFlight = false;
				api$3?.logger.info("[session-debug] native Neptun refresh succeeded");
				api$3?.bus.emit("token:acquired", payload);
				return;
			}
			keepAliveInFlight = false;
			if (!api$3) return;
			api$3.logger.warn("[session-debug] native Neptun refresh did not update stored tokens");
			const sessionRemaining = getSessionRemaining();
			const accessRemaining = currentExpiresAt - Date.now();
			const retryWindowRemaining = sessionRemaining > 0 ? sessionRemaining : accessRemaining;
			if (currentRefreshExpiresAt > 0 && sessionRemaining <= 0) {
				api$3.logger.warn("refresh token expired and native session refresh failed, session lost");
				emitTokenExpired();
			} else if (currentRefreshExpiresAt <= 0 && accessRemaining <= 0) {
				api$3.logger.warn("token has expired and native session refresh failed, session lost");
				emitTokenExpired();
			} else {
				restoreSessionStatusAfterRefreshFailure();
				if (retryWindowRemaining > 15e3) {
					api$3.logger.info("session still valid, scheduling native refresh retry");
					if (fallbackRetryTimer !== null) clearTimeout(fallbackRetryTimer);
					fallbackRetryTimer = setTimeout(() => {
						fallbackRetryTimer = null;
						triggerKeepAlive(reason);
					}, FALLBACK_RETRY_MS);
				} else api$3.logger.info(`refresh window has only ${Math.round(retryWindowRemaining / 1e3)}s left, watchdog will handle`);
			}
		}, NATIVE_REFRESH_SETTLE_MS);
	}
	function onTokenAcquired(payload) {
		if (!Number.isFinite(payload.expiresAt)) {
			api$3?.logger.warn(`token:acquired expiresAt is not finite (${payload.expiresAt}), ignoring`);
			return;
		}
		currentExpiresAt = payload.expiresAt;
		currentRefreshExpiresAt = payload.refreshExpiresAt || getStoredRefreshExpiresAt() || currentRefreshExpiresAt;
		sessionExpiredEmitted = false;
		api$3?.logger.info(`[session-debug] token acquired: access expires in ${Math.round((payload.expiresAt - Date.now()) / 1e3)}s, refresh expires in ${payload.refreshExpiresAt ? Math.round((payload.refreshExpiresAt - Date.now()) / 1e3) : "unknown"}s`);
		if (fallbackRetryTimer !== null) {
			clearTimeout(fallbackRetryTimer);
			fallbackRetryTimer = null;
			api$3?.logger.info("[session-debug] cleared pending fallback retry after token update");
		}
		if (keepAliveInFlight && nativeRefreshSettleTimer !== null) {
			clearTimeout(nativeRefreshSettleTimer);
			nativeRefreshSettleTimer = null;
			keepAliveInFlight = false;
			api$3?.logger.info("[session-debug] native refresh observed by token watcher");
		}
		startWatchdog();
		startActivityPulse();
	}
	function hydrateFromSessionStorage() {
		const payload = getExistingTokenPayload();
		if (!payload) {
			api$3?.logger.info("[session-debug] initialize: no existing token found in sessionStorage");
			return;
		}
		api$3?.logger.info(`[session-debug] initialize: recovered existing token with ${Math.round((payload.expiresAt - Date.now()) / 1e3)}s remaining`);
		onTokenAcquired(payload);
	}
	function onVisibilityChange$1() {
		try {
			api$3?.logger.info(`[session-debug] onVisibilityChange: state="${document.visibilityState}"`);
			if (document.visibilityState !== "visible") return;
			if (!currentExpiresAt || !api$3) return;
			if (keepAliveInFlight) return;
			const decision = getRefreshDecision();
			api$3.logger.info(`[session-debug] onVisibilityChange: tab visible, access=${formatRemaining$1(decision.accessRemainingMs)}, session=${formatRemaining$1(decision.sessionRemainingMs)}, accessBuffer=30s, sessionBuffer=150s`);
			if (decision.shouldRefresh && decision.reason) {
				api$3.logger.info(`[session-debug] onVisibilityChange: ${decision.reason} near expiry, triggering keep-alive immediately`);
				triggerKeepAlive(decision.reason);
			}
		} catch (err) {
			api$3?.logger.error("error in visibility change handler:", err);
		}
	}
	function suppressSessionTimeoutModals() {
		sessionModalObserver?.disconnect();
		sessionModalObserver = new MutationObserver(() => {
			const overlayButtons = document.querySelectorAll(".cdk-overlay-container button, .mat-mdc-dialog-container button");
			for (const btn of Array.from(overlayButtons)) {
				const rawText = (btn.textContent ?? "").trim();
				const text = normalizeText$1(rawText);
				const dialogText = normalizeText$1(btn.closest(".cdk-overlay-pane, .mat-mdc-dialog-container")?.textContent ?? "");
				const isSessionDialog = (dialogText.includes("session") || dialogText.includes("munkamenet")) && (dialogText.includes("lejar") || dialogText.includes("expir") || dialogText.includes("timeout") || dialogText.includes("idotullepes") || dialogText.includes("kijelentkezes") || /\d+\s*(perc|sec|mp|masodperc)/.test(dialogText));
				const isExtendButton = text === "ok" || text === "igen" || text.includes("extend") || text.includes("meghosszabbit") || text.includes("folytat") || text.includes("marad");
				if (isSessionDialog && isExtendButton) {
					api$3?.logger.info(`[session-debug] suppressing session timeout modal, clicking: ${rawText}`);
					api$3?.statusPanel.addMessage("info", "Session timeout dialog dismissed");
					btn.click();
					return;
				}
			}
		});
		sessionModalObserver.observe(document.body, {
			childList: true,
			subtree: true
		});
	}
	var infiniteSessionModule = {
		id: "infinite-session",
		name: "Infinite Session",
		description: "Best-effort session keep-alive for normal use; Neptun can still force logout during registration rushes",
		shouldActivate(_context) {
			return true;
		},
		initialize(moduleApi) {
			api$3 = moduleApi;
			unsubscribe = api$3.bus.on("token:acquired", onTokenAcquired);
			visibilityHandler = onVisibilityChange$1;
			document.addEventListener("visibilitychange", visibilityHandler);
			suppressSessionTimeoutModals();
			hydrateFromSessionStorage();
			warnRegistrationRushLimit();
			api$3.logger.info("initialized, waiting for token from sessionStorage watcher");
		},
		dispose() {
			stopWatchdog();
			keepAliveInFlight = false;
			unsubscribe?.();
			unsubscribe = null;
			sessionModalObserver?.disconnect();
			sessionModalObserver = null;
			if (visibilityHandler) {
				document.removeEventListener("visibilitychange", visibilityHandler);
				visibilityHandler = null;
			}
			currentExpiresAt = 0;
			currentRefreshExpiresAt = 0;
			sessionExpiredEmitted = false;
			api$3 = null;
		}
	};
	var PLANNER_TIMING = Object.freeze({
		interactiveReadinessTimeoutMs: 3e4,
		rushReadinessTimeoutMs: 6e4,
		enrollmentRequestTimeoutMs: 3e4,
		enrollmentUiUpdateTimeoutMs: 5e3,
		listStabilityWindowMs: 500,
		domPollIntervalMs: 50,
		outcomePollIntervalMs: 100,
		controlActionCooldownMs: 1200,
		controlActionSettleMs: 3e3,
		controlActionMaxAttempts: 3,
		courseSelectionStabilityWindowMs: 400,
		emptySelectionGraceRatio: .1,
		emptySelectionGraceMinMs: 3e3,
		panelExpandTimeoutMs: 5e3,
		panelExpandFallbackMs: 800,
		domStateSettleMs: 150,
		enrollmentMaxAttempts: 3,
		enrollmentRetryBaseDelayMs: 700,
		notificationSettleMs: 1500,
		apiRequestTimeoutMs: 8e3,
		apiMaxAttempts: 3,
		apiRetryBaseDelayMs: 400,
		apiConfirmationDelayMs: 600
	});
	var WAIT_TIMEOUT_MS = PLANNER_TIMING.panelExpandTimeoutMs;
	var STORAGE_KEY$2 = "courseSelections";
	var api$2 = null;
	var isEnrolling = false;
	function getApi$1() {
		return api$2;
	}
	function setApi$1(value) {
		api$2 = value;
	}
	function getIsEnrolling() {
		return isEnrolling;
	}
	function setIsEnrolling(value) {
		isEnrolling = value;
	}
	async function loadSelections() {
		const api = getApi$1();
		if (!api) return {};
		return await api.storage.getForDomain("courseSelections") ?? {};
	}
	async function saveSelections(selections) {
		const api = getApi$1();
		if (!api) return;
		await api.storage.setForDomain(STORAGE_KEY$2, selections);
	}
	async function clearSelections() {
		const api = getApi$1();
		if (!api) return;
		await api.storage.setForDomain(STORAGE_KEY$2, {});
	}
	async function removeSingleSubject(subjectCode) {
		const api = getApi$1();
		if (!api) return;
		const existing = await loadSelections();
		delete existing[subjectCode];
		await saveSelections(existing);
		api.logger.info(`removed saved courses for ${subjectCode}`);
		api.statusPanel.addMessage("info", `Removed saved courses for ${subjectCode}.`);
	}
	function delay(ms) {
		return new Promise((resolve) => setTimeout(resolve, ms));
	}
	function waitForRequestComplete(urlPattern, timeoutMs, startedAfterMs = performance.now()) {
		return new Promise((resolve) => {
			let settled = false;
			let observer = null;
			let pollTimer = null;
			let timeoutTimer = null;
			function matches(entry) {
				if (!entry.name.includes(urlPattern)) return false;
				return typeof entry.startTime !== "number" || entry.startTime >= startedAfterMs;
			}
			function findMatchingEntry() {
				try {
					return performance.getEntriesByType("resource").find(matches) ?? null;
				} catch {
					return null;
				}
			}
			function settle(result) {
				if (settled) return;
				settled = true;
				observer?.disconnect();
				if (pollTimer) clearInterval(pollTimer);
				if (timeoutTimer) clearTimeout(timeoutTimer);
				resolve(result);
			}
			function settleFromEntry(entry) {
				const resourceEntry = entry;
				settle({
					completed: true,
					status: typeof resourceEntry.responseStatus === "number" ? resourceEntry.responseStatus : null
				});
			}
			function checkExistingEntries() {
				const match = findMatchingEntry();
				if (match) settleFromEntry(match);
			}
			function startPollingFallback() {
				if (pollTimer) return;
				pollTimer = setInterval(checkExistingEntries, 100);
			}
			const existingMatch = findMatchingEntry();
			if (existingMatch) {
				settleFromEntry(existingMatch);
				return;
			}
			try {
				observer = new PerformanceObserver((list) => {
					for (const entry of list.getEntries()) if (matches(entry)) {
						settleFromEntry(entry);
						return;
					}
				});
				try {
					observer.observe({
						type: "resource",
						buffered: true
					});
				} catch {
					try {
						observer.observe({
							type: "resource",
							buffered: false
						});
					} catch {
						observer.disconnect();
						observer = null;
						startPollingFallback();
					}
				}
			} catch {
				startPollingFallback();
			}
			timeoutTimer = setTimeout(() => settle({
				completed: false,
				status: null
			}), timeoutMs);
		});
	}
	var SUBJECT_CODE_CANDIDATE_RE = /\b[A-Z0-9][A-Z0-9-]{5,24}\b/g;
	function countMatches(value, pattern) {
		return value.match(pattern)?.length ?? 0;
	}
	function normalizeSubjectCode(value) {
		return value.replace(/\s+/g, "").trim().toUpperCase();
	}
	function isLikelySubjectCode(value) {
		const normalized = normalizeSubjectCode(value);
		if (normalized.length < 6 || normalized.length > 25) return false;
		if (normalized.includes("_") || normalized.includes(".")) return false;
		if (!/[A-Z]/.test(normalized) || !/\d/.test(normalized)) return false;
		const letterCount = countMatches(normalized, /[A-Z]/g);
		const digitCount = countMatches(normalized, /\d/g);
		return letterCount >= 2 && digitCount >= 2;
	}
	function extractSubjectCodeFromText(text) {
		const normalizedText = text.replace(/\s+/g, " ").trim().toUpperCase();
		if (!normalizedText) return null;
		let bestCandidate = null;
		let bestScore = -1;
		for (const match of normalizedText.matchAll(SUBJECT_CODE_CANDIDATE_RE)) {
			const candidate = normalizeSubjectCode(match[0]);
			if (!isLikelySubjectCode(candidate)) continue;
			const position = match.index ?? 0;
			const relativePosition = normalizedText.length > 0 ? position / normalizedText.length : 0;
			const score = candidate.length * 10 + (candidate.includes("-") ? 15 : 0) + Math.round(relativePosition * 10);
			if (score > bestScore) {
				bestCandidate = candidate;
				bestScore = score;
			}
		}
		return bestCandidate;
	}
	function waitForElement(selector, root = document, timeoutMs = WAIT_TIMEOUT_MS) {
		return new Promise((resolve) => {
			const existing = root.querySelector(selector);
			if (existing) {
				resolve(existing);
				return;
			}
			let settled = false;
			const observer = new MutationObserver(() => {
				const el = root.querySelector(selector);
				if (el && !settled) {
					settled = true;
					observer.disconnect();
					resolve(el);
				}
			});
			function settle(result) {
				if (settled) return;
				settled = true;
				observer.disconnect();
				resolve(result);
			}
			try {
				observer.observe(root instanceof Document ? root.body : root, {
					childList: true,
					subtree: true
				});
			} catch {
				settle(null);
				return;
			}
			setTimeout(() => settle(null), timeoutMs);
		});
	}
	var SCHEDULABLE_SUBJECTS_ENDPOINT = "SubjectApplication/SchedulableSubjects";
	var AUTO_SEARCH_TIMEOUT_MS = 2e4;
	var AUTO_SEARCH_POLL_MS = 250;
	var AUTO_SEARCH_STABLE_MS = 500;
	var SEARCH_RESULT_SETTLE_GRACE_MS = 2e3;
	var SEARCH_BUTTON_PATTERNS = [
		"targy keres",
		"search subject",
		"subject search"
	];
	var ENROLL_BUTTON_PATTERNS = [
		"targy felvetele",
		"take subject",
		"enroll subject"
	];
	function sanitizeText(text, maxLen = 60) {
		return text.replace(/\s+/g, " ").trim().slice(0, maxLen);
	}
	function normalizeCourseCode(code) {
		return code.replace(/\s+/g, "").trim().toUpperCase();
	}
	var COURSE_CODE_STOP_WORDS = [
		"ELOADAS",
		"GYAKORLAT",
		"JELENLETI",
		"KREDIT",
		"KURZUS",
		"LABOR",
		"LIMIT",
		"MINIMALIS",
		"TIPUS"
	];
	function isCourseCodeToken(token, { allowShortAlpha = false } = {}) {
		const normalized = normalizeCourseCode(token);
		const minLength = allowShortAlpha ? 1 : 2;
		if (normalized.length < minLength || normalized.length > 20) return false;
		if (isLikelySubjectCode(normalized)) return false;
		if (!/^[A-Z0-9][A-Z0-9_.-]*$/.test(normalized)) return false;
		if (COURSE_CODE_STOP_WORDS.some((word) => normalized.startsWith(word))) return false;
		if (allowShortAlpha && /^[A-Z]{1,4}$/.test(normalized)) return true;
		return /[A-Z]/.test(normalized) && /[0-9_]/.test(normalized);
	}
	function extractCourseCodeFromText(text) {
		const trimmed = text.replace(/\s+/g, " ").trim();
		if (!trimmed) return null;
		const exact = normalizeCourseCode(trimmed);
		if (isCourseCodeToken(exact)) return exact;
		const underscored = /[A-Z0-9]{1,10}_[A-Z0-9]{1,10}/i.exec(trimmed);
		if (underscored && isCourseCodeToken(underscored[0])) return normalizeCourseCode(underscored[0]);
		const boundedTokens = trimmed.match(/\b[A-Z0-9][A-Z0-9_.-]{1,19}\b/gi) ?? [];
		for (const token of boundedTokens) if (isCourseCodeToken(token)) return normalizeCourseCode(token);
		return null;
	}
	function extractCourseCodeFromExactCandidate(text) {
		const trimmed = text.replace(/\s+/g, " ").trim();
		if (!trimmed) return null;
		const exact = normalizeCourseCode(trimmed);
		if (isCourseCodeToken(exact, { allowShortAlpha: true })) return exact;
		return null;
	}
	function getTextNodeCandidates(root) {
		const candidates = [];
		const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
		while (walker.nextNode()) {
			const node = walker.currentNode;
			const text = node.textContent?.replace(/\s+/g, " ").trim();
			if (!text) continue;
			const parent = node.parentElement;
			if (parent?.closest("button, mat-icon, .mat-icon, mat-chip, .mat-chip, .mat-mdc-chip")) continue;
			if (parent?.closest(".cdk-visually-hidden")) continue;
			candidates.push(text);
		}
		return candidates;
	}
	function isSearchButtonText(text) {
		const normalized = normalizeText$1(text);
		return SEARCH_BUTTON_PATTERNS.some((pattern) => normalized.includes(pattern));
	}
	function isEnrollButtonText(text) {
		const normalized = normalizeText$1(text);
		return ENROLL_BUTTON_PATTERNS.some((pattern) => normalized.includes(pattern));
	}
	function findSearchButton() {
		return Array.from(document.querySelectorAll("button")).find((btn) => isSearchButtonText(btn.textContent ?? "")) ?? null;
	}
	function isButtonInteractable(button) {
		if (!button.isConnected) return false;
		if (button.hasAttribute("disabled")) return false;
		const htmlButton = button;
		if (typeof htmlButton.disabled === "boolean" && htmlButton.disabled) return false;
		if (button.getAttribute("aria-disabled") === "true") return false;
		const style = window.getComputedStyle(button);
		if (style.display === "none" || style.visibility === "hidden" || style.pointerEvents === "none") return false;
		return true;
	}
	function describeButton(button) {
		if (!button) return null;
		return {
			text: sanitizeText(button.textContent ?? ""),
			disabled: button.hasAttribute("disabled") || button.disabled,
			ariaDisabled: button.getAttribute("aria-disabled"),
			connected: button.isConnected,
			className: button.className
		};
	}
	function getAutoSearchSnapshot() {
		const buttons = Array.from(document.querySelectorAll("button"));
		const buttonTexts = buttons.map((btn) => sanitizeText(btn.textContent ?? "")).filter((text) => text.length > 0);
		return {
			readyState: document.readyState,
			path: window.location.pathname,
			panels: getSubjectPanels().length,
			buttons: buttons.length,
			searchCandidates: buttonTexts.filter((text) => isSearchButtonText(text)),
			sampleButtons: buttonTexts.slice(0, 8)
		};
	}
	function describeRequestResult(result) {
		if (!result) return {
			completed: false,
			status: null
		};
		return {
			completed: result.completed,
			status: result.status
		};
	}
	function extractSubjectCode(panel) {
		const api = getApi$1();
		const headerText = readSpacedText(panel.querySelector("mat-expansion-panel-header") ?? panel.querySelector(".mat-expansion-panel-header") ?? panel);
		const code = extractSubjectCodeFromText(headerText);
		if (!code) api?.logger.info(`[dom-debug] extractSubjectCode: no code found, header starts with "${headerText.substring(0, 50)}"`);
		return code;
	}
	function extractCourseCode(courseItem) {
		const api = getApi$1();
		const text = (courseItem.textContent ?? "").trim();
		for (const selector of [
			".code-with-time .h6-unformatted",
			".h6-unformatted",
			".mat-mdc-checkbox .mdc-label",
			".mat-checkbox-label",
			"mat-checkbox label",
			".mat-mdc-checkbox label",
			"[data-course-code]",
			"[aria-label]",
			"[title]"
		]) {
			const elements = Array.from(courseItem.querySelectorAll(selector));
			for (const element of elements) {
				const values = [
					element.textContent ?? "",
					element.getAttribute("data-course-code") ?? "",
					element.getAttribute("aria-label") ?? "",
					element.getAttribute("title") ?? ""
				];
				for (const value of values) {
					const code = extractCourseCodeFromExactCandidate(value) ?? extractCourseCodeFromText(value);
					if (code) {
						api?.logger.info(`[dom-debug] extractCourseCode: selector "${selector}" matched="${code}"`);
						return code;
					}
				}
			}
		}
		for (const candidate of getTextNodeCandidates(courseItem)) {
			const code = extractCourseCodeFromExactCandidate(candidate) ?? extractCourseCodeFromText(candidate);
			if (code) {
				api?.logger.info(`[dom-debug] extractCourseCode: text node matched="${code}"`);
				return code;
			}
		}
		const beforeType = /(?:^|[\s:])([A-Z0-9][A-Z0-9_.-]{1,19})(?=\s*T(?:i|í)pus)/i.exec(text);
		if (beforeType && isCourseCodeToken(beforeType[1])) {
			const code = normalizeCourseCode(beforeType[1]);
			api?.logger.info(`[dom-debug] extractCourseCode: before type label matched="${code}"`);
			return code;
		}
		const afterCourseCodeLabel = /Kurzus\s*k(?:o|ó)d\s*:?\s*([A-Z0-9][A-Z0-9_.-]{1,19})/i.exec(text);
		if (afterCourseCodeLabel && isCourseCodeToken(afterCourseCodeLabel[1])) {
			const code = normalizeCourseCode(afterCourseCodeLabel[1]);
			api?.logger.info(`[dom-debug] extractCourseCode: after course-code label matched="${code}"`);
			return code;
		}
		api?.logger.warn(`[dom-debug] extractCourseCode: no course code found, text starts with "${text.substring(0, 50)}"`);
		return null;
	}
	function getSubjectPanels() {
		return Array.from(document.querySelectorAll("mat-expansion-panel"));
	}
	function findSubjectPanel(subjectCode) {
		return getSubjectPanels().find((panel) => extractSubjectCode(panel) === subjectCode) ?? null;
	}
	async function autoSearchSubjects() {
		const api = getApi$1();
		const start = Date.now();
		const existingPanels = getSubjectPanels().length;
		api?.logger.info("[dom-debug] autoSearchSubjects: starting", {
			...getAutoSearchSnapshot(),
			timeoutMs: AUTO_SEARCH_TIMEOUT_MS
		});
		if (existingPanels > 0) {
			api?.logger.info(`[dom-debug] autoSearchSubjects: skipping, ${existingPanels} subjects already listed`);
			return {
				clickedSearchButton: false,
				searchStartedAtMs: null
			};
		}
		api?.logger.info("[dom-debug] autoSearchSubjects: no subjects listed, waiting for search button...");
		const observerTarget = document.body ?? document.documentElement;
		let mutationCount = 0;
		let lastMutationAt = Date.now();
		let lastButtonCount = document.querySelectorAll("button").length;
		let lastPanelCount = existingPanels;
		let lastCandidateState = "";
		const observer = observerTarget ? new MutationObserver((mutations) => {
			mutationCount += mutations.length;
			lastMutationAt = Date.now();
			const buttonCount = document.querySelectorAll("button").length;
			const panelCount = getSubjectPanels().length;
			if (buttonCount !== lastButtonCount || panelCount !== lastPanelCount) {
				lastButtonCount = buttonCount;
				lastPanelCount = panelCount;
				api?.logger.info("[dom-debug] autoSearchSubjects: DOM changed while waiting", {
					elapsedMs: Date.now() - start,
					readyState: document.readyState,
					panels: panelCount,
					buttons: buttonCount
				});
			}
		}) : null;
		try {
			observer?.observe(observerTarget, {
				childList: true,
				subtree: true,
				attributes: true,
				characterData: true
			});
		} catch (err) {
			api?.logger.warn("[dom-debug] autoSearchSubjects: failed to observe DOM changes", err);
		}
		while (Date.now() - start < AUTO_SEARCH_TIMEOUT_MS) {
			const panels = getSubjectPanels().length;
			if (panels > 0) {
				observer?.disconnect();
				api?.logger.info("[dom-debug] autoSearchSubjects: subjects appeared before auto-click was needed", {
					elapsedMs: Date.now() - start,
					panels,
					mutations: mutationCount
				});
				return {
					clickedSearchButton: false,
					searchStartedAtMs: null
				};
			}
			const searchBtn = findSearchButton();
			if (searchBtn) {
				const interactable = isButtonInteractable(searchBtn);
				const candidateState = JSON.stringify({
					...describeButton(searchBtn),
					interactable
				});
				if (candidateState !== lastCandidateState) {
					lastCandidateState = candidateState;
					api?.logger.info("[dom-debug] autoSearchSubjects: found search button candidate", {
						elapsedMs: Date.now() - start,
						...describeButton(searchBtn),
						interactable
					});
				}
				if (interactable) {
					const idleMs = Date.now() - lastMutationAt;
					if (idleMs >= AUTO_SEARCH_STABLE_MS) {
						const searchStartedAtMs = performance.now();
						searchBtn.click();
						observer?.disconnect();
						api?.logger.info("[dom-debug] autoSearchSubjects: auto-clicked search button", {
							elapsedMs: Date.now() - start,
							idleMs,
							mutations: mutationCount,
							button: describeButton(searchBtn)
						});
						return {
							clickedSearchButton: true,
							searchStartedAtMs
						};
					}
				}
			}
			await delay(AUTO_SEARCH_POLL_MS);
		}
		observer?.disconnect();
		api?.logger.warn(`[dom-debug] autoSearchSubjects: search button not found within ${AUTO_SEARCH_TIMEOUT_MS}ms`, {
			elapsedMs: Date.now() - start,
			mutations: mutationCount,
			snapshot: getAutoSearchSnapshot()
		});
		return {
			clickedSearchButton: false,
			searchStartedAtMs: null
		};
	}
	async function waitForSubjectListing({ timeoutMs = 6e4, searchStartedAtMs = performance.now(), allowAutoClick = false } = {}) {
		const api = getApi$1();
		const start = Date.now();
		const initialPanels = getSubjectPanels().length;
		if (initialPanels > 0) {
			api?.logger.info("[dom-debug] waitForSubjectListing: subjects already listed", { panels: initialPanels });
			return {
				state: "panels-loaded",
				panels: initialPanels,
				requestStatus: null
			};
		}
		api?.logger.info("[dom-debug] waitForSubjectListing: waiting for subject search result", {
			timeoutMs,
			searchStartedAtMs,
			allowAutoClick,
			snapshot: getAutoSearchSnapshot()
		});
		const requestPromise = waitForRequestComplete(SCHEDULABLE_SUBJECTS_ENDPOINT, timeoutMs, searchStartedAtMs);
		const requestTracker = {
			current: null,
			completedAtMs: null
		};
		requestPromise.then((result) => {
			requestTracker.current = result;
			requestTracker.completedAtMs = Date.now();
		}).catch((err) => {
			api?.logger.warn("[dom-debug] waitForSubjectListing: request observer failed", err);
		});
		const observerTarget = document.body ?? document.documentElement;
		let mutationCount = 0;
		let lastMutationAt = Date.now();
		let lastPanelCount = initialPanels;
		let lastCandidateState = "";
		let delayedAutoClickTriggered = false;
		const observer = observerTarget ? new MutationObserver((mutations) => {
			mutationCount += mutations.length;
			lastMutationAt = Date.now();
			const panelCount = getSubjectPanels().length;
			if (panelCount !== lastPanelCount) {
				lastPanelCount = panelCount;
				api?.logger.info("[dom-debug] waitForSubjectListing: panel count changed", {
					elapsedMs: Date.now() - start,
					panels: panelCount
				});
			}
		}) : null;
		try {
			observer?.observe(observerTarget, {
				childList: true,
				subtree: true,
				attributes: true,
				characterData: true
			});
		} catch (err) {
			api?.logger.warn("[dom-debug] waitForSubjectListing: failed to observe DOM changes", err);
		}
		while (Date.now() - start < timeoutMs) {
			const panels = getSubjectPanels().length;
			if (panels > 0) {
				observer?.disconnect();
				const requestStatus = requestTracker.current ? requestTracker.current.status : null;
				api?.logger.info("[dom-debug] waitForSubjectListing: subjects loaded", {
					elapsedMs: Date.now() - start,
					panels,
					mutations: mutationCount,
					request: describeRequestResult(requestTracker.current)
				});
				return {
					state: "panels-loaded",
					panels,
					requestStatus
				};
			}
			const idleMs = Date.now() - lastMutationAt;
			const searchBtn = findSearchButton();
			if (searchBtn) {
				const interactable = isButtonInteractable(searchBtn);
				const candidateState = JSON.stringify({
					...describeButton(searchBtn),
					interactable
				});
				if (candidateState !== lastCandidateState) {
					lastCandidateState = candidateState;
					api?.logger.info("[dom-debug] waitForSubjectListing: observed search button candidate", {
						elapsedMs: Date.now() - start,
						...describeButton(searchBtn),
						interactable
					});
				}
				if (allowAutoClick && !delayedAutoClickTriggered && interactable && idleMs >= AUTO_SEARCH_STABLE_MS) {
					delayedAutoClickTriggered = true;
					searchBtn.click();
					api?.logger.info("[dom-debug] waitForSubjectListing: auto-clicked delayed search button", {
						elapsedMs: Date.now() - start,
						idleMs,
						mutations: mutationCount,
						button: describeButton(searchBtn)
					});
					await delay(AUTO_SEARCH_POLL_MS);
					continue;
				}
			}
			const settledRequest = requestTracker.current;
			const requestSettledForMs = requestTracker.completedAtMs === null ? 0 : Date.now() - requestTracker.completedAtMs;
			if (settledRequest !== null && settledRequest.completed) {
				if (settledRequest.status !== null && settledRequest.status >= 400 && idleMs >= AUTO_SEARCH_STABLE_MS && requestSettledForMs >= SEARCH_RESULT_SETTLE_GRACE_MS) {
					observer?.disconnect();
					api?.logger.warn("[dom-debug] waitForSubjectListing: subject search request failed", {
						elapsedMs: Date.now() - start,
						idleMs,
						requestSettledForMs,
						mutations: mutationCount,
						status: settledRequest.status
					});
					return {
						state: "request-failed",
						panels: 0,
						requestStatus: settledRequest.status
					};
				}
				const interactable = searchBtn ? isButtonInteractable(searchBtn) : false;
				if (idleMs >= AUTO_SEARCH_STABLE_MS && requestSettledForMs >= SEARCH_RESULT_SETTLE_GRACE_MS && (interactable || searchBtn === null)) {
					observer?.disconnect();
					api?.logger.info("[dom-debug] waitForSubjectListing: search settled without subject panels", {
						elapsedMs: Date.now() - start,
						idleMs,
						requestSettledForMs,
						mutations: mutationCount,
						request: describeRequestResult(requestTracker.current),
						button: describeButton(searchBtn)
					});
					return {
						state: "request-completed-no-panels",
						panels: 0,
						requestStatus: settledRequest.status
					};
				}
			}
			await delay(AUTO_SEARCH_POLL_MS);
		}
		observer?.disconnect();
		api?.logger.warn("[dom-debug] waitForSubjectListing: timed out waiting for subject listing", {
			elapsedMs: Date.now() - start,
			mutations: mutationCount,
			request: describeRequestResult(requestTracker.current),
			snapshot: getAutoSearchSnapshot()
		});
		const requestStatus = requestTracker.current ? requestTracker.current.status : null;
		return {
			state: "timed-out",
			panels: getSubjectPanels().length,
			requestStatus
		};
	}
	function isPanelExpanded(panel) {
		if (panel.classList.contains("mat-expanded")) return true;
		if (panel.getAttribute("ng-reflect-expanded") === "true") return true;
		if (panel.querySelectorAll(".course-list-item-container").length > 0) return true;
		if (panel.querySelector(".mat-expansion-panel-content[style*=\"visibility: visible\"]") !== null) return true;
		if (panel.querySelector("mat-expansion-panel-header")?.getAttribute("aria-expanded") === "true") return true;
		return false;
	}
	async function expandPanel(panel) {
		const api = getApi$1();
		if (isPanelExpanded(panel)) {
			api?.logger.info("[dom-debug] expandPanel: panel already expanded");
			return true;
		}
		const header = panel.querySelector("mat-expansion-panel-header");
		if (!header) {
			api?.logger.warn("[dom-debug] expandPanel: mat-expansion-panel-header not found");
			return false;
		}
		header.click();
		api?.logger.info("[dom-debug] expandPanel: clicked header, waiting for course items...");
		if (!await waitForElement(".course-list-item-container", panel)) {
			api?.logger.warn("[dom-debug] expandPanel: waitForElement timed out, using fallback delay");
			await delay(PLANNER_TIMING.panelExpandFallbackMs);
		}
		const result = isPanelExpanded(panel);
		api?.logger.info(`[dom-debug] expandPanel: completed, expanded=${result}`);
		return result;
	}
	function getCourseItems(panel) {
		return Array.from(panel.querySelectorAll(".course-list-item-container"));
	}
	function isCourseSelected(courseItem) {
		if (courseItem.classList.contains("course-list-item-container--selected")) return true;
		const checkbox = courseItem.querySelector("input[type=\"checkbox\"]");
		if (!checkbox) return false;
		if (checkbox.checked) return true;
		if (checkbox.getAttribute("aria-checked") === "true") return true;
		return false;
	}
	async function toggleCourse(courseItem) {
		const api = getApi$1();
		const wasBefore = isCourseSelected(courseItem);
		const label = courseItem.querySelector("mat-checkbox label, .mat-mdc-checkbox label");
		if (label) {
			api?.logger.info("[dom-debug] toggleCourse: clicking label target");
			label.click();
		} else {
			const touchTarget = courseItem.querySelector(".mat-mdc-checkbox-touch-target");
			if (touchTarget) {
				api?.logger.info("[dom-debug] toggleCourse: clicking touchTarget fallback");
				touchTarget.click();
			} else {
				const checkbox = courseItem.querySelector("mat-checkbox") ?? courseItem.querySelector(".mat-mdc-checkbox") ?? courseItem.querySelector("input[type=\"checkbox\"]");
				if (checkbox) {
					api?.logger.info("[dom-debug] toggleCourse: clicking checkbox fallback");
					checkbox.click();
				} else api?.logger.warn("[dom-debug] toggleCourse: no click target found");
			}
		}
		await delay(PLANNER_TIMING.domStateSettleMs);
		if (wasBefore === isCourseSelected(courseItem)) api?.logger.warn("toggleCourse: --selected class did not change after click");
	}
	async function loadStoredSelections() {
		const api = getApi$1();
		const selections = await loadSelections();
		const subjectCodes = Object.keys(selections);
		if (subjectCodes.length === 0) {
			api?.logger.info("no stored selections to load");
			api?.statusPanel.addMessage("info", "No saved course selections found.");
			return;
		}
		api?.logger.info(`loading selections for ${subjectCodes.length} subjects`);
		api?.statusPanel.addMessage("info", `Loading ${subjectCodes.length} saved subject${subjectCodes.length === 1 ? "" : "s"}...`);
		api?.logger.info(`[load-debug] loadStoredSelections: preparing to match ${subjectCodes.length} stored subjects on the live page`);
		let loadedCount = 0;
		for (const subjectCode of subjectCodes) {
			const courseCodes = selections[subjectCode];
			const panel = findSubjectPanel(subjectCode);
			if (!panel) {
				api?.logger.warn(`[load-debug] loadStoredSelections: subject ${subjectCode} not found on the live page - skipping`);
				continue;
			}
			api?.logger.info(`[load-debug] loadStoredSelections: expanding panel for ${subjectCode}...`);
			if (!await expandPanel(panel)) {
				api?.logger.warn(`[load-debug] loadStoredSelections: expansion failed for ${subjectCode}`);
				continue;
			}
			api?.logger.info(`[load-debug] loadStoredSelections: panel expanded for ${subjectCode}`);
			let matchedCourses = 0;
			for (const courseCode of courseCodes) {
				const livePanel = findSubjectPanel(subjectCode);
				if (!livePanel) {
					api?.logger.warn(`[load-debug] loadStoredSelections: subject ${subjectCode} disappeared after expansion`);
					break;
				}
				const items = getCourseItems(livePanel);
				api?.logger.info(`[load-debug] loadStoredSelections: ${items.length} live course items in ${subjectCode}, matching ${courseCode}`);
				const item = items.find((candidate) => extractCourseCode(candidate) === courseCode);
				if (!item) {
					api?.logger.warn(`[load-debug] loadStoredSelections: course ${courseCode} not found in ${subjectCode}`);
					continue;
				}
				if (!isCourseSelected(item)) {
					await toggleCourse(item);
					api?.logger.info(`[load-debug] loadStoredSelections: toggled course ${courseCode} in ${subjectCode}`);
				} else api?.logger.info(`[load-debug] loadStoredSelections: course ${courseCode} already selected in ${subjectCode}`);
				matchedCourses++;
			}
			api?.logger.info(`[load-debug] loadStoredSelections: matched ${matchedCourses}/${courseCodes.length} courses for ${subjectCode}`);
			if (matchedCourses > 0) loadedCount++;
			const verificationPanel = findSubjectPanel(subjectCode);
			const actualSelected = verificationPanel ? getCourseItems(verificationPanel).filter((item) => isCourseSelected(item)).length : 0;
			if (verificationPanel && actualSelected !== courseCodes.length) {
				const mismatchMsg = `${subjectCode}: ${actualSelected} selected in DOM vs ${courseCodes.length} requested`;
				api?.logger.warn(`[load-debug] loadStoredSelections: selection mismatch - ${mismatchMsg}`);
				api?.statusPanel.addMessage("warn", `Selection mismatch: ${mismatchMsg}`);
			}
		}
		api?.logger.info(`loaded selections for ${loadedCount} / ${subjectCodes.length} subjects`);
		api?.statusPanel.addMessage("info", `Loaded ${loadedCount}/${subjectCodes.length}. Review, then use Enroll Selected or enroll manually.`);
	}
	async function quickEnrollAll() {
		const api = getApi$1();
		if (getIsEnrolling()) {
			api?.logger.warn("enrollment already in progress");
			return;
		}
		setIsEnrolling(true);
		try {
			try {
				if (!sessionStorage.getItem(SESSION_STORAGE_KEYS.accessToken)) {
					api?.logger.warn("no access_token in sessionStorage - session may have expired");
					api?.statusPanel.addMessage("error", "Session expired. Log in again before enrolling.");
					return;
				}
			} catch (err) {
				api?.logger.warn("cannot check sessionStorage for access_token:", err);
			}
			const panels = getSubjectPanels();
			const enrollable = panels.filter((panel) => {
				if (!isPanelExpanded(panel)) return false;
				return getCourseItems(panel).some((item) => isCourseSelected(item));
			});
			if (enrollable.length === 0) {
				const msg = panels.length === 0 ? "No subjects are listed. Search first, then load your saved courses." : "No courses are selected. Load saved courses first, or select them manually.";
				api?.logger.warn(msg);
				api?.statusPanel.addMessage("warn", msg);
				return;
			}
			api?.statusPanel.addMessage("info", `Enrolling ${enrollable.length} subject${enrollable.length === 1 ? "" : "s"}...`);
			let enrolled = 0;
			let failed = 0;
			const errors = [];
			for (const panel of enrollable) {
				const code = extractSubjectCode(panel) ?? "???";
				api?.logger.info(`[enroll-debug] enrolling ${code} (${enrolled + failed + 1}/${enrollable.length})`);
				api?.statusPanel.addMessage("info", `Enrolling ${code}... (${enrolled + failed + 1}/${enrollable.length})`);
				const enrollStartedAt = performance.now();
				if (!enrollSubject(panel, code)) {
					failed++;
					errors.push(`${code}: enroll button not found`);
					continue;
				}
				const requestResult = await waitForRequestComplete("SubjectApplication/SubjectSignin", 3e4, enrollStartedAt);
				if (!requestResult.completed) {
					failed++;
					errors.push(`${code}: timed out waiting for server response`);
					api?.logger.warn(`[enroll-debug] ${code}: no response within 30s`);
					continue;
				}
				if (requestResult.status !== null && requestResult.status >= 400) {
					failed++;
					errors.push(`${code}: server returned ${requestResult.status}`);
					api?.logger.warn(`[enroll-debug] ${code}: enrollment request completed with status=${requestResult.status}`);
					continue;
				}
				enrolled++;
				if (requestResult.status === null) api?.logger.info(`[enroll-debug] ${code}: enrollment request completed (status unavailable)`);
				else api?.logger.info(`[enroll-debug] ${code}: enrollment request completed with status=${requestResult.status}`);
			}
			let summary = `Done: ${enrolled} enrolled, ${failed} failed.`;
			if (errors.length > 0) summary += ` Errors: ${errors.join("; ")}`;
			api?.logger.info(summary);
			api?.statusPanel.addMessage(enrolled > 0 && failed === 0 ? "info" : "warn", summary);
		} finally {
			setIsEnrolling(false);
		}
	}
	var isLoadAndEnrolling = false;
	async function loadAndEnroll() {
		const api = getApi$1();
		if (getIsEnrolling() || isLoadAndEnrolling) {
			api?.logger.warn("enrollment already in progress");
			return;
		}
		isLoadAndEnrolling = true;
		try {
			const selections = await loadSelections();
			if (Object.keys(selections).length === 0) {
				api?.statusPanel.addMessage("warn", "No saved course selections. Save courses first.");
				return;
			}
			api?.statusPanel.addMessage("info", "Loading saved courses...");
			api?.statusPanel.expand();
			await loadStoredSelections();
			api?.statusPanel.addMessage("info", "Saved courses loaded. Starting enrollment...");
			await quickEnrollAll();
		} finally {
			isLoadAndEnrolling = false;
		}
	}
	function enrollSubject(panel, subjectCode) {
		const api = getApi$1();
		const enrollBtn = Array.from(panel.querySelectorAll("button")).find((btn) => isEnrollButtonText(btn.textContent ?? ""));
		if (!enrollBtn) {
			api?.logger.warn(`enroll button not found for ${subjectCode}`);
			return false;
		}
		enrollBtn.click();
		api?.logger.info(`[enroll-debug] clicked enroll for ${subjectCode}`);
		return true;
	}
	async function saveCurrentSelections() {
		const api = getApi$1();
		const panels = getSubjectPanels();
		api?.logger.info(`[save-debug] found ${panels.length} panels on page`);
		const existing = await loadSelections();
		let newCount = 0;
		for (const panel of panels) {
			const expanded = isPanelExpanded(panel);
			const headerText = (panel.querySelector("mat-expansion-panel-header")?.textContent ?? "").replace(/\s+/g, " ").trim().substring(0, 50);
			const courseItemCount = panel.querySelectorAll(".course-list-item-container").length;
			const selectedItemCount = panel.querySelectorAll(".course-list-item-container--selected").length;
			api?.logger.info(`[save-debug] panel "${headerText}": expanded=${expanded}, courses=${courseItemCount}, selected=${selectedItemCount}, classes=${panel.className.substring(0, 60)}`);
			if (!expanded) continue;
			const code = extractSubjectCode(panel);
			api?.logger.info(`[save-debug]   subjectCode=${code}`);
			if (!code) continue;
			const items = getCourseItems(panel);
			const selectedCodes = [];
			for (const item of items) {
				const isSelected = isCourseSelected(item);
				const courseCode = extractCourseCode(item);
				api?.logger.info(`[save-debug]   course=${courseCode}, selected=${isSelected}, classes=${item.className.substring(0, 60)}`);
				if (isSelected && courseCode) selectedCodes.push(courseCode);
			}
			if (selectedCodes.length > 0) {
				existing[code] = selectedCodes;
				newCount++;
				api?.logger.info(`[save-debug] saved ${selectedCodes.join(", ")} for ${code}`);
			}
		}
		if (newCount === 0) {
			api?.logger.warn("no selected courses found in expanded subjects");
			api?.statusPanel.addMessage("warn", "No selected courses found. Expand a subject and select courses first.");
			await renderModuleUI$1();
			return;
		}
		await saveSelections(existing);
		const totalSubjects = Object.keys(existing).length;
		api?.logger.info(`saved/updated ${newCount} subjects, total stored: ${totalSubjects}`, existing);
		api?.statusPanel.addMessage("info", `Saved ${newCount} subject${newCount === 1 ? "" : "s"}. Total stored: ${totalSubjects}.`);
		await renderModuleUI$1();
	}
	function isElementAvailable(element) {
		if (!element.isConnected) return false;
		if (element instanceof HTMLButtonElement && element.disabled) return false;
		let current = element;
		while (current) {
			if (current.hidden || current.hasAttribute("hidden") || current.hasAttribute("inert") || current.getAttribute("aria-hidden") === "true" || current.getAttribute("aria-disabled") === "true") return false;
			const style = window.getComputedStyle(current);
			if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse" || current === element && style.pointerEvents === "none") return false;
			current = current.parentElement;
		}
		return true;
	}
	var runSequence = 0;
	function monotonicNow() {
		try {
			return performance.now();
		} catch {
			return Date.now();
		}
	}
	function formatDetails(details) {
		return Object.entries(details).filter(([, value]) => value !== void 0).map(([key, value]) => `${key}=${value === null ? "null" : String(value)}`).join(" ");
	}
	function createPlannerDiagnostics(operation) {
		const startedAt = monotonicNow();
		const runId = `planner-${Date.now().toString(36)}-${++runSequence}`;
		return {
			runId,
			log(event, details = {}) {
				try {
					const elapsedMs = Math.round(monotonicNow() - startedAt);
					const tail = formatDetails(details);
					console.info(`[NPU:planner] ${runId} ${operation} +${elapsedMs}ms ${event}${tail ? ` ${tail}` : ""}`);
				} catch {}
			}
		};
	}
	var RUSH_PATHS = {
		course: "subjects/registration",
		exam: "exams/overview/registration"
	};
	var REDIRECT_COUNT_KEY = "npu:rushRedirectCount";
	var MAX_REDIRECTS = 2;
	function hasAccessToken() {
		try {
			return Boolean(sessionStorage.getItem(SESSION_STORAGE_KEYS.accessToken));
		} catch {
			return false;
		}
	}
	function getPortalPrefix(pathname = window.location.pathname) {
		return pathname.split("/")[1] || "hallgatoi";
	}
	function buildRushUrl(kind, pathname, origin) {
		return `${origin}/${getPortalPrefix(pathname)}/${RUSH_PATHS[kind]}`;
	}
	function isOnRushPage(kind, path) {
		return path.includes(`/${RUSH_PATHS[kind]}`);
	}
	function isOnLoginPage(path) {
		return path.endsWith("/login") || path === "/login";
	}
	function readRedirectCount() {
		try {
			const raw = sessionStorage.getItem(REDIRECT_COUNT_KEY);
			const parsed = raw === null ? 0 : Number.parseInt(raw, 10);
			return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
		} catch {
			return 0;
		}
	}
	function noteRedirect() {
		try {
			sessionStorage.setItem(REDIRECT_COUNT_KEY, String(readRedirectCount() + 1));
		} catch {}
	}
	function clearRedirectBudget() {
		try {
			sessionStorage.removeItem(REDIRECT_COUNT_KEY);
		} catch {}
	}
	function decideRushRedirect(kind, path, authenticated, redirectCount = readRedirectCount(), origin = window.location.origin) {
		if (isOnRushPage(kind, path)) return { action: "already-there" };
		if (!authenticated || isOnLoginPage(path)) return { action: "wait-for-login" };
		if (redirectCount >= MAX_REDIRECTS) return { action: "budget-exhausted" };
		return {
			action: "navigate",
			url: buildRushUrl(kind, path, origin)
		};
	}
	function performRushRedirect(url) {
		noteRedirect();
		window.location.href = url;
	}
	var PLANNED_SUBJECTS_ENDPOINT = "SubjectApplication/ScheduledSubjectsWithScheduledCourses";
	var WARNING_MODAL_STATES_ENDPOINT = "ContextUserProfile/GetSubjectSigninWarningModalsStates";
	function readAccessToken() {
		try {
			return sessionStorage.getItem(SESSION_STORAGE_KEYS.accessToken);
		} catch {
			return null;
		}
	}
	function resolveApiBase() {
		try {
			const entry = performance.getEntriesByType("resource").map((resource) => resource.name).find((name) => name.includes("/api/SubjectApplication/"));
			if (entry) {
				const marker = entry.indexOf("/api/");
				if (marker !== -1) return entry.slice(0, marker + 5);
			}
		} catch {}
		return `${window.location.origin}/${getPortalPrefix()}/api/`;
	}
	function resolveTermId() {
		let latest = null;
		try {
			for (const resource of performance.getEntriesByType("resource")) {
				if (!resource.name.includes("/api/SubjectApplication/")) continue;
				let termId = null;
				try {
					termId = new URL(resource.name).searchParams.get("request.termId");
				} catch {
					continue;
				}
				if (!termId) continue;
				if (!latest || resource.startTime >= latest.startTime) latest = {
					termId,
					startTime: resource.startTime
				};
			}
		} catch {
			return null;
		}
		return latest?.termId ?? null;
	}
	function isPlannerApiUsable() {
		return readAccessToken() !== null && resolveTermId() !== null;
	}
	function isRetryableStatus(status) {
		return status === 429 || status >= 500;
	}
	async function getJson(path, params) {
		const token = readAccessToken();
		if (!token) return {
			envelope: null,
			failure: "no-token",
			status: null
		};
		const url = new URL(resolveApiBase() + path);
		for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
		let lastStatus = null;
		let lastFailure = "network";
		for (let attempt = 1; attempt <= PLANNER_TIMING.apiMaxAttempts; attempt++) {
			const controller = new AbortController();
			const timer = setTimeout(() => controller.abort(), PLANNER_TIMING.apiRequestTimeoutMs);
			try {
				const response = await fetch(url.toString(), {
					method: "GET",
					headers: {
						Authorization: `Bearer ${token}`,
						Accept: "application/json"
					},
					credentials: "include",
					signal: controller.signal
				});
				lastStatus = response.status;
				if (response.status === 401 || response.status === 403) return {
					envelope: null,
					failure: "unauthorized",
					status: response.status
				};
				if (!response.ok) {
					lastFailure = "server-error";
					if (!isRetryableStatus(response.status)) return {
						envelope: null,
						failure: "server-error",
						status: response.status
					};
				} else try {
					return {
						envelope: await response.json(),
						failure: null,
						status: response.status
					};
				} catch {
					return {
						envelope: null,
						failure: "malformed",
						status: response.status
					};
				}
			} catch {
				lastFailure = "network";
			} finally {
				clearTimeout(timer);
			}
			if (attempt < PLANNER_TIMING.apiMaxAttempts) await delay(PLANNER_TIMING.apiRetryBaseDelayMs * attempt);
		}
		return {
			envelope: null,
			failure: lastFailure,
			status: lastStatus
		};
	}
	function asRecord(value) {
		return typeof value === "object" && value !== null ? value : null;
	}
	function toPlannedSubject(raw) {
		const record = asRecord(raw);
		if (!record) return null;
		const code = typeof record.code === "string" ? record.code.trim() : "";
		if (!code) return null;
		const courseIds = Array.isArray(record.scheduledCourseIds) ? record.scheduledCourseIds.filter((id) => typeof id === "string") : [];
		const uiState = asRecord(record.uiDisplayState);
		return {
			code,
			title: typeof record.title === "string" ? record.title : "",
			scheduledCourseIds: courseIds,
			isRegistered: record.isRegistered === true,
			isWaiting: record.isWaiting === true,
			isInProgress: record.isInProgress === true,
			isCompleted: record.isCompleted === true,
			uiDisplayStateType: typeof uiState?.type === "number" ? uiState.type : null
		};
	}
	async function fetchPlannedSubjects(termId) {
		const resolvedTermId = termId ?? resolveTermId();
		if (!resolvedTermId) return {
			ok: false,
			failure: "no-term",
			status: null,
			subjects: []
		};
		const { envelope, failure, status } = await getJson(PLANNED_SUBJECTS_ENDPOINT, {
			"request.termId": resolvedTermId,
			"request.withRegisteredSubjects": "true"
		});
		if (failure) return {
			ok: false,
			failure,
			status,
			subjects: []
		};
		if (!Array.isArray(envelope?.data)) return {
			ok: false,
			failure: "malformed",
			status,
			subjects: []
		};
		return {
			ok: true,
			failure: null,
			status,
			subjects: envelope.data.map(toPlannedSubject).filter((subject) => subject !== null)
		};
	}
	async function fetchWarningModalStates() {
		if (!isPlannerApiUsable()) return {
			scheduledCoursesInTimetableSuppressed: null,
			oneSubjectCanBeTakenSuppressed: null
		};
		const { envelope } = await getJson(WARNING_MODAL_STATES_ENDPOINT, {});
		const data = asRecord(envelope?.data);
		return {
			scheduledCoursesInTimetableSuppressed: typeof data?.scheduledCoursesInTimetableDontAppearAgain === "boolean" ? data.scheduledCoursesInTimetableDontAppearAgain : null,
			oneSubjectCanBeTakenSuppressed: typeof data?.oneSubjectCanBeTakenDontAppearAgain === "boolean" ? data.oneSubjectCanBeTakenDontAppearAgain : null
		};
	}
	var PLANNER_ROOT_SELECTOR = "neptun-timetable-planner";
	var PLANNER_LIST_SELECTOR = "neptun-timetable-planner-list-view";
	var PLANNER_TOGGLE_SELECTOR = "button.timetable-planner__toggle-button";
	var PLANNER_VIEW_SELECT_ID = "timetable-planner-view-typeSelect";
	var PLANNER_SUBJECT_CONTAINER_ID_PREFIX = "signed-and-scheduled-subjects";
	function isListViewText(text) {
		const normalized = normalizeText$1(text);
		return normalized.includes("lista nezet") || normalized.includes("list view");
	}
	function isPlannerExplicitlyEmpty(root) {
		const text = normalizeText$1(root.textContent ?? "");
		if (!text) return false;
		return [
			"nincs megjelenitheto adat",
			"nincs tervezohoz adott targy",
			"no planned subjects",
			"no data to display"
		].some((message) => text.includes(message));
	}
	function getPlannerRoot() {
		return document.querySelector(PLANNER_ROOT_SELECTOR);
	}
	function isInPlannerScope(element) {
		return element.closest(`${PLANNER_ROOT_SELECTOR}, ${PLANNER_LIST_SELECTOR}`) !== null;
	}
	function getPlannerListRoot() {
		return Array.from(document.querySelectorAll(PLANNER_LIST_SELECTOR)).find((root) => isElementAvailable(root)) ?? null;
	}
	function getPlannerSubjectPanels(root) {
		const scoped = Array.from(root.querySelectorAll("neptun-subject-list-item mat-expansion-panel"));
		return (scoped.length > 0 ? scoped : Array.from(root.querySelectorAll("mat-expansion-panel"))).filter(isPlannerSubjectPanel);
	}
	function isPlannerSubjectPanel(panel) {
		if (!isInPlannerScope(panel)) return false;
		const id = panel.closest("[id]")?.id ?? "";
		if (!id) return true;
		return !id.startsWith("subject-registration") || id.startsWith(PLANNER_SUBJECT_CONTAINER_ID_PREFIX);
	}
	function isPlannerToggleText(text) {
		const normalized = normalizeText$1(text);
		return normalized.includes("orarendtervezo") || normalized.includes("timetable planner");
	}
	function findPlannerToggle() {
		const availableExact = Array.from(document.querySelectorAll(PLANNER_TOGGLE_SELECTOR)).find((button) => isElementAvailable(button));
		if (availableExact) return availableExact;
		return Array.from(document.querySelectorAll("button")).find((button) => isElementAvailable(button) && isPlannerToggleText(`${button.getAttribute("aria-label") ?? ""} ${button.textContent ?? ""}`)) ?? null;
	}
	function findPlannerViewControl() {
		const exact = document.getElementById(PLANNER_VIEW_SELECT_ID);
		if (exact && isElementAvailable(exact)) return exact;
		const planner = getPlannerRoot();
		if (!planner) return null;
		return Array.from(planner.querySelectorAll(`#${PLANNER_VIEW_SELECT_ID}, neptun-form-select-v2 mat-select, neptun-form-select-v2 [role="combobox"], neptun-form-select-v2`)).find((control) => isElementAvailable(control)) ?? null;
	}
	function getViewClickTarget(control) {
		return control.querySelector("[role=\"combobox\"], mat-select, .mat-mdc-select-trigger") ?? control;
	}
	function findListViewOption() {
		return Array.from(document.querySelectorAll("mat-option, [role=\"option\"]")).find((option) => isElementAvailable(option) && isListViewText(option.textContent ?? "")) ?? null;
	}
	function readPlannerOpenState() {
		if (getPlannerListRoot() || findPlannerViewControl()) return "open";
		const toggle = findPlannerToggle();
		if (!toggle) return "unknown";
		const label = normalizeText$1(`${toggle.getAttribute("aria-label") ?? ""} ${toggle.textContent ?? ""}`);
		if (label.includes("megnyit") || label.includes("open")) return "closed";
		if (label.includes("bezar") || label.includes("close")) return "open";
		if (isPlannerToggleText(label)) return "closed";
		return "unknown";
	}
	var ControlActionGate = class {
		lastActionAt = new Map();
		attempts = new Map();
		canAct(key, cooldownMs) {
			if (this.attemptsFor(key) >= PLANNER_TIMING.controlActionMaxAttempts) return false;
			const last = this.lastActionAt.get(key);
			return last === void 0 || Date.now() - last >= cooldownMs;
		}
		record(key) {
			this.lastActionAt.set(key, Date.now());
			this.attempts.set(key, this.attemptsFor(key) + 1);
		}
		attemptsFor(key) {
			return this.attempts.get(key) ?? 0;
		}
	};
	async function acquirePlannerListView(deadline, diagnostics) {
		const gate = new ControlActionGate();
		let openedPlanner = false;
		let switchedToList = false;
		let lastState = "";
		while (Date.now() < deadline) {
			const listRoot = getPlannerListRoot();
			if (listRoot) return {
				root: listRoot,
				openedPlanner,
				switchedToList,
				error: null
			};
			const openState = readPlannerOpenState();
			const viewControl = findPlannerViewControl();
			const state = `${openState}|${viewControl ? "view" : "no-view"}`;
			if (state !== lastState) {
				lastState = state;
				diagnostics.log("acquire:state", {
					open: openState,
					viewControl: viewControl !== null,
					toggleAttempts: gate.attemptsFor("toggle"),
					viewAttempts: gate.attemptsFor("view")
				});
			}
			if (openState === "closed") {
				const toggle = findPlannerToggle();
				if (toggle && gate.canAct("toggle", PLANNER_TIMING.controlActionSettleMs)) {
					diagnostics.log("acquire:toggle-click", { attempt: gate.attemptsFor("toggle") + 1 });
					toggle.click();
					gate.record("toggle");
					openedPlanner = true;
				}
				await delay(PLANNER_TIMING.domPollIntervalMs);
				continue;
			}
			if (viewControl && !isListViewText(viewControl.textContent ?? "")) {
				const listOption = findListViewOption();
				if (listOption) {
					diagnostics.log("acquire:list-option-click");
					listOption.click();
					gate.record("view");
					switchedToList = true;
				} else if (gate.canAct("view", PLANNER_TIMING.controlActionCooldownMs)) {
					diagnostics.log("acquire:view-selector-click", { attempt: gate.attemptsFor("view") + 1 });
					getViewClickTarget(viewControl).click();
					gate.record("view");
				}
			}
			await delay(PLANNER_TIMING.domPollIntervalMs);
		}
		return {
			root: null,
			openedPlanner,
			switchedToList,
			error: describeAcquisitionFailure(readPlannerOpenState(), gate)
		};
	}
	function describeAcquisitionFailure(state, gate) {
		if (state === "unknown") return "Neptun timetable planner toggle action could not be identified safely";
		if (state === "closed") return gate.attemptsFor("toggle") > 0 ? `Neptun timetable planner did not stay open after ${gate.attemptsFor("toggle")} attempts` : "Neptun timetable planner did not open in time";
		return "Neptun timetable planner list did not render in time";
	}
	async function preparePlannerListView(options = {}) {
		const diagnostics = options.diagnostics ?? createPlannerDiagnostics(options.operation ?? "prepare");
		const timeoutMs = options.entryPointTimeoutMs ?? PLANNER_TIMING.interactiveReadinessTimeoutMs;
		diagnostics.log("prepare:start", {
			readinessTimeoutMs: timeoutMs,
			pollIntervalMs: PLANNER_TIMING.domPollIntervalMs
		});
		const result = await acquirePlannerListView(Date.now() + timeoutMs, diagnostics);
		diagnostics.log(result.root ? "prepare:ready" : "prepare:failed", {
			openedPlanner: result.openedPlanner,
			switchedToList: result.switchedToList,
			failure: result.error
		});
		return result;
	}
	function findEnrollmentButton$1(panel) {
		return Array.from(panel.querySelectorAll("button")).find((button) => isEnrollButtonText(button.textContent ?? "")) ?? null;
	}
	function countSelectedCourseItems(panel) {
		return getCourseItems(panel).filter((item) => isCourseSelected(item)).length;
	}
	function readExpandedPlannerSubject(subjectCode, panel) {
		const selectedCourseItems = getCourseItems(panel).filter((item) => isCourseSelected(item));
		const courseCodes = Array.from(new Set(selectedCourseItems.map((item) => extractCourseCode(item)).filter((code) => code !== null)));
		const enrollmentButton = findEnrollmentButton$1(panel);
		let issue = null;
		if (selectedCourseItems.length === 0) issue = `${subjectCode}: no planned course is selected`;
		else if (courseCodes.length !== selectedCourseItems.length) issue = `${subjectCode}: one or more planned course codes could not be read`;
		else if (!enrollmentButton) issue = `${subjectCode}: already registered or enrollment action unavailable`;
		else if (!isElementAvailable(enrollmentButton)) issue = `${subjectCode}: enrollment action unavailable`;
		return {
			subjectCode,
			panel,
			selectedCourseItems,
			courseCodes,
			enrollmentButton,
			available: issue === null,
			issue
		};
	}
	function readPlannerSubjectTarget(subjectCode, preferredPanel) {
		const root = getPlannerListRoot();
		if (!root) return null;
		let panel = preferredPanel?.isConnected && root.contains(preferredPanel) ? preferredPanel : void 0;
		if (!panel) {
			const matches = getPlannerSubjectPanels(root).filter((candidate) => extractSubjectCode(candidate) === subjectCode);
			if (matches.length !== 1) return null;
			panel = matches[0];
		}
		return readExpandedPlannerSubject(subjectCode, panel);
	}
	async function waitForStableSubjectList(root, deadline, apiPlannedCount, diagnostics) {
		let lastSignature = "";
		let stableSince = Date.now();
		while (Date.now() < deadline) {
			const panels = getPlannerSubjectPanels(root);
			const codes = panels.map((panel) => extractSubjectCode(panel));
			if (panels.length > 0 && codes.every((code) => code !== null)) {
				const matchesApi = apiPlannedCount === null || panels.length >= apiPlannedCount;
				const signature = codes.join("|");
				if (matchesApi && signature === lastSignature) {
					if (Date.now() - stableSince >= PLANNER_TIMING.listStabilityWindowMs) return {
						panels,
						explicitlyEmpty: false
					};
				} else {
					lastSignature = signature;
					stableSince = Date.now();
				}
			}
			if (apiPlannedCount === 0) {
				diagnostics.log("subject-list:empty-confirmed-by-api");
				return {
					panels: [],
					explicitlyEmpty: true
				};
			}
			if (panels.length === 0 && isPlannerExplicitlyEmpty(root)) {
				diagnostics.log("subject-list:empty-state-rendered");
				return {
					panels: [],
					explicitlyEmpty: true
				};
			}
			await delay(PLANNER_TIMING.domPollIntervalMs);
		}
		return {
			panels: getPlannerSubjectPanels(root),
			explicitlyEmpty: false
		};
	}
	async function collectPlannerSnapshot(options = {}) {
		const diagnostics = options.diagnostics ?? createPlannerDiagnostics(options.operation ?? "prepare");
		const contentTimeoutMs = options.contentTimeoutMs ?? PLANNER_TIMING.interactiveReadinessTimeoutMs;
		const apiPromise = fetchPlannedSubjects().catch(() => null);
		const preparation = await preparePlannerListView({
			...options,
			diagnostics
		});
		const apiResult = await apiPromise;
		const plannedFromApi = apiResult?.ok ? apiResult.subjects : null;
		const apiPlannedCount = plannedFromApi?.length ?? null;
		diagnostics.log("api:planned-subjects", {
			ok: apiResult?.ok ?? false,
			failure: apiResult ? apiResult.failure ?? "none" : "unavailable",
			count: apiPlannedCount
		});
		if (!preparation.root) return {
			diagnosticRunId: diagnostics.runId,
			preparation,
			contentReady: false,
			listedSubjects: 0,
			subjects: [],
			plannedFromApi,
			issues: [preparation.error ?? "Neptun timetable planner list is unavailable"]
		};
		const issues = [];
		const subjects = [];
		const contentDeadline = Date.now() + contentTimeoutMs;
		diagnostics.log("subject-list:waiting", {
			timeoutMs: contentTimeoutMs,
			stabilityWindowMs: PLANNER_TIMING.listStabilityWindowMs,
			expectedFromApi: apiPlannedCount
		});
		const { panels: plannerPanels, explicitlyEmpty } = await waitForStableSubjectList(preparation.root, contentDeadline, apiPlannedCount, diagnostics);
		const subjectEntries = plannerPanels.map((panel) => ({
			panel,
			subjectCode: extractSubjectCode(panel)
		})).filter((entry) => entry.subjectCode !== null);
		if (subjectEntries.length === 0) {
			diagnostics.log("snapshot:complete", {
				contentReady: explicitlyEmpty,
				listedSubjects: plannerPanels.length,
				readableSubjects: 0,
				issueCount: 1
			});
			return {
				diagnosticRunId: diagnostics.runId,
				preparation,
				contentReady: explicitlyEmpty,
				listedSubjects: plannerPanels.length,
				subjects,
				plannedFromApi,
				issues: [explicitlyEmpty ? "No planned subjects are visible in Neptun timetable planner list view" : plannerPanels.length === 0 ? "Neptun timetable planner subjects did not finish loading" : "Planner subjects are visible, but their subject codes could not be read safely"]
			};
		}
		diagnostics.log("subject-list:ready", {
			panelCount: plannerPanels.length,
			readableCount: subjectEntries.length
		});
		const expandedEntries = [];
		for (const { subjectCode, panel } of subjectEntries) {
			if (!panel.isConnected) {
				issues.push(`${subjectCode}: planner subject disappeared before expansion`);
				continue;
			}
			if (!await expandPanel(panel)) {
				issues.push(`${subjectCode}: planner subject could not be expanded`);
				continue;
			}
			expandedEntries.push({
				subjectCode,
				panel
			});
		}
		diagnostics.log("subject-panels:expanded", {
			expandedCount: expandedEntries.length,
			failedCount: subjectEntries.length - expandedEntries.length
		});
		const expectedSelectedBySubject = new Map();
		for (const planned of plannedFromApi ?? []) expectedSelectedBySubject.set(planned.code, planned.scheduledCourseIds.length);
		const emptySelectionGraceMs = Math.max(PLANNER_TIMING.emptySelectionGraceMinMs, Math.round(contentTimeoutMs * PLANNER_TIMING.emptySelectionGraceRatio));
		diagnostics.log("course-rows:waiting", {
			timeoutMs: contentTimeoutMs,
			expectationSource: expectedSelectedBySubject.size > 0 ? "api" : "stability",
			stabilityWindowMs: PLANNER_TIMING.courseSelectionStabilityWindowMs,
			emptySelectionGraceMs
		});
		const readSelectionSignature = () => expandedEntries.map(({ subjectCode, panel }) => `${subjectCode}:${countSelectedCourseItems(panel)}`).join("|");
		const waitStartedAt = Date.now();
		const emptySelectionDeadline = waitStartedAt + emptySelectionGraceMs;
		let lastSignature = readSelectionSignature();
		let signatureStableSince = Date.now();
		while (Date.now() < contentDeadline) {
			const signature = readSelectionSignature();
			if (signature !== lastSignature) {
				lastSignature = signature;
				signatureStableSince = Date.now();
			}
			const everyPanelHasRows = expandedEntries.every(({ panel }) => getCourseItems(panel).length > 0);
			const selectionResolved = expandedEntries.every(({ subjectCode, panel }) => {
				const expected = expectedSelectedBySubject.get(subjectCode);
				const actual = countSelectedCourseItems(panel);
				if (expected !== void 0) return actual >= expected;
				return actual > 0 || Date.now() >= emptySelectionDeadline;
			});
			const selectionSettled = Date.now() - signatureStableSince >= PLANNER_TIMING.courseSelectionStabilityWindowMs;
			if (everyPanelHasRows && selectionResolved && selectionSettled) break;
			await delay(PLANNER_TIMING.domPollIntervalMs);
		}
		const unmetExpectations = expandedEntries.filter(({ subjectCode, panel }) => {
			const expected = expectedSelectedBySubject.get(subjectCode);
			return expected !== void 0 && countSelectedCourseItems(panel) < expected;
		}).length;
		diagnostics.log("course-rows:ready", {
			waitedMs: Date.now() - waitStartedAt,
			selectedRows: expandedEntries.reduce((sum, { panel }) => sum + countSelectedCourseItems(panel), 0),
			expectedRows: expectedSelectedBySubject.size > 0 ? Array.from(expectedSelectedBySubject.values()).reduce((sum, count) => sum + count, 0) : null,
			unmetExpectations
		});
		for (const { subjectCode, panel } of expandedEntries) {
			if (getCourseItems(panel).length === 0) {
				issues.push(`${subjectCode}: planner course rows did not finish loading`);
				continue;
			}
			const liveTarget = readPlannerSubjectTarget(subjectCode, panel);
			if (!liveTarget) {
				issues.push(`${subjectCode}: planner subject disappeared after expansion`);
				continue;
			}
			subjects.push(liveTarget);
			if (liveTarget.issue) issues.push(liveTarget.issue);
		}
		diagnostics.log("snapshot:complete", {
			contentReady: true,
			listedSubjects: plannerPanels.length,
			readableSubjects: subjects.length,
			issueCount: issues.length
		});
		return {
			diagnosticRunId: diagnostics.runId,
			preparation,
			contentReady: true,
			listedSubjects: plannerPanels.length,
			subjects,
			plannedFromApi,
			issues
		};
	}
	function closePlannerSafely() {
		if (readPlannerOpenState() !== "open") return false;
		const toggle = findPlannerToggle();
		if (!toggle) return false;
		toggle.click();
		return true;
	}
	var NOTIFICATION_SELECTOR = [
		"neptun-push-notifications",
		".push-notifications-wrapper",
		".push-notifications",
		".cdk-overlay-pane",
		"[role=\"status\"]",
		"[role=\"alert\"]",
		"[aria-live=\"polite\"]",
		"[aria-live=\"assertive\"]"
	].join(", ");
	var NOTIFICATION_ITEM_SELECTOR = "neptun-push-notification-item";
	var SEPARATOR = " | ";
	function readText(element) {
		return (element.textContent ?? "").replace(/\s+/g, " ").trim();
	}
	function readNotificationTexts(options = {}) {
		const { root = document, exclude } = options;
		const available = (element) => isElementAvailable(element) && !exclude?.(element);
		const items = Array.from(root.querySelectorAll(NOTIFICATION_ITEM_SELECTOR)).filter(available).map(readText).filter(Boolean);
		if (items.length > 0) return items;
		const texts = Array.from(root.querySelectorAll(NOTIFICATION_SELECTOR)).filter(available).map(readText).filter(Boolean);
		const unique = Array.from(new Set(texts));
		return unique.filter((text) => !unique.some((other) => other !== text && other.includes(text)));
	}
	function readNotificationState(options = {}) {
		return readNotificationTexts(options).join(SEPARATOR);
	}
	function countOccurrences(haystack, needle) {
		if (!needle) return 0;
		let count = 0;
		let index = haystack.indexOf(needle);
		while (index !== -1) {
			count++;
			index = haystack.indexOf(needle, index + needle.length);
		}
		return count;
	}
	function countMarkerOccurrences(text, markers) {
		const normalized = normalizeText$1(text);
		return markers.reduce((total, marker) => total + countOccurrences(normalized, marker), 0);
	}
	function addedMarker(before, after, markers) {
		return countMarkerOccurrences(after, markers) > countMarkerOccurrences(before, markers);
	}
	function trimSharedWords(before, after) {
		const old = before.split(" ");
		const now = after.split(" ");
		let start = 0;
		while (start < old.length && start < now.length && old[start] === now[start]) start++;
		let end = 0;
		while (end < old.length - start && end < now.length - start && old[old.length - 1 - end] === now[now.length - 1 - end]) end++;
		return now.slice(start, now.length - end).join(" ");
	}
	function newNotificationText(before, after) {
		if (!after || after === before) return null;
		const remaining = before ? before.split(SEPARATOR) : [];
		const added = [];
		for (const segment of after.split(SEPARATOR)) {
			const index = remaining.indexOf(segment);
			if (index >= 0) remaining.splice(index, 1);
			else added.push(segment);
		}
		if (added.length === 0) return null;
		if (added.length === 1 && remaining.length === 1) return trimSharedWords(remaining[0], added[0]) || null;
		return added.join(SEPARATOR);
	}
	var ENROLLMENT_ENDPOINT = "SubjectApplication/SubjectSignin";
	var plannerEnrollmentInFlight = null;
	function emptyResult(error) {
		return {
			plannerReady: false,
			openedPlanner: false,
			listedSubjects: 0,
			plannedSubjects: 0,
			eligibleSubjects: 0,
			attempted: 0,
			enrolled: 0,
			failed: 0,
			skipped: 0,
			unconfirmed: 0,
			aborted: false,
			errors: error ? [error] : []
		};
	}
	function normalizeCodes(codes) {
		return codes.map((code) => code.replace(/\s+/g, "").toUpperCase()).sort();
	}
	function courseSelectionMatches(expected, actual) {
		const normalizedExpected = normalizeCodes(expected);
		const normalizedActual = normalizeCodes(actual);
		return normalizedExpected.length === normalizedActual.length && normalizedExpected.every((code, index) => code === normalizedActual[index]);
	}
	function isEnrollmentConfirmationDialog(dialog) {
		const text = normalizeText$1(dialog.textContent ?? "");
		if (text.includes("confirm subject registration") || text.includes("biztosan felveszi") || text.includes("targyfelvetel megerositese")) return true;
		const buttonLabels = Array.from(dialog.querySelectorAll("button")).map((button) => normalizeText$1(button.textContent ?? ""));
		const hasAccept = buttonLabels.some((label) => [
			"igen",
			"yes",
			"ok"
		].includes(label));
		const hasReject = buttonLabels.some((label) => [
			"nem",
			"no",
			"megse",
			"cancel"
		].includes(label));
		return hasAccept && hasReject;
	}
	function getVisibleDialogs() {
		return Array.from(document.querySelectorAll("[role=\"dialog\"], mat-dialog-container, .mat-mdc-dialog-container")).filter((dialog) => isElementAvailable(dialog) && isEnrollmentConfirmationDialog(dialog));
	}
	function getVisibleNotificationState() {
		return readNotificationState({ exclude: isEnrollmentConfirmationDialog });
	}
	var FAILURE_NOTIFICATION_MARKERS = [
		"sikertelen",
		"failed",
		"hiba",
		"error",
		"nincs targyjelentkezesi idoszak"
	];
	var RUN_FATAL_NOTIFICATION_MARKERS = [
		"nincs targyjelentkezesi idoszak",
		"no subject registration period",
		"lejart a targyjelentkezesi idoszak"
	];
	async function classifyFailedRequest(status, notificationStateBeforeClick) {
		const deadline = Date.now() + PLANNER_TIMING.notificationSettleMs;
		while (true) {
			const current = getVisibleNotificationState();
			if (addedMarker(notificationStateBeforeClick, current, RUN_FATAL_NOTIFICATION_MARKERS)) return "run-fatal";
			if (addedMarker(notificationStateBeforeClick, current, FAILURE_NOTIFICATION_MARKERS)) return "rejected";
			if (Date.now() >= deadline) break;
			await delay(PLANNER_TIMING.outcomePollIntervalMs);
		}
		if (status === 429 || status === 502 || status === 503 || status === 504) return "retryable";
		return "rejected";
	}
	function getEnrollmentRequests() {
		try {
			return performance.getEntriesByType("resource").filter((entry) => entry.name.includes(ENROLLMENT_ENDPOINT));
		} catch {
			return [];
		}
	}
	async function waitForEnrollmentOutcome(requestsBeforeClick, dialogsBeforeClick, timeoutMs = PLANNER_TIMING.enrollmentRequestTimeoutMs) {
		const startedWaitingAt = Date.now();
		while (Date.now() - startedWaitingAt < timeoutMs) {
			if (getVisibleDialogs().find((dialog) => !dialogsBeforeClick.has(dialog))) return { type: "confirmation-required" };
			const requests = getEnrollmentRequests();
			const request = requests.length > requestsBeforeClick ? requests[requests.length - 1] : null;
			if (request) {
				const responseStatus = request.responseStatus;
				return {
					type: "request",
					status: typeof responseStatus === "number" ? responseStatus : null
				};
			}
			await delay(PLANNER_TIMING.outcomePollIntervalMs);
		}
		return { type: "timeout" };
	}
	function hasVisibleEnrollmentAction(subjectCode) {
		const root = getPlannerListRoot();
		if (!root) return false;
		return getPlannerSubjectPanels(root).filter((panel) => extractSubjectCode(panel) === subjectCode).some((panel) => Array.from(panel.querySelectorAll("button")).some((button) => isEnrollButtonText(button.textContent ?? "") && isElementAvailable(button)));
	}
	async function waitForPlannerUiOutcome(subjectCode, notificationStateBeforeClick, timeoutMs = PLANNER_TIMING.enrollmentUiUpdateTimeoutMs) {
		const startedAt = Date.now();
		while (Date.now() - startedAt < timeoutMs) {
			if (!hasVisibleEnrollmentAction(subjectCode)) return "updated";
			const notificationState = getVisibleNotificationState();
			if (notificationState !== notificationStateBeforeClick && addedMarker(notificationStateBeforeClick, notificationState, FAILURE_NOTIFICATION_MARKERS)) return "failure-notification";
			await delay(PLANNER_TIMING.outcomePollIntervalMs);
		}
		return "timeout";
	}
	async function confirmEnrollment(subjectCode, apiUsable, notificationStateBeforeClick, diagnostics, knownToApi) {
		if (apiUsable) {
			await delay(PLANNER_TIMING.apiConfirmationDelayMs);
			const refreshed = await fetchPlannedSubjects().catch(() => null);
			if (refreshed?.ok) {
				const match = refreshed.subjects.find((subject) => subject.code === subjectCode);
				diagnostics.log("confirm:api", {
					found: match !== void 0,
					isRegistered: match?.isRegistered ?? null
				});
				if (!match) return knownToApi ? "registered" : "unknown";
				return match.isRegistered ? "registered" : "rejected";
			}
			diagnostics.log("confirm:api-unavailable", { failure: refreshed?.failure ?? "error" });
		}
		const uiOutcome = await waitForPlannerUiOutcome(subjectCode, notificationStateBeforeClick);
		diagnostics.log("confirm:ui", { outcome: uiOutcome });
		if (uiOutcome === "updated") return "registered";
		if (uiOutcome === "failure-notification") return "rejected";
		return "unknown";
	}
	function validateTarget(target) {
		const liveTarget = readPlannerSubjectTarget(target.subjectCode, target.panel);
		if (!liveTarget || !liveTarget.available || !liveTarget.enrollmentButton || !courseSelectionMatches(target.courseCodes, liveTarget.courseCodes)) return null;
		return liveTarget;
	}
	async function enrollSingleSubject(target, apiUsable, diagnostics, targetIndex, knownToApi) {
		let lastError = `${target.subjectCode}: enrollment did not complete`;
		for (let attempt = 1; attempt <= PLANNER_TIMING.enrollmentMaxAttempts; attempt++) {
			const liveTarget = validateTarget(target);
			if (!liveTarget?.enrollmentButton) {
				if (attempt > 1) {
					if (await confirmEnrollment(target.subjectCode, apiUsable, "", diagnostics, knownToApi) === "registered") return {
						outcome: "enrolled",
						error: null
					};
					return {
						outcome: "failed",
						error: lastError
					};
				}
				return {
					outcome: "selection-changed",
					error: `${target.subjectCode}: planner selection changed before enrollment`
				};
			}
			const dialogsBeforeClick = new Set(getVisibleDialogs());
			const notificationStateBeforeClick = getVisibleNotificationState();
			const requestsBeforeClick = getEnrollmentRequests().length;
			diagnostics.log("target:click", {
				targetIndex,
				attempt,
				priorRequestCount: requestsBeforeClick
			});
			liveTarget.enrollmentButton.click();
			const outcome = await waitForEnrollmentOutcome(requestsBeforeClick, dialogsBeforeClick);
			diagnostics.log("target:request-outcome", {
				targetIndex,
				attempt,
				outcome: outcome.type,
				status: outcome.type === "request" ? outcome.status : null
			});
			if (outcome.type === "confirmation-required") return {
				outcome: "aborted",
				error: `${target.subjectCode}: Neptun registration confirmation popup is enabled`
			};
			if (outcome.type === "timeout") {
				const confirmation = await confirmEnrollment(target.subjectCode, apiUsable, notificationStateBeforeClick, diagnostics, knownToApi);
				if (confirmation === "registered") return {
					outcome: "enrolled",
					error: null
				};
				return {
					outcome: confirmation === "rejected" ? "failed" : "unconfirmed",
					error: `${target.subjectCode}: timed out waiting for Neptun`
				};
			}
			if (outcome.status !== null && outcome.status >= 400) {
				const classification = await classifyFailedRequest(outcome.status, notificationStateBeforeClick);
				diagnostics.log("target:failure-classified", {
					targetIndex,
					attempt,
					status: outcome.status,
					classification
				});
				lastError = `${target.subjectCode}: server returned ${outcome.status}`;
				if (classification === "run-fatal") return {
					outcome: "run-fatal",
					error: `${target.subjectCode}: Neptun reports there is no open registration period`
				};
				if (classification === "rejected") return {
					outcome: "failed",
					error: lastError
				};
				if (attempt < PLANNER_TIMING.enrollmentMaxAttempts) {
					diagnostics.log("target:retry", {
						targetIndex,
						attempt,
						status: outcome.status
					});
					await delay(PLANNER_TIMING.enrollmentRetryBaseDelayMs * attempt);
				}
				continue;
			}
			const confirmation = await confirmEnrollment(target.subjectCode, apiUsable, notificationStateBeforeClick, diagnostics, knownToApi);
			if (confirmation === "registered") return {
				outcome: "enrolled",
				error: null
			};
			if (confirmation === "rejected") return {
				outcome: "failed",
				error: `${target.subjectCode}: Neptun reported enrollment failure`
			};
			return {
				outcome: "unconfirmed",
				error: `${target.subjectCode}: request completed but enrollment could not be confirmed`
			};
		}
		return {
			outcome: "failed",
			error: lastError
		};
	}
	async function runPlannerEnrollment(options) {
		const api = getApi$1();
		const diagnostics = createPlannerDiagnostics("enroll");
		const readinessTimeoutMs = options.plannerWaitTimeoutMs ?? PLANNER_TIMING.interactiveReadinessTimeoutMs;
		diagnostics.log("enroll:start", {
			readinessTimeoutMs,
			requestTimeoutMs: PLANNER_TIMING.enrollmentRequestTimeoutMs,
			maxAttemptsPerSubject: PLANNER_TIMING.enrollmentMaxAttempts
		});
		const snapshot = await collectPlannerSnapshot({
			entryPointTimeoutMs: readinessTimeoutMs,
			contentTimeoutMs: readinessTimeoutMs,
			diagnostics,
			operation: "enroll"
		});
		const apiUsable = snapshot.plannedFromApi !== null;
		const apiCodes = new Set((snapshot.plannedFromApi ?? []).map((subject) => subject.code));
		const registeredCodes = new Set((snapshot.plannedFromApi ?? []).filter((subject) => subject.isRegistered).map((subject) => subject.code));
		const eligibleTargets = snapshot.subjects.filter((subject) => subject.available && subject.enrollmentButton && !registeredCodes.has(subject.subjectCode));
		const result = {
			plannerReady: snapshot.preparation.root !== null && snapshot.contentReady,
			openedPlanner: snapshot.preparation.openedPlanner,
			listedSubjects: snapshot.listedSubjects,
			plannedSubjects: snapshot.subjects.length,
			eligibleSubjects: eligibleTargets.length,
			attempted: 0,
			enrolled: 0,
			failed: 0,
			skipped: snapshot.subjects.length - eligibleTargets.length,
			unconfirmed: 0,
			aborted: false,
			errors: [...snapshot.issues]
		};
		diagnostics.log("enroll:targets", {
			listedSubjects: result.listedSubjects,
			readableSubjects: result.plannedSubjects,
			eligibleSubjects: result.eligibleSubjects,
			skippedSubjects: result.skipped,
			alreadyRegistered: registeredCodes.size,
			apiUsable
		});
		if (!snapshot.preparation.root || !snapshot.contentReady) {
			diagnostics.log("enroll:blocked", { reason: "planner-not-ready" });
			api?.statusPanel.addMessage("warn", `${snapshot.preparation.error ?? (snapshot.issues.join("; ") || "Neptun timetable planner list is unavailable.")} Console run: ${diagnostics.runId}.`);
			return result;
		}
		if (eligibleTargets.length === 0) {
			diagnostics.log("enroll:blocked", { reason: "no-eligible-targets" });
			api?.statusPanel.addMessage("warn", registeredCodes.size > 0 && registeredCodes.size === snapshot.subjects.length ? `All ${registeredCodes.size} planned subjects are already registered. Nothing was clicked.` : `No enrollable planned subjects were found. Preview the planner and review unavailable items. Console run: ${diagnostics.runId}.`);
			return result;
		}
		try {
			if (!sessionStorage.getItem(SESSION_STORAGE_KEYS.accessToken)) {
				result.aborted = true;
				result.errors.push("Session expired");
				diagnostics.log("enroll:blocked", { reason: "session-expired" });
				api?.statusPanel.addMessage("error", `Session expired. Log in again before enrolling. Console run: ${diagnostics.runId}.`);
				return result;
			}
		} catch (error) {
			api?.logger.warn("cannot check sessionStorage before planner enrollment:", error);
		}
		if ((await fetchWarningModalStates().catch(() => null))?.scheduledCoursesInTimetableSuppressed === false) {
			diagnostics.log("enroll:warning-modal-active");
			api?.statusPanel.addMessage("warn", "Neptun’s registration confirmation popup is still enabled. If it appears, the run stops safely — tick “do not show again” in Neptun to avoid that.");
		}
		api?.statusPanel.expand();
		api?.statusPanel.addMessage("info", `Enrolling ${eligibleTargets.length} planned subject${eligibleTargets.length === 1 ? "" : "s"} sequentially...`);
		for (const [targetIndex, target] of eligibleTargets.entries()) {
			if (!validateTarget(target)?.enrollmentButton) {
				result.failed++;
				result.errors.push(`${target.subjectCode}: planner selection changed before enrollment`);
				diagnostics.log("target:skipped", {
					targetIndex,
					reason: "selection-changed"
				});
				continue;
			}
			result.attempted++;
			api?.statusPanel.addMessage("info", `Enrolling ${target.subjectCode}... (${result.attempted}/${eligibleTargets.length})`);
			const attemptResult = await enrollSingleSubject(target, apiUsable, diagnostics, targetIndex, apiCodes.has(target.subjectCode));
			if (attemptResult.error) result.errors.push(attemptResult.error);
			if (attemptResult.outcome === "enrolled") {
				result.enrolled++;
				continue;
			}
			if (attemptResult.outcome === "unconfirmed") {
				result.unconfirmed++;
				continue;
			}
			if (attemptResult.outcome === "run-fatal") {
				result.failed++;
				result.aborted = true;
				api?.statusPanel.addMessage("error", `Neptun reports there is no open course registration period. Stopped after the first subject; the remaining ${eligibleTargets.length - result.attempted} were not clicked. Console run: ${diagnostics.runId}.`);
				break;
			}
			if (attemptResult.outcome === "aborted") {
				result.failed++;
				result.aborted = true;
				api?.statusPanel.addMessage("error", `Neptun opened a registration confirmation. Complete or cancel it manually, enable “do not show again,” then retry. Remaining subjects were not clicked. Console run: ${diagnostics.runId}.`);
				break;
			}
			result.failed++;
		}
		const summary = `Planner enrollment: ${result.enrolled} enrolled, ${result.failed} failed, ${result.unconfirmed} unconfirmed, ${result.skipped} skipped.${result.aborted ? " Stopped safely." : ""}`;
		const summaryWithRunId = `${summary} Console run: ${diagnostics.runId}.`;
		diagnostics.log("enroll:complete", {
			enrolled: result.enrolled,
			failed: result.failed,
			unconfirmed: result.unconfirmed,
			skipped: result.skipped,
			aborted: result.aborted
		});
		api?.logger.info(summary, result);
		api?.statusPanel.addMessage(result.failed === 0 && result.unconfirmed === 0 && !result.aborted ? "info" : "warn", result.errors.length > 0 ? `${summaryWithRunId} ${result.errors.join("; ")}` : summaryWithRunId);
		return result;
	}
	function enrollPlannedCourses(options = {}) {
		if (plannerEnrollmentInFlight) return plannerEnrollmentInFlight;
		if (getIsEnrolling()) return Promise.resolve(emptyResult("Enrollment is already in progress"));
		setIsEnrolling(true);
		const run = runPlannerEnrollment(options);
		plannerEnrollmentInFlight = run;
		const clearInFlight = () => {
			if (plannerEnrollmentInFlight === run) plannerEnrollmentInFlight = null;
			setIsEnrolling(false);
		};
		run.then(clearInFlight, clearInFlight);
		return run;
	}
	var PREVIEW_ATTRIBUTE$1 = "data-npu-course-preview";
	var previewInFlight$1 = null;
	var plannerPreviewInFlight = null;
	function normalizeCode(code) {
		return code.replace(/\s+/g, "").toUpperCase();
	}
	function findEnrollmentButton(panel) {
		return Array.from(panel.querySelectorAll("button")).find((button) => isEnrollButtonText(button.textContent ?? "")) ?? null;
	}
	function clearCoursePreview() {
		document.querySelectorAll(`[${PREVIEW_ATTRIBUTE$1}]`).forEach((element) => {
			element.removeAttribute(PREVIEW_ATTRIBUTE$1);
		});
	}
	async function runCoursePreview() {
		const api = getApi$1();
		const selections = await loadSelections();
		const entries = Object.entries(selections);
		clearCoursePreview();
		ensureStyles();
		const result = {
			savedSubjects: entries.length,
			matchedSubjects: 0,
			savedCourses: Object.values(selections).reduce((sum, codes) => sum + codes.length, 0),
			matchedCourses: 0,
			selectedCourses: 0,
			enrollmentButtons: 0,
			availableEnrollmentButtons: 0,
			missing: []
		};
		if (entries.length === 0) {
			api?.statusPanel.addMessage("info", "No saved courses to preview. No course selections or enrollment buttons were clicked.");
			return result;
		}
		for (const [subjectCode, courseCodes] of entries) {
			const panel = findSubjectPanel(subjectCode);
			if (!panel) {
				result.missing.push(`${subjectCode}: subject not visible`);
				continue;
			}
			result.matchedSubjects++;
			panel.setAttribute(PREVIEW_ATTRIBUTE$1, "subject");
			if (!await expandPanel(panel)) {
				result.missing.push(`${subjectCode}: subject panel could not be expanded`);
				continue;
			}
			const livePanel = findSubjectPanel(subjectCode) ?? panel;
			livePanel.setAttribute(PREVIEW_ATTRIBUTE$1, "subject");
			const items = getCourseItems(livePanel);
			for (const courseCode of courseCodes) {
				const normalizedSavedCode = normalizeCode(courseCode);
				const item = items.find((candidate) => {
					const visibleCode = extractCourseCode(candidate);
					return visibleCode !== null && normalizeCode(visibleCode) === normalizedSavedCode;
				});
				if (!item) {
					result.missing.push(`${subjectCode}: ${courseCode} not visible`);
					continue;
				}
				result.matchedCourses++;
				if (isCourseSelected(item)) {
					result.selectedCourses++;
					item.setAttribute(PREVIEW_ATTRIBUTE$1, "selected-course");
				} else item.setAttribute(PREVIEW_ATTRIBUTE$1, "course");
			}
			const enrollmentButton = findEnrollmentButton(livePanel);
			if (!enrollmentButton) {
				result.missing.push(`${subjectCode}: enrollment button not visible`);
				continue;
			}
			result.enrollmentButtons++;
			if (isElementAvailable(enrollmentButton)) {
				result.availableEnrollmentButtons++;
				enrollmentButton.setAttribute(PREVIEW_ATTRIBUTE$1, "enrollment-button");
			} else {
				enrollmentButton.setAttribute(PREVIEW_ATTRIBUTE$1, "unavailable-enrollment-button");
				result.missing.push(`${subjectCode}: enrollment button unavailable`);
			}
		}
		api?.logger.info("course preview result", result);
		api?.statusPanel.addMessage(result.missing.length === 0 ? "info" : "warn", `Preview: ${result.matchedCourses}/${result.savedCourses} saved courses matched; ${result.availableEnrollmentButtons}/${result.enrollmentButtons} enrollment buttons available. No course selections or enrollment buttons were clicked.`);
		return result;
	}
	function previewSavedCourses() {
		if (previewInFlight$1) return previewInFlight$1;
		const run = runCoursePreview();
		previewInFlight$1 = run;
		const clearInFlight = () => {
			if (previewInFlight$1 === run) previewInFlight$1 = null;
		};
		run.then(clearInFlight, clearInFlight);
		return run;
	}
	async function runPlannerPreview() {
		const api = getApi$1();
		clearCoursePreview();
		ensureStyles();
		const diagnostics = createPlannerDiagnostics("preview");
		diagnostics.log("preview:start");
		const snapshot = await collectPlannerSnapshot({
			diagnostics,
			operation: "preview"
		});
		const result = {
			diagnosticRunId: snapshot.diagnosticRunId,
			contentReady: snapshot.contentReady,
			plannedSubjects: snapshot.subjects.length,
			plannedCourses: snapshot.subjects.reduce((sum, subject) => sum + subject.courseCodes.length, 0),
			enrollableSubjects: snapshot.subjects.filter((subject) => subject.available).length,
			unavailableSubjects: snapshot.subjects.filter((subject) => !subject.available).length,
			openedPlanner: snapshot.preparation.openedPlanner,
			switchedToList: snapshot.preparation.switchedToList,
			issues: snapshot.issues
		};
		for (const subject of snapshot.subjects) {
			subject.panel.setAttribute(PREVIEW_ATTRIBUTE$1, subject.available ? "subject" : "unavailable-subject");
			subject.selectedCourseItems.forEach((item) => {
				item.setAttribute(PREVIEW_ATTRIBUTE$1, "selected-course");
			});
			if (subject.enrollmentButton) subject.enrollmentButton.setAttribute(PREVIEW_ATTRIBUTE$1, subject.available ? "enrollment-button" : "unavailable-enrollment-button");
		}
		api?.logger.info("planner preview result", result);
		diagnostics.log("preview:complete", {
			contentReady: result.contentReady,
			plannedSubjects: result.plannedSubjects,
			plannedCourses: result.plannedCourses,
			enrollableSubjects: result.enrollableSubjects,
			issueCount: result.issues.length
		});
		if (!result.contentReady) {
			api?.statusPanel.addMessage("warn", `Planner preview could not read a fully loaded subject list: ${result.issues.join("; ")}. No course, planner-selection, or enrollment controls were clicked. Console run: ${result.diagnosticRunId}.`);
			return result;
		}
		api?.statusPanel.addMessage(result.issues.length === 0 ? "info" : "warn", `Planner preview: ${result.enrollableSubjects}/${result.plannedSubjects} subjects ready; ${result.plannedCourses} planned courses found. Only planner view controls and subject headers may have been opened. No course, planner-selection, or enrollment controls were clicked. Console run: ${result.diagnosticRunId}.`);
		return result;
	}
	function previewPlannedCourses() {
		if (plannerPreviewInFlight) return plannerPreviewInFlight;
		const run = runPlannerPreview();
		plannerPreviewInFlight = run;
		const clearInFlight = () => {
			if (plannerPreviewInFlight === run) plannerPreviewInFlight = null;
		};
		run.then(clearInFlight, clearInFlight);
		return run;
	}
	function logged$1(label, action) {
		return () => {
			action().catch((err) => getApi$1()?.logger.error(`${label} failed:`, err));
		};
	}
	function guardedEnroll(label, action) {
		const run = logged$1(label, action);
		return () => {
			if (!getIsEnrolling()) run();
		};
	}
	function renderSavedSelections(selections) {
		return el("div", { class: "npu-card" }, Object.entries(selections).map(([subject, courses]) => {
			const remove = el("button", {
				class: "npu-remove",
				text: "−",
				title: `Remove saved courses for ${subject}`
			});
			remove.type = "button";
			remove.addEventListener("click", logged$1("remove subject", () => removeSingleSubject(subject).then(() => renderModuleUI$1())));
			return row(el("span", { class: "npu-row-title" }, [el("div", {
				class: "npu-text-strong",
				text: subject
			}), el("div", {
				class: "npu-footnote",
				text: courses.join(", ")
			})]), remove);
		}));
	}
	async function renderModuleUI$1() {
		const api = getApi$1();
		if (!api) return;
		clearCoursePreview();
		const selections = await loadSelections();
		const subjectCount = Object.keys(selections).length;
		const courseCount = Object.values(selections).reduce((sum, arr) => sum + arr.length, 0);
		const hasStored = subjectCount > 0;
		const planner = card([
			el("div", {
				class: "npu-text-strong",
				text: "Timetable planner"
			}),
			el("div", { class: "npu-inline" }, [
				button("Preview Planner", {
					small: true,
					title: "Open Neptun timetable planner list view and highlight its exact planned courses without changing selections or enrolling",
					onClick: logged$1("planner preview", () => previewPlannedCourses())
				}),
				button("Enroll Planner", {
					variant: "filled",
					small: true,
					title: "Immediately revalidate the exact timetable-planner courses, then click every valid visible enrollment button sequentially",
					onClick: guardedEnroll("planner enrollment", () => enrollPlannedCourses())
				}),
				button("Clear Preview", {
					variant: "plain",
					small: true,
					onClick: () => {
						clearCoursePreview();
						api.statusPanel.addMessage("info", "Course preview cleared.");
					}
				})
			]),
			footnote("Put exact courses in Neptun’s timetable planner, then Preview Planner. Enroll Planner starts immediately, never changes planner or course selections, and continues through every still-valid subject. Disable Neptun’s own registration popup first. Privacy-safe diagnostics are always logged under [NPU:planner].")
		], {
			padded: true,
			class: "npu-stack"
		});
		const localActions = el("div", { class: "npu-inline" }, [button("Save Local", {
			small: true,
			title: "Save selections from the currently loaded subject list as a local fallback",
			onClick: logged$1("save selections", () => saveCurrentSelections())
		})]);
		if (hasStored) localActions.append(button("Load", {
			small: true,
			onClick: logged$1("load selections", () => loadStoredSelections())
		}), button("Preview Saved", {
			small: true,
			title: "Expand saved subjects and highlight matches without clicking course or enrollment controls",
			onClick: logged$1("course preview", () => previewSavedCourses())
		}), button("Local Load + Enroll", {
			variant: "tinted",
			small: true,
			title: "Fallback: load locally saved courses from the subject list, then enroll each subject",
			onClick: guardedEnroll("load & enroll", () => loadAndEnroll())
		}), button("Enroll Selected", {
			variant: "tinted",
			small: true,
			title: "Enroll subjects with courses already selected",
			onClick: guardedEnroll("quick enroll", () => quickEnrollAll())
		}), button("Clear Saved", {
			variant: "danger",
			small: true,
			onClick: logged$1("clear selections", () => handleClear())
		}));
		const local = card([disclosure(el("span", { class: "npu-row-title" }, [el("div", { text: "Local fallback" }), el("div", {
			class: "npu-footnote",
			text: hasStored ? `${subjectCount} subjects, ${courseCount} courses saved` : "Local buttons are the fallback when the planner is empty."
		})]), [el("div", { class: "npu-stack" }, [
			hasStored && renderSavedSelections(selections),
			localActions,
			hasStored && footnote("Local buttons are the fallback when the planner is empty.")
		])], hasStored)]);
		const container = el("div", { class: "npu-stack" }, [
			el("div", {
				class: "npu-heading",
				text: "Course Store"
			}),
			planner,
			local,
			isDebugEnabled() && footnote(`Stored subjects: ${subjectCount} | Stored courses: ${courseCount} · Course Rush turns off after a run starts.`)
		]);
		api.statusPanel.setModuleContentElement(container);
	}
	async function handleClear() {
		const api = getApi$1();
		await clearSelections();
		clearCoursePreview();
		api?.logger.info("cleared all stored course selections");
		api?.statusPanel.addMessage("info", "All stored selections cleared.");
		await renderModuleUI$1();
	}
	async function runLocalSavedRushFallback(api) {
		api.statusPanel.addMessage("info", "Neptun timetable planner is empty. Trying locally saved courses as the fallback...");
		const autoSearchResult = await autoSearchSubjects();
		let panelCount = getSubjectPanels().length;
		if (panelCount === 0) {
			const listingResult = await waitForSubjectListing({
				timeoutMs: PLANNER_TIMING.rushReadinessTimeoutMs,
				searchStartedAtMs: autoSearchResult.searchStartedAtMs ?? performance.now(),
				allowAutoClick: !autoSearchResult.clickedSearchButton
			});
			panelCount = listingResult.panels;
			if (panelCount === 0) {
				if (listingResult.state === "request-failed" && listingResult.requestStatus !== null) {
					api.logger.warn(`Rush Mode: subject search failed with status ${listingResult.requestStatus}`);
					api.statusPanel.addMessage("warn", `Subject search failed (${listingResult.requestStatus}). Registration may not be open yet.`);
				} else if (listingResult.state === "request-completed-no-panels") {
					api.logger.warn("Rush Mode: subject search completed but no subjects were listed");
					api.statusPanel.addMessage("warn", "Subject search completed, but no subjects were listed. Check filters or registration availability.");
				} else {
					api.logger.warn("Rush Mode: timed out waiting for subject listing - cannot auto-enroll");
					api.statusPanel.addMessage("warn", "Timed out waiting for subjects to load. Try refreshing and enabling Rush Mode again.");
				}
				return;
			}
		}
		await loadAndEnroll();
	}
	var savedChoicesUnsub$1 = null;
	var courseStoreModule = {
		id: "course-store",
		name: "Course Store",
		description: "Save course selections and restore them later",
		shouldActivate(context) {
			return context.path.includes("/subjects/registration");
		},
		async initialize(moduleApi) {
			setApi$1(moduleApi);
			const api = moduleApi;
			await renderModuleUI$1();
			savedChoicesUnsub$1?.();
			savedChoicesUnsub$1 = api.bus.on("saved-choices:restored", () => {
				renderModuleUI$1().catch((err) => api.logger.error("failed to refresh restored choices:", err));
			});
			const selections = await loadSelections();
			const count = Object.keys(selections).length;
			if (count > 0) {
				const courseCount = Object.values(selections).reduce((sum, arr) => sum + arr.length, 0);
				api.statusPanel.addMessage("info", `${count} saved subject${count === 1 ? "" : "s"}, ${courseCount} course${courseCount === 1 ? "" : "s"}. Use Load to restore.`);
				api.logger.info(`found ${count} stored subject selection(s)`);
			}
			if (api.statusPanel.getCourseRushMode()) {
				api.logger.info("Course Rush Mode active - using Neptun timetable planner first");
				await api.statusPanel.setCourseRushMode(false);
				api.statusPanel.addMessage("info", "Course Rush started and turned itself off. Waiting for Neptun timetable planner...");
				const plannerResult = await enrollPlannedCourses({ plannerWaitTimeoutMs: PLANNER_TIMING.rushReadinessTimeoutMs });
				if (!plannerResult.plannerReady) api.statusPanel.addMessage("warn", "Neptun timetable planner did not become ready. Local fallback was not started automatically; nothing else was clicked.");
				else if (plannerResult.listedSubjects === 0 && plannerResult.plannedSubjects === 0 && plannerResult.attempted === 0 && !plannerResult.aborted) {
					const rushSelections = await loadSelections();
					if (Object.keys(rushSelections).length > 0) {
						if (plannerResult.openedPlanner && closePlannerSafely()) await runLocalSavedRushFallback(api);
						else {
							api.logger.warn("Rush Mode: planner was already open and empty; local fallback was not started automatically");
							api.statusPanel.addMessage("warn", "Planner is empty, but it was already open. Close it and use Local Load + Enroll for the saved fallback.");
						}
					} else api.statusPanel.addMessage("warn", "No planned subjects or locally saved fallback courses were found. Nothing was clicked.");
				}
			} else await autoSearchSubjects();
			api.logger.info("initialized on registration page");
		},
		dispose() {
			setIsEnrolling(false);
			clearCoursePreview();
			savedChoicesUnsub$1?.();
			savedChoicesUnsub$1 = null;
			setApi$1(null);
		}
	};
	var STORAGE_KEY$1 = "examPreferences";
	var HIGHLIGHT_CLASS = "npu-row-highlight";
	var api$1 = null;
	var tableObserver = null;
	var debounceTimer = null;
	var isDisposed = false;
	var isEnrollmentInProgress = false;
	var cachedSubjectCode = void 0;
	function getApi() {
		return api$1;
	}
	function setApi(value) {
		api$1 = value;
	}
	function getTableObserver() {
		return tableObserver;
	}
	function setTableObserver(value) {
		tableObserver = value;
	}
	function getDebounceTimer() {
		return debounceTimer;
	}
	function setDebounceTimer(value) {
		debounceTimer = value;
	}
	function getIsDisposed() {
		return isDisposed;
	}
	function setIsDisposed(value) {
		isDisposed = value;
	}
	function getIsEnrollmentInProgress() {
		return isEnrollmentInProgress;
	}
	function setIsEnrollmentInProgress(value) {
		isEnrollmentInProgress = value;
	}
	function getCachedSubjectCode() {
		return cachedSubjectCode;
	}
	function setCachedSubjectCode(value) {
		cachedSubjectCode = value;
	}
	var HUNGARIAN_MONTHS = {
		januar: 1,
		februar: 2,
		marcius: 3,
		aprilis: 4,
		majus: 5,
		junius: 6,
		julius: 7,
		augusztus: 8,
		szeptember: 9,
		oktober: 10,
		november: 11,
		december: 12
	};
	var HUNGARIAN_DATE_RE = /(\d{4})\.\s*([A-Za-z\u00c0-\u017f]+)\s+(\d{1,2})\.\s*(\d{1,2}):(\d{2})/i;
	var NUMERIC_DATE_RE = /(\d{4})[.\-/]\s*(\d{1,2})[.\-/]\s*(\d{1,2})\.?\s+(\d{1,2}):(\d{2})/;
	function buildParsedDate(raw, year, month, dayOfMonth, hour, minute) {
		if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(dayOfMonth) || !Number.isInteger(hour) || !Number.isInteger(minute) || month < 1 || month > 12 || dayOfMonth < 1 || dayOfMonth > 31 || hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
		return {
			raw: raw.replace(/\s+/g, " ").trim(),
			day: `${year}-${pad2(month)}-${pad2(dayOfMonth)}`,
			time: `${pad2(hour)}:${pad2(minute)}`,
			year,
			month,
			dayOfMonth
		};
	}
	function extractExamDateText(text) {
		const normalizedText = text.replace(/\s+/g, " ").trim();
		return (normalizedText.match(HUNGARIAN_DATE_RE) ?? normalizedText.match(NUMERIC_DATE_RE))?.[0].replace(/\s+/g, " ").trim() ?? null;
	}
	function parseExamDateText(text) {
		const normalizedText = text.replace(/\s+/g, " ").trim();
		const hungarianMatch = normalizedText.match(HUNGARIAN_DATE_RE);
		if (hungarianMatch) {
			const [, rawYear, rawMonth, rawDay, rawHour, rawMinute] = hungarianMatch;
			const month = HUNGARIAN_MONTHS[normalizeText$1(rawMonth)];
			if (!month) return null;
			return buildParsedDate(hungarianMatch[0], Number(rawYear), month, Number(rawDay), Number(rawHour), Number(rawMinute));
		}
		const numericMatch = normalizedText.match(NUMERIC_DATE_RE);
		if (!numericMatch) return null;
		const [, rawYear, rawMonth, rawDay, rawHour, rawMinute] = numericMatch;
		return buildParsedDate(numericMatch[0], Number(rawYear), Number(rawMonth), Number(rawDay), Number(rawHour), Number(rawMinute));
	}
	function getSubjectCodeFromElements(elements) {
		for (const element of elements) {
			const code = extractSubjectCodeFromText(element?.textContent ?? "");
			if (code) return code;
		}
		return null;
	}
	function getStableOwnText(element) {
		return Array.from(element.childNodes).filter((node) => node.nodeType === Node.TEXT_NODE).map((node) => node.textContent ?? "").join(" ").replace(/\s+/g, " ").trim();
	}
	function getStandaloneSubjectCode(element) {
		if (![
			"P",
			"DIV",
			"SPAN",
			"H1",
			"H2",
			"H3",
			"H4",
			"H5",
			"H6"
		].includes(element.tagName)) return null;
		const ownText = getStableOwnText(element);
		if (!ownText || ownText.length > 40) return null;
		const code = extractSubjectCodeFromText(ownText);
		return code && code === ownText.replace(/\s+/g, "").toUpperCase() ? code : null;
	}
	function getCellText(cell) {
		if (!cell) return "";
		const clone = cell.cloneNode(true);
		clone.querySelectorAll(".npu-exam-save-slot, .npu-exam-save-btn").forEach((node) => node.remove());
		return clone.textContent?.replace(/\s+/g, " ").trim() ?? "";
	}
	function getEnrollmentButton(row) {
		return Array.from(row.querySelectorAll("button")).find((button) => normalizeText$1(button.textContent ?? "").includes("felv")) ?? null;
	}
	function getButtonTexts(root) {
		if (!root) return [];
		return Array.from(root.querySelectorAll("button")).map((button) => normalizeText$1(button.textContent ?? "").trim()).filter(Boolean);
	}
	function getRegistrationState(cells, cellTexts, date, felvetelBtn) {
		const dateCellStatusText = normalizeText$1((cellTexts[0] ?? "").replace(date, " "));
		const actionButtonTexts = getButtonTexts(cells[cells.length - 1]);
		if (dateCellStatusText.includes("felveve") || actionButtonTexts.some((text) => text === "leadas")) return "registered";
		if (dateCellStatusText.includes("betelt")) return "full";
		if (dateCellStatusText.includes("varolistas")) return "waitlistOnly";
		if (felvetelBtn) return "available";
		return "unknown";
	}
	function buildTableSubjectCodeMap() {
		const map = new Map();
		const root = document.querySelector("main") ?? document.body;
		if (!root) return map;
		let currentCode = null;
		const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
		let currentNode = walker.currentNode;
		while (currentNode) {
			const code = getStandaloneSubjectCode(currentNode);
			if (code) currentCode = code;
			else if (currentNode.tagName === "TABLE" && currentCode) map.set(currentNode, currentCode);
			currentNode = walker.nextNode();
		}
		return map;
	}
	function getSubjectCodeForTable(table, tableSubjectCodes = buildTableSubjectCodeMap()) {
		if (!table) return null;
		return tableSubjectCodes.get(table) ?? null;
	}
	function getRowSubjectCode(row, tableSubjectCodes = buildTableSubjectCodeMap()) {
		return getSubjectCodeForTable(row.closest("table"), tableSubjectCodes);
	}
	function getPageSubjectCodes() {
		const uniqueCodes = new Set();
		const tableSubjectCodes = buildTableSubjectCodeMap();
		for (const code of tableSubjectCodes.values()) uniqueCodes.add(code);
		return Array.from(uniqueCodes);
	}
	function getSubjectCode() {
		const api = getApi();
		const cached = getCachedSubjectCode();
		if (cached !== void 0) {
			api?.logger.info(`[exam-dom-debug] getSubjectCode: returning cached="${cached}"`);
			return cached;
		}
		try {
			const code = extractSubjectCodeFromText(new URLSearchParams(window.location.search).get("subjectName") ?? "");
			if (code) {
				api?.logger.info(`[exam-dom-debug] getSubjectCode: found via URL param, code="${code}"`);
				setCachedSubjectCode(code);
				return code;
			}
		} catch {}
		const h1 = document.querySelector("h1");
		if (h1) {
			const code = getSubjectCodeFromElements([
				h1,
				h1.previousElementSibling,
				h1.nextElementSibling,
				h1.closest("section"),
				h1.closest("article"),
				h1.closest("mat-card")
			]);
			if (code) {
				api?.logger.info(`[exam-dom-debug] getSubjectCode: found near heading, code="${code}"`);
				setCachedSubjectCode(code);
				return code;
			}
		}
		const pageSubjectCodes = getPageSubjectCodes();
		if (pageSubjectCodes.length === 1) {
			api?.logger.info(`[exam-dom-debug] getSubjectCode: found single page subject code="${pageSubjectCodes[0]}"`);
			setCachedSubjectCode(pageSubjectCodes[0]);
			return pageSubjectCodes[0];
		}
		if (pageSubjectCodes.length > 1) api?.logger.info("[exam-dom-debug] getSubjectCode: multiple subject tables detected, no single page subject code");
		api?.logger.warn("[exam-dom-debug] getSubjectCode: no subject code found on page");
		setCachedSubjectCode(null);
		return null;
	}
	function getSubjectName() {
		return document.querySelector("h1")?.textContent?.trim() ?? null;
	}
	function getExamRows() {
		return Array.from(document.querySelectorAll("table tr")).filter((row) => {
			if (row.querySelectorAll("td").length < 4) return false;
			return !!row.querySelector("button");
		});
	}
	function parseExamRow(row) {
		const api = getApi();
		const cells = Array.from(row.querySelectorAll("td"));
		const felvetelBtn = getEnrollmentButton(row);
		if (cells.length < 4) api?.logger.warn(`[exam-dom-debug] parseExamRow: only ${cells.length} cells, expected 4+`);
		const cellTexts = cells.map((c) => getCellText(c));
		const isCompactLayout = cells.length === 4;
		const date = extractExamDateText(cellTexts[0] ?? "") ?? cellTexts[0] ?? "";
		const type = cellTexts[1] ?? "";
		const capacity = cellTexts[2] ?? "";
		const instructor = isCompactLayout ? "" : cellTexts[3] ?? "";
		const courseCode = isCompactLayout ? "" : cellTexts[4] ?? "";
		const registrationState = getRegistrationState(cells, cellTexts, date, felvetelBtn);
		if (!felvetelBtn && registrationState === "unknown") api?.logger.warn("[exam-dom-debug] parseExamRow: action button not found on row");
		return {
			row,
			date,
			type,
			capacity,
			instructor,
			courseCode,
			registrationState,
			felvetelBtn
		};
	}
	var savedPrefsForButtons = {};
	function resetSavedButtonPrefs() {
		savedPrefsForButtons = {};
	}
	function addSaveButtonsToRows(subjectCode, onSave, savedPrefs) {
		const api = getApi();
		if (savedPrefs) savedPrefsForButtons = savedPrefs;
		ensureStyles();
		document.querySelectorAll(".npu-exam-save-btn").forEach((b) => b.remove());
		document.querySelectorAll(".npu-exam-save-slot").forEach((slot) => slot.remove());
		const tableSubjectCodes = buildTableSubjectCodeMap();
		const rows = getExamRows();
		api?.logger.info(`[exam-dom-debug] addSaveButtonsToRows: processing ${rows.length} exam rows for ${subjectCode}`);
		let addedCount = 0;
		for (const row of rows) {
			const info = parseExamRow(row);
			const resolvedSubjectCode = getSubjectCodeForTable(row.closest("table"), tableSubjectCodes) ?? subjectCode;
			if (!resolvedSubjectCode) {
				api?.logger.warn(`[exam-dom-debug] addSaveButtonsToRows: no subjectCode resolved for row date="${info.date}"`);
				continue;
			}
			const firstCell = row.querySelector("td");
			if (!firstCell) {
				api?.logger.warn(`[exam-dom-debug] addSaveButtonsToRows: firstCell not found for row date="${info.date}"`);
				continue;
			}
			addedCount++;
			firstCell.setAttribute("data-npu-save-host", "true");
			firstCell.style.position = "relative";
			const isSaved = savedPrefsForButtons[resolvedSubjectCode]?.date === info.date;
			const saveSlot = document.createElement("div");
			saveSlot.className = "npu-exam-save-slot npu-row-save-slot";
			const saveBtn = document.createElement("button");
			saveBtn.type = "button";
			saveBtn.className = `npu-exam-save-btn npu-row-save${isSaved ? " is-saved" : ""}`;
			saveBtn.textContent = isSaved ? "Saved" : "Save";
			saveBtn.title = isSaved ? `Saved as the exam date for ${resolvedSubjectCode}` : `Save "${info.date}" as preferred exam date for ${resolvedSubjectCode}`;
			saveBtn.addEventListener("click", (e) => {
				e.stopPropagation();
				onSave(resolvedSubjectCode, info.date, info.type, info.courseCode);
			});
			saveSlot.appendChild(saveBtn);
			firstCell.appendChild(saveSlot);
		}
		api?.logger.info(`[exam-dom-debug] addSaveButtonsToRows: added ${addedCount} save buttons`);
		return {
			addedCount,
			rowCount: rows.length
		};
	}
	function isOwnInjectedNode(node) {
		if (node instanceof Element) {
			if (node.closest("#npu-status-root")) return true;
			if (node.classList.contains("npu-exam-save-slot") || node.closest(".npu-exam-save-slot")) return true;
			if (node.classList.contains("npu-exam-save-btn") || node.closest(".npu-exam-save-btn")) return true;
			return false;
		}
		return !!node.parentElement?.closest("#npu-status-root, .npu-exam-save-slot, .npu-exam-save-btn");
	}
	function scheduleSaveButtonRefresh(subjectCode, onSave, delayMs) {
		const currentTimer = getDebounceTimer();
		if (currentTimer) clearTimeout(currentTimer);
		setDebounceTimer(setTimeout(() => {
			setDebounceTimer(null);
			if (getIsDisposed()) return;
			if (getIsEnrollmentInProgress()) {
				scheduleSaveButtonRefresh(subjectCode, onSave, 500);
				return;
			}
			addSaveButtonsToRows(subjectCode, onSave);
		}, delayMs));
	}
	function watchTableForReRenders(subjectCode, onSave) {
		const api = getApi();
		getTableObserver()?.disconnect();
		const timer = getDebounceTimer();
		if (timer) {
			clearTimeout(timer);
			setDebounceTimer(null);
		}
		const observerTarget = document.querySelector("main") ?? document.body;
		if (!observerTarget) {
			api?.logger.info("[exam-dom-debug] watchTableForReRenders: skipping, no observer target");
			return;
		}
		const newObserver = new MutationObserver((mutations) => {
			if (getIsDisposed()) return;
			if (!mutations.some((mutation) => {
				if (isOwnInjectedNode(mutation.target)) return false;
				const changedNodes = [...Array.from(mutation.addedNodes), ...Array.from(mutation.removedNodes)];
				if (changedNodes.length === 0) return false;
				return changedNodes.some((node) => {
					if (isOwnInjectedNode(node)) return false;
					return true;
				});
			})) return;
			scheduleSaveButtonRefresh(subjectCode, onSave, getIsEnrollmentInProgress() ? 500 : 300);
		});
		newObserver.observe(observerTarget, {
			childList: true,
			subtree: true
		});
		setTableObserver(newObserver);
		api?.logger.info("[exam-dom-debug] watchTableForReRenders: MutationObserver attached to page container");
	}
	function highlightSavedRow(pref) {
		clearHighlights();
		const rows = getExamRows();
		for (const row of rows) if (parseExamRow(row).date === pref.date) {
			row.classList.add(HIGHLIGHT_CLASS);
			row.setAttribute("data-npu-highlighted", "true");
		}
	}
	function clearHighlights() {
		document.querySelectorAll("[data-npu-highlighted]").forEach((el) => {
			el.classList.remove(HIGHLIGHT_CLASS);
			el.removeAttribute("data-npu-highlighted");
		});
	}
	async function loadPreferences() {
		const api = getApi();
		if (!api) return {};
		const raw = await api.storage.getForDomain("examPreferences") ?? {};
		const valid = {};
		for (const [code, pref] of Object.entries(raw)) if (pref && typeof pref.date === "string" && pref.date.length > 0) valid[code] = {
			...pref,
			date: extractExamDateText(pref.date) ?? pref.date
		};
		return valid;
	}
	async function savePreferences(prefs) {
		const api = getApi();
		if (!api) return;
		await api.storage.setForDomain(STORAGE_KEY$1, prefs);
	}
	var EXAM_RUSH_TIMING = Object.freeze({
		fireOffsetMs: 300,
		coarseTickMs: 1e3,
		preciseWindowMs: 3e3,
		notOpenRetryWindowMs: 9e4,
		retryRoundDelaysMs: [
			800,
			1200,
			2e3,
			3e3,
			5e3,
			8e3,
			12e3,
			15e3
		],
		maxAttemptsPerTarget: 8,
		notificationSettleMs: 2e3,
		betweenTargetsMs: 250,
		notificationPollMs: 100,
		minClockOffsetToApplyMs: 2e3,
		clockSamples: 5,
		clockSampleSpacingMs: 230,
		maxClockOffsetToApplyMs: 12e4
	});
	var OPENS_AT_STORAGE_KEY = "examRushOpensAt";
	async function loadOpensAt() {
		const api = getApi();
		if (!api) return null;
		const raw = await api.storage.getForDomain(OPENS_AT_STORAGE_KEY);
		if (typeof raw !== "string" || !raw) return null;
		const parsed = Date.parse(raw);
		return Number.isFinite(parsed) ? parsed : null;
	}
	async function saveOpensAt(value) {
		const api = getApi();
		if (!api) return;
		await api.storage.setForDomain(OPENS_AT_STORAGE_KEY, value === null ? "" : new Date(value).toISOString());
	}
	function toDateTimeLocalValue(ms) {
		const d = new Date(ms);
		return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
	}
	function parseDateTimeLocalValue(value) {
		const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value.trim());
		if (!match) return null;
		const [, y, mo, d, h, mi, s] = match;
		const date = new Date(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), s === void 0 ? 0 : Number(s), 0);
		return Number.isFinite(date.getTime()) ? date.getTime() : null;
	}
	function formatOpensAt(ms) {
		const d = new Date(ms);
		return `${d.getFullYear()}. ${pad2(d.getMonth() + 1)}. ${pad2(d.getDate())}. ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
	}
	function formatRemaining(ms) {
		if (ms <= 0) return "0s";
		const total = Math.ceil(ms / 1e3);
		const days = Math.floor(total / 86400);
		const hours = Math.floor(total % 86400 / 3600);
		const minutes = Math.floor(total % 3600 / 60);
		const seconds = total % 60;
		if (days > 0) return `${days}d ${hours}h ${minutes}m`;
		if (hours > 0) return `${hours}h ${minutes}m ${seconds}s`;
		if (minutes > 0) return `${minutes}m ${seconds}s`;
		return `${seconds}s`;
	}
	function suggestOpensAt(now = Date.now()) {
		const d = new Date(now);
		d.setHours(18, 0, 0, 0);
		if (d.getTime() <= now) d.setDate(d.getDate() + 1);
		return d.getTime();
	}
	function computeFireAt(opensAt, serverOffsetMs) {
		let adjusted = opensAt;
		if (serverOffsetMs !== null && Math.abs(serverOffsetMs) >= EXAM_RUSH_TIMING.minClockOffsetToApplyMs && Math.abs(serverOffsetMs) <= EXAM_RUSH_TIMING.maxClockOffsetToApplyMs) adjusted = opensAt - serverOffsetMs;
		return adjusted + EXAM_RUSH_TIMING.fireOffsetMs;
	}
	function estimateClockOffset(samples) {
		const usable = samples.filter((sample) => Number.isFinite(sample.serverDateMs) && sample.receivedAt >= sample.sentAt);
		if (usable.length === 0) return null;
		const lower = Math.max(...usable.map((sample) => sample.serverDateMs - sample.receivedAt));
		const upper = Math.min(...usable.map((sample) => sample.serverDateMs + 1e3 - sample.sentAt));
		if (lower <= upper) return {
			offsetMs: (lower + upper) / 2,
			uncertaintyMs: (upper - lower) / 2
		};
		const midpoints = usable.map((sample) => sample.serverDateMs + 500 - (sample.sentAt + sample.receivedAt) / 2).sort((a, b) => a - b);
		return {
			offsetMs: midpoints[Math.floor(midpoints.length / 2)],
			uncertaintyMs: 1e3
		};
	}
	async function measureServerClockOffset(url = `${window.location.origin}/${getPortalPrefix()}/api/General/EnvironmentData`, sampleCount = EXAM_RUSH_TIMING.clockSamples) {
		const samples = [];
		for (let i = 0; i < sampleCount; i++) {
			try {
				const sentAt = Date.now();
				const response = await fetch(url, {
					cache: "no-store",
					credentials: "same-origin"
				});
				const receivedAt = Date.now();
				const header = response.headers.get("date");
				if (header) samples.push({
					sentAt,
					receivedAt,
					serverDateMs: Date.parse(header)
				});
			} catch {}
			if (i < sampleCount - 1) await delay(EXAM_RUSH_TIMING.clockSampleSpacingMs);
		}
		return estimateClockOffset(samples);
	}
	function applicableClockOffset(estimate) {
		if (!estimate) return null;
		if (Math.abs(estimate.offsetMs) <= estimate.uncertaintyMs) return null;
		return estimate.offsetMs;
	}
	function waitUntil(targetMs, options) {
		const now = options.now ?? Date.now;
		return new Promise((resolve) => {
			const step = () => {
				if (options.isCancelled()) {
					resolve(false);
					return;
				}
				const remaining = targetMs - now();
				options.onTick?.(remaining);
				if (remaining <= 0) {
					resolve(true);
					return;
				}
				const next = remaining > EXAM_RUSH_TIMING.preciseWindowMs ? Math.min(EXAM_RUSH_TIMING.coarseTickMs, remaining - EXAM_RUSH_TIMING.preciseWindowMs) : remaining;
				setTimeout(step, Math.max(0, next));
			};
			step();
		});
	}
	var DEFINITIVE_REJECTION_MARKERS = [
		"betelt",
		"megtelt",
		"nincs szabad hely",
		"letszam",
		"limit",
		"mar jelentkez",
		"mar fel",
		"mar van",
		"already",
		"feltetel",
		"requirement",
		"utkoz",
		"conflict",
		"tartozas",
		"nem teljesit"
	];
	var NOT_OPEN_MARKERS = [
		"idoszak",
		"nem kezdodott",
		"meg nem",
		"not started",
		"period"
	];
	var TRANSIENT_STATUSES = new Set([
		408,
		425,
		429,
		502,
		503,
		504
	]);
	var EXAM_TABLE_WAIT_POLL_MS = 300;
	var SAVED_TARGET_WAIT_MS = 15e3;
	var SAVED_TARGET_POLL_MS = 300;
	function isCurrentEnrollmentRun(apiRef) {
		return !getIsDisposed() && getApi() === apiRef;
	}
	function resolveCurrentTargetInfo(target) {
		const tableSubjectCodes = buildTableSubjectCodeMap();
		for (const row of getExamRows()) {
			if (getRowSubjectCode(row, tableSubjectCodes) !== target.subjectCode) continue;
			const info = parseExamRow(row);
			if (info.date !== target.pref.date) continue;
			return info;
		}
		return null;
	}
	function findSavedExamTargets(prefs) {
		const targets = [];
		const seen = new Set();
		const tableSubjectCodes = buildTableSubjectCodeMap();
		for (const row of getExamRows()) {
			const subjectCode = getRowSubjectCode(row, tableSubjectCodes);
			if (!subjectCode || seen.has(subjectCode)) continue;
			const pref = prefs[subjectCode];
			if (!pref) continue;
			if (parseExamRow(row).date !== pref.date) continue;
			seen.add(subjectCode);
			targets.push({
				subjectCode,
				pref
			});
		}
		return targets;
	}
	async function waitForSavedExamTargets(prefs, timeoutMs = SAVED_TARGET_WAIT_MS) {
		const api = getApi();
		const start = Date.now();
		let pollCount = 0;
		while (Date.now() - start < timeoutMs) {
			if (getIsDisposed()) return [];
			const targets = findSavedExamTargets(prefs);
			if (targets.length > 0) {
				api?.logger.info(`[exam-enroll-debug] waitForSavedExamTargets: found ${targets.length} target(s) after ${pollCount} polls (${Date.now() - start}ms)`);
				return targets;
			}
			pollCount++;
			await delay(SAVED_TARGET_POLL_MS);
		}
		const targets = findSavedExamTargets(prefs);
		if (targets.length > 0) {
			api?.logger.info(`[exam-enroll-debug] waitForSavedExamTargets: found ${targets.length} target(s) on final check (${Date.now() - start}ms)`);
			return targets;
		}
		api?.logger.info(`[exam-enroll-debug] waitForSavedExamTargets: no saved targets after ${pollCount} polls (${timeoutMs}ms)`);
		return [];
	}
	function hasSessionToken() {
		const api = getApi();
		try {
			if (!sessionStorage.getItem(SESSION_STORAGE_KEYS.accessToken)) {
				api?.logger.warn("no access_token in sessionStorage - session may have expired");
				api?.statusPanel.addMessage("error", "Session expired. Log in again before enrolling.");
				return false;
			}
		} catch (err) {
			api?.logger.warn("cannot check sessionStorage for access_token:", err);
		}
		return true;
	}
	async function submitEnrollmentTarget(target) {
		const api = getApi();
		const { subjectCode, pref } = target;
		const info = resolveCurrentTargetInfo(target);
		if (!info) {
			api?.logger.warn(`[exam-enroll-debug] submitEnrollmentTarget: live row not found for ${subjectCode} ${pref.date}`);
			api?.statusPanel.addMessage("warn", `${subjectCode}: saved exam row is not visible.`);
			return {
				outcome: "retryable",
				reason: "row not visible"
			};
		}
		if (info.registrationState === "registered") {
			api?.logger.info(`[exam-enroll-debug] submitEnrollmentTarget: ${subjectCode} ${pref.date} already registered`);
			api?.statusPanel.addMessage("info", `${subjectCode}: already registered for ${pref.date}.`);
			return {
				outcome: "submitted",
				reason: "already registered"
			};
		}
		if (!info.felvetelBtn) {
			api?.logger.warn(`[exam-enroll-debug] submitEnrollmentTarget: button not found for ${subjectCode} ${pref.date}`);
			api?.statusPanel.addMessage("warn", `${subjectCode}: enrollment button is missing.`);
			return {
				outcome: "rejected",
				reason: "button missing"
			};
		}
		if (!info.felvetelBtn.isConnected) {
			api?.logger.warn(`[exam-enroll-debug] submitEnrollmentTarget: button became detached for ${subjectCode} ${pref.date}`);
			api?.statusPanel.addMessage("warn", `${subjectCode}: enrollment button changed before click.`);
			return {
				outcome: "retryable",
				reason: "button detached"
			};
		}
		if (info.felvetelBtn.disabled || info.felvetelBtn.hasAttribute("disabled")) {
			api?.logger.info(`[exam-enroll-debug] submitEnrollmentTarget: button disabled for ${subjectCode}`);
			api?.statusPanel.addMessage("warn", `${subjectCode}: registration button is disabled.`);
			return {
				outcome: "retryable",
				reason: "button disabled"
			};
		}
		const capacityMatch = /(\d+)\s*\/\s*(\d+)/.exec(info.capacity);
		if (capacityMatch) {
			const current = parseInt(capacityMatch[1], 10);
			const limit = parseInt(capacityMatch[2], 10);
			api?.logger.info(`[exam-enroll-debug] submitEnrollmentTarget: ${subjectCode} capacity ${current}/${limit}`);
			if (current >= limit) {
				api?.statusPanel.addMessage("warn", `${subjectCode}: saved exam is full (${current}/${limit}).`);
				return {
					outcome: "rejected",
					reason: "full"
				};
			}
		}
		api?.logger.info(`[exam-enroll-debug] submitEnrollmentTarget: clicking Felvétel for ${subjectCode} ${pref.date}`);
		api?.statusPanel.addMessage("info", `Auto-enrolling ${subjectCode}: ${pref.date}...`);
		api?.statusPanel.expand();
		const notificationsBeforeClick = readNotificationState();
		const requestPromise = waitForRequestComplete("ExamRegistration/SignUpForExam", 3e4, performance.now());
		info.felvetelBtn.click();
		const requestResult = await requestPromise;
		if (!isCurrentEnrollmentRun(api)) return { outcome: "stopped" };
		if (!requestResult.completed) {
			api?.logger.warn(`[exam-enroll-debug] submitEnrollmentTarget: no server response for ${subjectCode}`);
			api?.statusPanel.addMessage("warn", `${subjectCode}: no server response after clicking Felvétel.`);
			return {
				outcome: "retryable",
				reason: "no response"
			};
		}
		if (requestResult.status !== null && requestResult.status >= 400) {
			const classification = await classifyFailedAttempt(requestResult.status, notificationsBeforeClick, api);
			if (!isCurrentEnrollmentRun(api)) return { outcome: "stopped" };
			api?.logger.warn(`[exam-enroll-debug] submitEnrollmentTarget: ${subjectCode} status=${requestResult.status} -> ${classification.outcome}${classification.notOpen ? " (not open yet)" : ""}`);
			api?.statusPanel.addMessage("warn", classification.text ? `${subjectCode}: ${classification.text}` : `${subjectCode}: server returned ${requestResult.status}.`);
			return {
				outcome: classification.outcome,
				reason: classification.text ?? void 0,
				notOpen: classification.notOpen
			};
		}
		api?.statusPanel.addMessage("info", `Enrollment submitted for ${subjectCode}: ${pref.date}.`);
		return { outcome: "submitted" };
	}
	async function classifyFailedAttempt(status, notificationsBeforeClick, apiRef) {
		const deadline = Date.now() + EXAM_RUSH_TIMING.notificationSettleMs;
		let current = readNotificationState();
		while (current === notificationsBeforeClick && Date.now() < deadline && isCurrentEnrollmentRun(apiRef)) {
			await delay(EXAM_RUSH_TIMING.notificationPollMs);
			current = readNotificationState();
		}
		const text = newNotificationText(notificationsBeforeClick, current);
		const notOpen = addedMarker(notificationsBeforeClick, current, NOT_OPEN_MARKERS);
		if (addedMarker(notificationsBeforeClick, current, DEFINITIVE_REJECTION_MARKERS) && !notOpen && !TRANSIENT_STATUSES.has(status)) return {
			outcome: "rejected",
			notOpen,
			text
		};
		return {
			outcome: "retryable",
			notOpen,
			text
		};
	}
	async function autoEnrollSaved(options = {}) {
		const api = getApi();
		if (getIsEnrollmentInProgress()) {
			api?.logger.warn("[exam-enroll-debug] autoEnrollSaved: enrollment already in progress");
			return;
		}
		if (!hasSessionToken()) return;
		setIsEnrollmentInProgress(true);
		try {
			const prefs = await loadPreferences();
			if (Object.keys(prefs).length === 0) {
				api?.logger.info("[exam-enroll-debug] autoEnrollSaved: no saved preferences found");
				api?.statusPanel.addMessage("info", "No saved exam dates found.");
				return;
			}
			const pageSubjectCode = getSubjectCode();
			let targets = findSavedExamTargets(prefs);
			api?.logger.info(`[exam-enroll-debug] autoEnrollSaved: found ${targets.length} saved targets on the current page`);
			const mayStillRenderSavedTarget = Object.keys(prefs).length > 0 && (pageSubjectCode === null || Boolean(prefs[pageSubjectCode]));
			if (targets.length === 0 && mayStillRenderSavedTarget) {
				api?.statusPanel.addMessage("info", "Waiting for saved exam rows to finish loading...");
				targets = await waitForSavedExamTargets(prefs);
				if (!isCurrentEnrollmentRun(api)) return;
			}
			if (targets.length === 0) {
				if (pageSubjectCode && prefs[pageSubjectCode]) {
					api?.logger.warn(`[exam-enroll-debug] autoEnrollSaved: saved exam date "${prefs[pageSubjectCode].date}" not found on current page`);
					api?.statusPanel.addMessage("warn", `Saved exam date "${prefs[pageSubjectCode].date}" not found on this page.`);
				} else {
					api?.logger.info("[exam-enroll-debug] autoEnrollSaved: no saved exam targets visible on this page");
					api?.statusPanel.addMessage("info", "No saved exam dates are visible on this page.");
				}
				showRetryButton();
				return;
			}
			api?.statusPanel.addMessage("info", `Exam Rush: ${targets.length} saved target${targets.length === 1 ? "" : "s"} visible.`);
			if (api?.statusPanel.getExamRushMode()) {
				await api.statusPanel.setExamRushMode(false);
				api.statusPanel.addMessage("info", "Exam Rush started and turned itself off.");
			}
			const summary = await runEnrollmentRounds(targets, api, options.retryUntil ?? null);
			if (!isCurrentEnrollmentRun(api)) return;
			const { submittedCount, failedCount, stoppedEarly } = summary;
			if (submittedCount === 0 && failedCount === 0) {
				api?.statusPanel.addMessage("warn", "Exam Rush did not submit any visible saved exams.");
				showRetryButton();
			} else if (stoppedEarly) api?.statusPanel.addMessage("warn", `Exam Rush stopped early: ${submittedCount} submitted, ${failedCount} failed.`);
			else if (failedCount > 0) {
				api?.statusPanel.addMessage("warn", `Exam Rush finished: ${submittedCount} submitted, ${failedCount} failed.`);
				showRetryButton();
			} else api?.statusPanel.addMessage("info", `Exam Rush submitted ${submittedCount} saved exam${submittedCount === 1 ? "" : "s"}.`);
		} finally {
			setIsEnrollmentInProgress(false);
		}
	}
	async function runEnrollmentRounds(targets, apiRef, retryUntil) {
		const attempts = new Map();
		let pending = [...targets];
		let submittedCount = 0;
		let failedCount = 0;
		let round = 0;
		while (pending.length > 0) {
			const retryLater = [];
			for (const [index, target] of pending.entries()) {
				if (!isCurrentEnrollmentRun(apiRef)) return {
					submittedCount,
					failedCount,
					stoppedEarly: true
				};
				const result = await submitEnrollmentTarget(target);
				if (result.outcome === "stopped") return {
					submittedCount,
					failedCount,
					stoppedEarly: true
				};
				if (!result.notOpen) attempts.set(target, (attempts.get(target) ?? 0) + 1);
				const mayRetry = result.outcome === "retryable" && retryUntil !== null && Date.now() < retryUntil && (attempts.get(target) ?? 0) < EXAM_RUSH_TIMING.maxAttemptsPerTarget;
				if (result.outcome === "submitted") submittedCount++;
				else if (mayRetry) {
					retryLater.push(target);
					if (result.notOpen) {
						const untried = pending.slice(index + 1);
						retryLater.push(...untried);
						if (untried.length > 0) apiRef?.logger.info(`[exam-enroll-debug] not open yet; ${untried.length} target(s) carried over untried`);
						break;
					}
				} else failedCount++;
				await delay(EXAM_RUSH_TIMING.betweenTargetsMs);
			}
			if (retryLater.length === 0) break;
			const delays = EXAM_RUSH_TIMING.retryRoundDelaysMs;
			const wait = delays[Math.min(round, delays.length - 1)];
			round++;
			if (retryUntil === null || Date.now() + wait >= retryUntil) {
				failedCount += retryLater.length;
				break;
			}
			apiRef?.logger.info(`[exam-enroll-debug] retry round ${round}: ${retryLater.length} target(s) in ${wait}ms`);
			apiRef?.statusPanel.addMessage("info", `Retrying ${retryLater.length} exam${retryLater.length === 1 ? "" : "s"} in ${(wait / 1e3).toFixed(1)}s...`);
			await delay(wait);
			pending = retryLater;
		}
		return {
			submittedCount,
			failedCount,
			stoppedEarly: false
		};
	}
	function showRetryButton() {
		const api = getApi();
		if (!api) return;
		document.querySelector(".npu-exam-retry")?.remove();
		const host = el("div", { class: "npu npu-floating npu-exam-retry" });
		host.appendChild(button("Retry Enrollment", {
			variant: "warning",
			class: "npu-exam-retry-btn",
			onClick: () => {
				host.remove();
				autoEnrollSaved().catch((err) => api?.logger.error("retry auto-enroll failed:", err));
			}
		}));
		document.body.appendChild(host);
	}
	async function waitForExamTable(timeoutMs) {
		const api = getApi();
		const start = Date.now();
		let pollCount = 0;
		let observer = null;
		let mutationCount = 0;
		function hasRows() {
			return getExamRows().length > 0;
		}
		api?.logger.info(`[exam-enroll-debug] waitForExamTable: starting poll, timeout=${timeoutMs}ms`);
		const observerTarget = document.querySelector("main") ?? document.body ?? document.documentElement;
		if (observerTarget) try {
			observer = new MutationObserver((mutations) => {
				mutationCount += mutations.length;
			});
			observer.observe(observerTarget, {
				childList: true,
				subtree: true
			});
		} catch (err) {
			api?.logger.warn("[exam-enroll-debug] waitForExamTable: failed to observe DOM changes", err);
		}
		while (Date.now() - start < timeoutMs) {
			if (hasRows()) {
				const rowCount = getExamRows().length;
				observer?.disconnect();
				api?.logger.info(`[exam-enroll-debug] waitForExamTable: found ${rowCount} rows after ${pollCount} polls (${Date.now() - start}ms, mutations=${mutationCount})`);
				return true;
			}
			pollCount++;
			await delay(EXAM_TABLE_WAIT_POLL_MS);
		}
		if (hasRows()) {
			const rowCount = getExamRows().length;
			observer?.disconnect();
			api?.logger.info(`[exam-enroll-debug] waitForExamTable: found ${rowCount} rows on final check (${Date.now() - start}ms, mutations=${mutationCount})`);
			return true;
		}
		observer?.disconnect();
		api?.logger.warn(`[exam-enroll-debug] waitForExamTable: timed out after ${pollCount} polls (${timeoutMs}ms, mutations=${mutationCount})`);
		return false;
	}
	var MONTH_LABELS = [
		"January",
		"February",
		"March",
		"April",
		"May",
		"June",
		"July",
		"August",
		"September",
		"October",
		"November",
		"December"
	];
	var WEEKDAY_LABELS = [
		"Mon",
		"Tue",
		"Wed",
		"Thu",
		"Fri",
		"Sat",
		"Sun"
	];
	function todayKey(now) {
		return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
	}
	function compareEntries(a, b) {
		return a.parsed.day.localeCompare(b.parsed.day) || a.parsed.time.localeCompare(b.parsed.time) || a.subjectCode.localeCompare(b.subjectCode);
	}
	function getInitialMonth(entries, now) {
		const today = todayKey(now);
		const sorted = [...entries].sort(compareEntries);
		const upcoming = sorted.find((entry) => entry.parsed.day >= today) ?? sorted[sorted.length - 1];
		return {
			year: upcoming.parsed.year,
			month: upcoming.parsed.month
		};
	}
	function getDaysInMonth(year, month) {
		return new Date(year, month, 0).getDate();
	}
	function getMonthStartOffset(year, month) {
		return (new Date(year, month - 1, 1).getDay() + 6) % 7;
	}
	function groupByDay(entries) {
		const map = new Map();
		for (const entry of entries) {
			const dayEntries = map.get(entry.parsed.day) ?? [];
			dayEntries.push(entry);
			map.set(entry.parsed.day, dayEntries);
		}
		for (const dayEntries of map.values()) dayEntries.sort(compareEntries);
		return map;
	}
	function buildRegisteredExamCalendarEntries(rows) {
		const entries = [];
		for (const { info, subjectCode } of rows) {
			if (info.registrationState !== "registered") continue;
			const parsed = parseExamDateText(info.date);
			if (!parsed) continue;
			const resolvedSubjectCode = subjectCode ?? "Unknown subject";
			entries.push({
				id: `registered:${resolvedSubjectCode}:${parsed.day}:${parsed.time}`,
				subjectCode: resolvedSubjectCode,
				rawDate: info.date,
				parsed,
				type: info.type,
				courseCode: info.courseCode
			});
		}
		return entries.sort(compareEntries);
	}
	function dayKey(year, month, day) {
		return `${year}-${pad2(month)}-${pad2(day)}`;
	}
	function renderExamCalendar(entries, now = new Date()) {
		if (entries.length === 0) return null;
		const today = todayKey(now);
		const entriesByDay = groupByDay(entries);
		let { year, month } = getInitialMonth(entries, now);
		let selectedDay = entries.find((entry) => entry.parsed.day >= today)?.parsed.day ?? entries[0]?.parsed.day;
		const title = el("div", { class: "npu-cal-title" });
		const prevBtn = el("button", {
			class: "npu-icon-btn",
			text: "‹",
			title: "Previous month"
		});
		const nextBtn = el("button", {
			class: "npu-icon-btn",
			text: "›",
			title: "Next month"
		});
		prevBtn.type = "button";
		nextBtn.type = "button";
		const grid = el("div", { class: "npu-cal-grid" });
		const details = el("div", { class: "npu-cal-details" });
		const root = el("div", { class: "npu-stack" }, [el("div", {
			class: "npu-section-label",
			text: "Registered exams"
		}), card([
			el("div", { class: "npu-cal-head" }, [
				title,
				prevBtn,
				nextBtn
			]),
			grid,
			details
		])]);
		function renderDetails() {
			clearChildren(details);
			const dayEntries = selectedDay ? entriesByDay.get(selectedDay) ?? [] : [];
			if (dayEntries.length === 0) {
				details.appendChild(row(el("span", {
					class: "npu-footnote",
					text: "No exam selected."
				})));
				return;
			}
			for (const entry of dayEntries) details.appendChild(row(el("span", { class: "npu-row-title npu-inline" }, [el("span", {
				class: "npu-text-strong npu-mono",
				text: entry.parsed.time
			}), el("span", { text: `${entry.subjectCode}${entry.courseCode ? ` (${entry.courseCode})` : ""}` })]), el("span", {
				class: "npu-footnote npu-text-ok",
				text: "Registered"
			})));
		}
		function renderMonth() {
			title.textContent = `${MONTH_LABELS[month - 1]} ${year}`;
			clearChildren(grid);
			for (const label of WEEKDAY_LABELS) grid.appendChild(el("div", {
				class: "npu-cal-weekday",
				text: label
			}));
			for (let i = 0; i < getMonthStartOffset(year, month); i++) grid.appendChild(el("div"));
			for (let day = 1; day <= getDaysInMonth(year, month); day++) {
				const key = dayKey(year, month, day);
				const dayEntries = entriesByDay.get(key) ?? [];
				const classes = ["npu-cal-day"];
				if (dayEntries.length === 0) classes.push("is-muted");
				if (selectedDay === key) classes.push("is-selected");
				if (today === key) classes.push("is-today");
				const marks = el("span", { class: "npu-cal-marks" }, [dayEntries.length > 0 && el("span", { class: "npu-cal-mark is-registered" })]);
				const btn = el("button", { class: classes.join(" ") }, [el("span", { text: `${day}` }), marks]);
				btn.type = "button";
				btn.title = dayEntries.map((entry) => `${entry.parsed.time} ${entry.subjectCode}`).join("\n");
				btn.addEventListener("click", () => {
					selectedDay = key;
					renderMonth();
					renderDetails();
				});
				grid.appendChild(btn);
			}
		}
		prevBtn.addEventListener("click", () => {
			month--;
			if (month < 1) {
				month = 12;
				year--;
			}
			renderMonth();
		});
		nextBtn.addEventListener("click", () => {
			month++;
			if (month > 12) {
				month = 1;
				year++;
			}
			renderMonth();
		});
		renderMonth();
		renderDetails();
		return root;
	}
	var PREVIEW_ATTRIBUTE = "data-npu-exam-preview";
	var previewInFlight = null;
	function clearExamPreview() {
		document.querySelectorAll(`[${PREVIEW_ATTRIBUTE}]`).forEach((element) => {
			element.removeAttribute(PREVIEW_ATTRIBUTE);
		});
	}
	async function runExamPreview() {
		const api = getApi();
		const preferences = await loadPreferences();
		const entries = Object.entries(preferences);
		clearExamPreview();
		ensureStyles();
		const result = {
			savedExams: entries.length,
			matchedExams: 0,
			availableExams: 0,
			matchedRows: 0,
			enrollmentButtons: 0,
			availableEnrollmentButtons: 0,
			missing: []
		};
		if (entries.length === 0) {
			api?.statusPanel.addMessage("info", "No saved exams to preview. No clicks were made.");
			return result;
		}
		const tableSubjectCodes = buildTableSubjectCodeMap();
		const pageSubjectCode = getSubjectCode();
		const matchedSubjects = new Set();
		const availableSubjects = new Set();
		for (const row of getExamRows()) {
			const subjectCode = getRowSubjectCode(row, tableSubjectCodes) ?? pageSubjectCode;
			if (!subjectCode) continue;
			const preference = preferences[subjectCode];
			if (!preference) continue;
			const info = parseExamRow(row);
			if (info.date !== preference.date) continue;
			matchedSubjects.add(subjectCode);
			result.matchedRows++;
			if (info.felvetelBtn) result.enrollmentButtons++;
			if (info.felvetelBtn && isElementAvailable(info.felvetelBtn)) {
				result.availableEnrollmentButtons++;
				availableSubjects.add(subjectCode);
				row.setAttribute(PREVIEW_ATTRIBUTE, "row");
				info.felvetelBtn.setAttribute(PREVIEW_ATTRIBUTE, "enrollment-button");
			} else {
				row.setAttribute(PREVIEW_ATTRIBUTE, "unavailable-row");
				info.felvetelBtn?.setAttribute(PREVIEW_ATTRIBUTE, "unavailable-enrollment-button");
			}
		}
		for (const [subjectCode, preference] of entries) if (!matchedSubjects.has(subjectCode)) result.missing.push(`${subjectCode}: ${preference.date} not visible`);
		else if (!availableSubjects.has(subjectCode)) result.missing.push(`${subjectCode}: ${preference.date} has no available enrollment button`);
		result.matchedExams = matchedSubjects.size;
		result.availableExams = availableSubjects.size;
		api?.logger.info("exam preview result", result);
		api?.statusPanel.addMessage(result.missing.length === 0 ? "info" : "warn", `Preview: ${result.matchedExams}/${result.savedExams} saved exams matched; ${result.availableEnrollmentButtons}/${result.enrollmentButtons} enrollment buttons available. No clicks were made.`);
		return result;
	}
	function previewSavedExams() {
		if (previewInFlight) return previewInFlight;
		const run = runExamPreview();
		previewInFlight = run;
		const clearInFlight = () => {
			if (previewInFlight === run) previewInFlight = null;
		};
		run.then(clearInFlight, clearInFlight);
		return run;
	}
	function decideRushAction(input) {
		const { rushOn, opensAt, fireAt, now, alreadyFired, allowUntimedFire } = input;
		if (!rushOn) return "off";
		if (alreadyFired) return "idle-after-fire";
		if (opensAt !== null && fireAt !== null) {
			if (now < fireAt) return "wait";
			if (now < opensAt + EXAM_RUSH_TIMING.notOpenRetryWindowMs) return "fire-with-retries";
		}
		return allowUntimedFire ? "fire-now" : "idle-after-fire";
	}
	var opensAt = null;
	var clockEstimate = null;
	var clockMeasureSeq = 0;
	var lastOffsetMeasuredAt = 0;
	var finalOffsetMeasured = false;
	var fired = false;
	var firedAtText = null;
	var allowUntimedFire = false;
	var supervisor = null;
	var preciseWaitFor = null;
	var generation = 0;
	var statusEl = null;
	var statusDot = null;
	var savedTargetCount = 0;
	var untimedSettleMs = 0;
	var OFFSET_REMEASURE_MS = 6e5;
	var FINAL_OFFSET_LEAD_MS = 9e4;
	function isRushOn() {
		return getApi()?.statusPanel.getExamRushMode() ?? false;
	}
	function currentFireAt() {
		return opensAt === null ? null : computeFireAt(opensAt, applicableClockOffset(clockEstimate));
	}
	function describeOffset() {
		if (!clockEstimate) return "measuring server clock";
		if (!(computeFireAt(0, applicableClockOffset(clockEstimate)) !== computeFireAt(0, null))) return "clock matches Neptun within ~1 s";
		return `your clock is ${(Math.abs(clockEstimate.offsetMs) / 1e3).toFixed(1)} s ${clockEstimate.offsetMs > 0 ? "behind" : "ahead of"} Neptun (corrected)`;
	}
	function describeStatus(action, now) {
		switch (action) {
			case "wait": {
				const fireAt = currentFireAt() ?? now;
				const exams = `${savedTargetCount} saved exam${savedTargetCount === 1 ? "" : "s"}`;
				const view = {
					text: `Armed for ${formatOpensAt(opensAt)}`,
					detail: `Fires in ${formatRemaining(fireAt - now)} · ${exams} · ${describeOffset()}`,
					state: "ok"
				};
				if (document.hidden) {
					view.detail = "Tab is in the background: keep it visible so Chrome does not delay the timer.";
					view.state = "warn";
				}
				return view;
			}
			case "fire-with-retries":
			case "fire-now": return {
				text: "Exam Rush running…",
				state: "warn"
			};
			case "idle-after-fire": return firedAtText ? {
				text: `Exam Rush ran at ${firedAtText}`,
				detail: "See Activity below.",
				state: "idle"
			} : {
				text: "Exam Rush is on",
				detail: "It runs when this page loads.",
				state: "idle"
			};
			default: return {
				text: "Not armed",
				detail: opensAt !== null && opensAt > now ? `Opening time set to ${formatOpensAt(opensAt)}.` : void 0,
				state: "idle"
			};
		}
	}
	function renderStatus(action, now) {
		if (!statusEl || !statusDot) return;
		const { text, detail, state } = describeStatus(action, now);
		clearChildren(statusEl);
		statusEl.append(el("div", { text }), detail ? footnote(detail) : "");
		setDot(statusDot, state);
	}
	async function refreshOffsetIfDue(now) {
		const fireAt = currentFireAt();
		if (fireAt !== null && fireAt - now < FINAL_OFFSET_LEAD_MS && !finalOffsetMeasured) finalOffsetMeasured = true;
		else if (now - lastOffsetMeasuredAt < OFFSET_REMEASURE_MS) return;
		lastOffsetMeasuredAt = now;
		const measureSeq = ++clockMeasureSeq;
		const measured = await measureServerClockOffset();
		if (measured !== null && measureSeq === clockMeasureSeq && !getIsDisposed()) {
			clockEstimate = measured;
			getApi()?.logger.info(`[exam-rush-timer] server clock offset ${Math.round(measured.offsetMs)}ms ±${Math.round(measured.uncertaintyMs)}ms`);
		}
	}
	function fire(retryUntil) {
		const api = getApi();
		fired = true;
		generation++;
		const at = new Date();
		firedAtText = `${at.toLocaleTimeString("hu-HU")}.${String(at.getMilliseconds()).padStart(3, "0")}`;
		api?.logger.info(`[exam-rush-timer] firing at ${at.toISOString()} (retry until ${retryUntil ? new Date(retryUntil).toISOString() : "none"})`);
		api?.statusPanel.addMessage("info", `Exam Rush firing (${firedAtText}).`);
		api?.statusPanel.expand();
		autoEnrollSaved(retryUntil === void 0 ? {} : { retryUntil }).catch((err) => api?.logger.error("timed exam rush failed:", err)).finally(() => renderStatus(decide(Date.now()), Date.now()));
	}
	function decide(now) {
		return decideRushAction({
			rushOn: isRushOn(),
			opensAt,
			fireAt: currentFireAt(),
			now,
			alreadyFired: fired,
			allowUntimedFire
		});
	}
	async function tick() {
		if (getIsDisposed() || !getApi()) return;
		const now = Date.now();
		const action = decide(now);
		renderStatus(action, now);
		if (action === "off") {
			generation++;
			preciseWaitFor = null;
			return;
		}
		if (action === "wait") {
			allowUntimedFire = false;
			await refreshOffsetIfDue(now);
			const fireAt = currentFireAt();
			if (fireAt === null) return;
			if (fireAt - Date.now() <= EXAM_RUSH_TIMING.preciseWindowMs && preciseWaitFor !== fireAt) {
				preciseWaitFor = fireAt;
				const myGeneration = generation;
				const reached = await waitUntil(fireAt, { isCancelled: () => myGeneration !== generation || getIsDisposed() || !isRushOn() });
				preciseWaitFor = null;
				if (reached) await tick();
			}
			return;
		}
		if (action === "fire-with-retries") {
			allowUntimedFire = false;
			fire(opensAt + EXAM_RUSH_TIMING.notOpenRetryWindowMs);
			return;
		}
		if (action === "fire-now") {
			allowUntimedFire = false;
			fired = true;
			getApi()?.statusPanel.addMessage("info", "Scanning visible exam tables...");
			await delay(untimedSettleMs);
			if (getIsDisposed() || !isRushOn()) {
				fired = false;
				return;
			}
			fire(void 0);
		}
	}
	function noteSavedTargetCount(count) {
		savedTargetCount = count;
	}
	async function refreshSavedTargetCount() {
		savedTargetCount = Object.keys(await loadPreferences()).length;
	}
	async function prepareRushTimer() {
		stopRushTimer();
		fired = false;
		firedAtText = null;
		allowUntimedFire = true;
		finalOffsetMeasured = false;
		lastOffsetMeasuredAt = 0;
		opensAt = await loadOpensAt();
		await refreshSavedTargetCount();
	}
	async function startRushTimer(options) {
		untimedSettleMs = options.untimedSettleMs;
		if (isRushOn() && opensAt !== null && opensAt > Date.now()) getApi()?.statusPanel.addMessage("info", `Exam Rush armed for ${formatOpensAt(opensAt)}. Keep this tab open.`);
		tick().catch((err) => getApi()?.logger.error("exam rush tick failed:", err));
		supervisor = setInterval(() => {
			tick().catch((err) => getApi()?.logger.error("exam rush tick failed:", err));
		}, EXAM_RUSH_TIMING.coarseTickMs);
		document.addEventListener("visibilitychange", onVisibilityChange);
	}
	function onVisibilityChange() {
		tick().catch((err) => getApi()?.logger.error("exam rush tick failed:", err));
	}
	function stopRushTimer() {
		generation++;
		clockMeasureSeq++;
		preciseWaitFor = null;
		statusEl = null;
		statusDot = null;
		if (supervisor) clearInterval(supervisor);
		supervisor = null;
		document.removeEventListener("visibilitychange", onVisibilityChange);
	}
	async function arm(input) {
		const api = getApi();
		if (!api) return;
		const parsed = parseDateTimeLocalValue(input.value);
		if (parsed === null) {
			api.statusPanel.addMessage("warn", "Set the registration opening time first.");
			return;
		}
		if (parsed + EXAM_RUSH_TIMING.notOpenRetryWindowMs < Date.now()) {
			api.statusPanel.addMessage("warn", "That time has already passed. Set a future opening time.");
			return;
		}
		await refreshSavedTargetCount();
		if (savedTargetCount === 0) {
			api.statusPanel.addMessage("warn", "No saved exams yet. Use Save under the exam dates first.");
			return;
		}
		opensAt = parsed;
		fired = false;
		firedAtText = null;
		allowUntimedFire = false;
		finalOffsetMeasured = false;
		lastOffsetMeasuredAt = 0;
		await saveOpensAt(parsed);
		await api.statusPanel.setExamRushMode(true);
		api.statusPanel.addMessage("info", `Exam Rush armed for ${formatOpensAt(parsed)} (${savedTargetCount} saved). Keep this tab open.`);
		await tick();
	}
	async function disarm() {
		const api = getApi();
		if (!api) return;
		generation++;
		await api.statusPanel.setExamRushMode(false);
		api.statusPanel.addMessage("info", "Exam Rush disarmed.");
		await tick();
	}
	function renderRushScheduleBlock() {
		const api = getApi();
		const logError = (label) => (err) => api?.logger.error(`${label} failed:`, err);
		const input = el("input", {
			class: "npu-input npu-exam-rush-opens-at",
			title: "When Neptun opens exam registration (local time)"
		});
		input.type = "datetime-local";
		input.step = "60";
		input.value = toDateTimeLocalValue(opensAt ?? suggestOpensAt());
		input.addEventListener("keydown", (event) => event.stopPropagation());
		const armBtn = button("Arm", {
			variant: "filled",
			small: true,
			class: "npu-exam-rush-arm npu-grow",
			title: "At this time, click Felvétel for every saved exam visible on this page",
			onClick: () => arm(input).catch(logError("arm exam rush"))
		});
		const disarmBtn = button("Disarm", {
			small: true,
			class: "npu-exam-rush-disarm",
			onClick: () => disarm().catch(logError("disarm exam rush"))
		});
		statusDot = el("span", { class: "npu-dot" });
		statusEl = el("span", { class: "npu-exam-rush-status" });
		renderStatus(decide(Date.now()), Date.now());
		return card([
			el("div", {
				class: "npu-text-strong",
				text: "Timed Exam Rush"
			}),
			input,
			el("div", { class: "npu-inline" }, [armBtn, disarmBtn]),
			el("div", { class: "npu-status" }, [statusDot, statusEl]),
			footnote(`Stay on this page with the tab visible. Refusals without a final reason are retried for ${EXAM_RUSH_TIMING.notOpenRetryWindowMs / 1e3} s, at most ${EXAM_RUSH_TIMING.maxAttemptsPerTarget} tries per exam.`)
		], {
			padded: true,
			class: "npu-stack npu-exam-rush-schedule"
		});
	}
	async function savePreferredExam(subjectCode, date, type, courseCode) {
		const api = getApi();
		const prefs = await loadPreferences();
		prefs[subjectCode] = {
			date,
			type,
			courseCode
		};
		await savePreferences(prefs);
		api?.logger.info(`saved exam preference for ${subjectCode}: ${date}`);
		api?.statusPanel.addMessage("info", `Saved exam date: ${date}`);
		await renderModuleUI();
	}
	async function clearPreference(subjectCode) {
		const api = getApi();
		const prefs = await loadPreferences();
		delete prefs[subjectCode];
		await savePreferences(prefs);
		api?.logger.info(`cleared exam preference for ${subjectCode}`);
		api?.statusPanel.addMessage("info", "Saved exam date cleared.");
		clearHighlights();
		clearExamPreview();
		await renderModuleUI();
	}
	function logged(label, action) {
		return () => {
			action().catch((err) => getApi()?.logger.error(`${label} failed:`, err));
		};
	}
	function renderCurrentSubjectCard(subjectCode, date) {
		return card([row(el("span", { class: "npu-row-title" }, [el("div", {
			class: "npu-footnote",
			text: subjectCode
		}), el("div", {
			class: "npu-text-strong",
			text: date
		})]), el("span", { class: "npu-inline" }, [button("Try Enroll", {
			variant: "filled",
			small: true,
			title: "Click Felvétel for the saved exam date now",
			onClick: logged("auto-enroll", () => autoEnrollSaved())
		}), button("Clear", {
			variant: "danger",
			small: true,
			onClick: logged("clear", () => clearPreference(subjectCode))
		})]))]);
	}
	function renderSavedList(prefs, currentCode) {
		const entries = Object.entries(prefs);
		return card([disclosure([el("span", {
			class: "npu-row-title",
			text: "Saved exams"
		}), el("span", {
			class: "npu-row-value",
			text: `${entries.length}`
		})], entries.map(([code, pref]) => {
			const remove = el("button", {
				class: "npu-remove",
				text: "−",
				title: `Remove saved exam for ${code}`
			});
			remove.type = "button";
			remove.addEventListener("click", logged("clear", () => clearPreference(code)));
			return el("div", { class: "npu-row" }, [remove, el("span", { class: "npu-row-title" }, [el("div", {
				class: code === currentCode ? "npu-text-strong" : "",
				text: pref.date
			}), el("div", {
				class: "npu-footnote",
				text: code
			})])]);
		}))]);
	}
	async function renderModuleUI() {
		const api = getApi();
		if (!api) return;
		clearExamPreview();
		const subjectCode = getSubjectCode();
		const subjectName = getSubjectName();
		const prefs = await loadPreferences();
		const currentPref = subjectCode ? prefs[subjectCode] : null;
		const savedCount = Object.keys(prefs).length;
		noteSavedTargetCount(savedCount);
		const container = el("div", { class: "npu-stack" }, [el("div", {
			class: "npu-heading",
			text: "Exam Planner"
		}), renderRushScheduleBlock()]);
		if (currentPref && subjectCode) {
			container.appendChild(renderCurrentSubjectCard(subjectCode, currentPref.date));
			highlightSavedRow(currentPref);
		}
		if (savedCount > 0) {
			container.appendChild(renderSavedList(prefs, subjectCode));
			container.appendChild(el("div", { class: "npu-inline" }, [button("Preview Saved", {
				small: true,
				title: "Highlight saved exam matches and enrollment buttons without clicking",
				onClick: logged("exam preview", () => previewSavedExams())
			}), button("Clear Preview", {
				variant: "plain",
				small: true,
				onClick: () => {
					clearExamPreview();
					api.statusPanel.addMessage("info", "Exam preview cleared.");
				}
			})]));
		} else container.appendChild(footnote("Use Save under an exam date to remember it."));
		const calendar = renderExamCalendar(buildRegisteredExamCalendarEntries(getExamRows().map((examRow) => ({
			info: parseExamRow(examRow),
			subjectCode: getRowSubjectCode(examRow) ?? subjectCode
		}))));
		if (calendar) container.appendChild(calendar);
		const onSave = (sc, date, type, courseCode) => {
			savePreferredExam(sc, date, type, courseCode).catch((err) => api.logger.error("save exam pref failed:", err));
		};
		const injectionStats = addSaveButtonsToRows(subjectCode, onSave, prefs);
		watchTableForReRenders(subjectCode, onSave);
		if (isDebugEnabled()) container.appendChild(footnote([
			`Rows detected: ${injectionStats.rowCount} | Save buttons injected: ${injectionStats.addedCount}`,
			subjectCode ? `Current subject: ${subjectCode}` : "Exam Rush scans visible subject tables for saved targets.",
			subjectName ? `Subject: ${subjectName}` : ""
		].filter(Boolean).join(" · ")));
		api.statusPanel.setModuleContentElement(container);
	}
	var EXAM_TABLE_WAIT_MS = 3e4;
	var EXAM_RUSH_SETTLE_MS = 2e3;
	var savedChoicesUnsub = null;
	var examSignupModule = {
		id: "exam-signup",
		name: "Exam Planner",
		description: "Visualize registered exams, save preferred dates, and enroll them from the page",
		shouldActivate(context) {
			return /\/exams\/overview\/registration\/?$/.test(context.path);
		},
		async initialize(moduleApi) {
			setApi(moduleApi);
			setIsDisposed(false);
			setIsEnrollmentInProgress(false);
			const api = moduleApi;
			if (!await waitForExamTable(EXAM_TABLE_WAIT_MS)) {
				api.logger.warn(`exam table not found after ${EXAM_TABLE_WAIT_MS / 1e3}s`);
				api.statusPanel.addMessage("warn", "Exam table did not load yet. Refresh after Neptun finishes loading.");
				return;
			}
			await prepareRushTimer();
			await renderModuleUI();
			savedChoicesUnsub?.();
			savedChoicesUnsub = api.bus.on("saved-choices:restored", () => {
				renderModuleUI().catch((err) => api.logger.error("failed to refresh restored choices:", err));
			});
			const subjectCode = getSubjectCode();
			if (subjectCode) {
				if ((await loadPreferences())[subjectCode]) api.logger.info(`found saved exam preference for ${subjectCode}, ready to auto-enroll`);
			}
			await startRushTimer({ untimedSettleMs: EXAM_RUSH_SETTLE_MS });
			api.logger.info("initialized on exam page");
		},
		dispose() {
			setIsDisposed(true);
			setIsEnrollmentInProgress(false);
			stopRushTimer();
			savedChoicesUnsub?.();
			savedChoicesUnsub = null;
			const timer = getDebounceTimer();
			if (timer) {
				clearTimeout(timer);
				setDebounceTimer(null);
			}
			getTableObserver()?.disconnect();
			setTableObserver(null);
			clearExamPreview();
			clearHighlights();
			resetSavedButtonPrefs();
			document.querySelectorAll(".npu-exam-save-btn").forEach((b) => b.remove());
			document.querySelectorAll(".npu-exam-save-slot").forEach((slot) => slot.remove());
			document.querySelectorAll(".npu-exam-retry").forEach((host) => host.remove());
			setCachedSubjectCode(void 0);
			setApi(null);
		}
	};
	var STORAGE_KEY = "versionWatch";
	var RETEST_DETAIL = "Retest Course Store, Course Rush, Exam Signup, Exam Rush, and Infinite Session.";
	var api = null;
	var observer = null;
	var checkInFlight = false;
	function normalizeText(text) {
		return text.replace(/\s+/g, " ").trim();
	}
	function parseNeptunVersionText(text) {
		const raw = normalizeText(text);
		const match = raw.match(/(?:verzió|verzio|version)\s*:\s*([^\s(]+)(?:\s*\(([^)]+)\))?/i);
		if (!match) return null;
		return {
			raw,
			version: match[1],
			buildTime: match[2]
		};
	}
	function findNeptunVersion(doc = document) {
		const direct = doc.querySelector(".footer__version");
		const directVersion = direct ? parseNeptunVersionText(direct.textContent ?? "") : null;
		if (directVersion) return directVersion;
		const candidates = doc.querySelectorAll("[class*=\"version\"], footer");
		for (const candidate of Array.from(candidates)) {
			const version = parseNeptunVersionText(candidate.textContent ?? "");
			if (version) return version;
		}
		return null;
	}
	async function acknowledgeVersion(current) {
		if (!api) return;
		const state = await api.storage.getForDomain(STORAGE_KEY);
		await api.storage.setForDomain(STORAGE_KEY, {
			lastSeenRaw: current.raw,
			lastSeenVersion: current.version,
			acknowledgedRaw: current.raw,
			previousRaw: state?.previousRaw
		});
		api.statusPanel.setVersionWarning(null);
		api.statusPanel.addMessage("info", "Neptun version marked as retested.");
	}
	function showWarning(current, state, semanticChanged = state.lastSeenVersion !== current.version) {
		if (!api) return;
		api.statusPanel.setVersionWarning({
			title: semanticChanged ? "Neptun version changed" : "Neptun build changed",
			detail: semanticChanged ? RETEST_DETAIL : "Quick smoke test recommended.",
			previous: state.previousRaw,
			current: current.raw,
			actionLabel: "Mark Retested",
			onAction: () => acknowledgeVersion(current)
		});
		api.statusPanel.addMessage("warn", semanticChanged ? "Neptun version changed. Retest NPU features." : "Neptun build changed.");
		api.statusPanel.expand();
	}
	async function checkCurrentVersion() {
		if (!api || checkInFlight) return false;
		const current = findNeptunVersion();
		if (!current) return false;
		checkInFlight = true;
		try {
			const state = await api.storage.getForDomain(STORAGE_KEY);
			if (!state) {
				await api.storage.setForDomain(STORAGE_KEY, {
					lastSeenRaw: current.raw,
					lastSeenVersion: current.version,
					acknowledgedRaw: current.raw
				});
				api.logger.info(`stored initial Neptun version: ${current.raw}`);
				return true;
			}
			if (state.lastSeenRaw !== current.raw) {
				const semanticChanged = state.lastSeenVersion !== current.version;
				const nextState = {
					lastSeenRaw: current.raw,
					lastSeenVersion: current.version,
					acknowledgedRaw: state.acknowledgedRaw,
					previousRaw: state.lastSeenRaw
				};
				await api.storage.setForDomain(STORAGE_KEY, nextState);
				showWarning(current, nextState, semanticChanged);
				return true;
			}
			if (state.acknowledgedRaw !== current.raw) {
				showWarning(current, state);
				return true;
			}
			api.statusPanel.setVersionWarning(null);
			return true;
		} finally {
			checkInFlight = false;
		}
	}
	function startObserver() {
		if (observer || !document.body) return;
		observer = new MutationObserver(() => {
			checkCurrentVersion().then((found) => {
				if (found) {
					observer?.disconnect();
					observer = null;
				}
			});
		});
		observer.observe(document.body, {
			childList: true,
			subtree: true
		});
	}
	var versionWatchModule = {
		id: "version-watch",
		name: "Version Watch",
		description: "Warns when the Neptun footer version changes so NPU can be retested",
		shouldActivate(_context) {
			return true;
		},
		async initialize(moduleApi) {
			api = moduleApi;
			if (!await checkCurrentVersion()) startObserver();
		},
		dispose() {
			observer?.disconnect();
			observer = null;
			checkInFlight = false;
			api?.statusPanel.setVersionWarning(null);
			api = null;
		}
	};
	var CONSENT_KEY = "consentAccepted";
	async function hasConsent(storage) {
		return await storage.getForDomain(CONSENT_KEY) === true;
	}
	async function storeConsent(storage) {
		await storage.setForDomain(CONSENT_KEY, true);
	}
	async function resetConsent(storage) {
		await storage.setForDomain(CONSENT_KEY, false);
	}
	var CONSENT_POINTS = [
		{
			bold: "Session keep-alive is best-effort",
			rest: "; Neptun may still force logout during course or exam rushes"
		},
		{
			bold: "Clicks course controls",
			rest: " when you ask it to enroll saved selections"
		},
		{
			bold: "Clicks exam controls",
			rest: " when you ask it to enroll saved exam dates"
		},
		{
			bold: "May conflict with rules",
			rest: " at your university or faculty"
		}
	];
	function showConsentDialog(version) {
		return new Promise((resolve) => {
			const acceptBtn = button("Accept", {
				variant: "filled",
				block: true
			});
			const declineBtn = button("Decline", {
				variant: "gray",
				block: true
			});
			const overlay = el("div", {
				id: "npu-consent-overlay",
				class: "npu-overlay"
			}, [el("div", { class: "npu-sheet npu-material" }, [
				el("div", {
					class: "npu-sheet-title",
					text: "Neptun PowerUp!"
				}),
				el("div", {
					class: "npu-footnote",
					text: `v${version}`,
					attrs: { style: "text-align:center" }
				}),
				el("p", {
					text: "Before using NPU, please confirm that you understand what it does:",
					attrs: { style: "margin: 14px 0 0" }
				}),
				el("ul", {}, CONSENT_POINTS.map((point) => el("li", {}, [el("strong", { text: point.bold }), point.rest]))),
				card([footnote("Use it only if it is allowed for your account. You are responsible for the result.")], {
					padded: true,
					class: "is-warning"
				}),
				el("div", { class: "npu-sheet-actions" }, [acceptBtn, declineBtn]),
				el("div", {
					class: "npu-footnote",
					text: "You can show this prompt again from Settings.",
					attrs: { style: "text-align:center; margin-top: 10px" }
				})
			])]);
			function cleanup(accepted) {
				overlay.remove();
				resolve(accepted);
			}
			try {
				document.body.appendChild(overlay);
			} catch {
				document.addEventListener("DOMContentLoaded", () => {
					if (!overlay.parentNode) document.body.appendChild(overlay);
				});
			}
			acceptBtn.addEventListener("click", () => cleanup(true));
			declineBtn.addEventListener("click", () => cleanup(false));
		});
	}
	var SAVED_CHOICES_SCHEMA = "npu.saved-choices.v1";
	var COURSE_SELECTIONS_KEY = "courseSelections";
	var EXAM_PREFERENCES_KEY = "examPreferences";
	var MAX_CODE_LENGTH = 200;
	var MAX_EXAM_FIELD_LENGTH = 500;
	var MAX_SUBJECTS = 2e3;
	var MAX_COURSES_PER_SUBJECT = 2e3;
	var UNSAFE_RECORD_KEYS = new Set([
		"__proto__",
		"constructor",
		"prototype"
	]);
	function isRecord(value) {
		return typeof value === "object" && value !== null && !Array.isArray(value);
	}
	function isValidRecordKey(value) {
		return value.length > 0 && value.length <= MAX_CODE_LENGTH && value.trim() === value && !UNSAFE_RECORD_KEYS.has(value);
	}
	function setOwn(target, key, value) {
		Object.defineProperty(target, key, {
			value,
			enumerable: true,
			configurable: true,
			writable: true
		});
	}
	function sanitizeCourseSelections(value) {
		if (!isRecord(value)) return {};
		const selections = {};
		for (const [rawSubjectCode, rawCourseCodes] of Object.entries(value)) {
			const subjectCode = rawSubjectCode.trim();
			if (!isValidRecordKey(subjectCode) || !Array.isArray(rawCourseCodes)) continue;
			const courseCodes = Array.from(new Set(rawCourseCodes.filter((courseCode) => typeof courseCode === "string").map((courseCode) => courseCode.trim()).filter((courseCode) => isValidRecordKey(courseCode)))).slice(0, MAX_COURSES_PER_SUBJECT);
			if (courseCodes.length > 0) setOwn(selections, subjectCode, courseCodes);
			if (Object.keys(selections).length >= MAX_SUBJECTS) break;
		}
		return selections;
	}
	function sanitizeExamPreferences(value) {
		if (!isRecord(value)) return {};
		const preferences = {};
		for (const [rawSubjectCode, rawPreference] of Object.entries(value)) {
			const subjectCode = rawSubjectCode.trim();
			if (!isValidRecordKey(subjectCode) || !isRecord(rawPreference)) continue;
			const date = typeof rawPreference.date === "string" ? rawPreference.date.trim() : "";
			if (date.length === 0 || date.length > MAX_EXAM_FIELD_LENGTH) continue;
			setOwn(preferences, subjectCode, {
				date,
				type: typeof rawPreference.type === "string" ? rawPreference.type.trim().slice(0, MAX_EXAM_FIELD_LENGTH) : "",
				courseCode: typeof rawPreference.courseCode === "string" ? rawPreference.courseCode.trim().slice(0, MAX_CODE_LENGTH) : ""
			});
			if (Object.keys(preferences).length >= MAX_SUBJECTS) break;
		}
		return preferences;
	}
	function parseCourseSelections(value) {
		if (!isRecord(value)) throw new Error("The backup has an invalid courseSelections section.");
		const entries = Object.entries(value);
		if (entries.length > MAX_SUBJECTS) throw new Error("The backup contains too many saved subjects.");
		const selections = {};
		for (const [subjectCode, courseCodes] of entries) {
			if (!isValidRecordKey(subjectCode) || !Array.isArray(courseCodes)) throw new Error(`The backup has an invalid course selection for "${subjectCode}".`);
			if (courseCodes.length === 0 || courseCodes.length > MAX_COURSES_PER_SUBJECT) throw new Error(`The backup has an invalid course list for "${subjectCode}".`);
			const cleanCodes = [];
			const seen = new Set();
			for (const courseCode of courseCodes) {
				if (typeof courseCode !== "string" || !isValidRecordKey(courseCode) || seen.has(courseCode)) throw new Error(`The backup has an invalid course code for "${subjectCode}".`);
				seen.add(courseCode);
				cleanCodes.push(courseCode);
			}
			setOwn(selections, subjectCode, cleanCodes);
		}
		return selections;
	}
	function parseExamPreferences(value) {
		if (!isRecord(value)) throw new Error("The backup has an invalid examPreferences section.");
		const entries = Object.entries(value);
		if (entries.length > MAX_SUBJECTS) throw new Error("The backup contains too many saved exams.");
		const preferences = {};
		for (const [subjectCode, preference] of entries) {
			if (!isValidRecordKey(subjectCode) || !isRecord(preference)) throw new Error(`The backup has an invalid exam preference for "${subjectCode}".`);
			const { date, type, courseCode } = preference;
			if (typeof date !== "string" || date.length === 0 || date.trim() !== date || date.length > MAX_EXAM_FIELD_LENGTH || typeof type !== "string" || type.trim() !== type || type.length > MAX_EXAM_FIELD_LENGTH || typeof courseCode !== "string" || courseCode.trim() !== courseCode || courseCode.length > MAX_CODE_LENGTH) throw new Error(`The backup has an invalid exam preference for "${subjectCode}".`);
			setOwn(preferences, subjectCode, {
				date,
				type,
				courseCode
			});
		}
		return preferences;
	}
	async function createSavedChoicesBackup(storage, exportedAt = new Date()) {
		const [courseSelections, examPreferences] = await Promise.all([storage.getForDomain(COURSE_SELECTIONS_KEY), storage.getForDomain(EXAM_PREFERENCES_KEY)]);
		return {
			schema: SAVED_CHOICES_SCHEMA,
			exportedAt: exportedAt.toISOString(),
			courseSelections: sanitizeCourseSelections(courseSelections),
			examPreferences: sanitizeExamPreferences(examPreferences)
		};
	}
	function serializeSavedChoicesBackup(backup) {
		return `${JSON.stringify(backup, null, 2)}\n`;
	}
	function parseSavedChoicesBackup(text) {
		if (text.length > 1e6) throw new Error("The selected backup is too large.");
		let parsed;
		try {
			parsed = JSON.parse(text);
		} catch {
			throw new Error("The selected file is not valid JSON.");
		}
		if (!isRecord(parsed) || parsed.schema !== "npu.saved-choices.v1") throw new Error("The selected file is not a supported NPU saved choices backup.");
		if (typeof parsed.exportedAt !== "string" || parsed.exportedAt.length === 0 || !Number.isFinite(Date.parse(parsed.exportedAt))) throw new Error("The backup has an invalid export date.");
		return {
			schema: SAVED_CHOICES_SCHEMA,
			exportedAt: parsed.exportedAt,
			courseSelections: parseCourseSelections(parsed.courseSelections),
			examPreferences: parseExamPreferences(parsed.examPreferences)
		};
	}
	async function restoreSavedChoicesBackup(storage, backup) {
		const values = {
			[COURSE_SELECTIONS_KEY]: backup.courseSelections,
			[EXAM_PREFERENCES_KEY]: backup.examPreferences
		};
		if (storage.setForDomainValues) {
			await storage.setForDomainValues(values);
			return;
		}
		await storage.setForDomain(COURSE_SELECTIONS_KEY, backup.courseSelections);
		await storage.setForDomain(EXAM_PREFERENCES_KEY, backup.examPreferences);
	}
	function countSavedChoices(backup) {
		return {
			subjects: Object.keys(backup.courseSelections).length,
			courses: Object.values(backup.courseSelections).reduce((sum, codes) => sum + codes.length, 0),
			exams: Object.keys(backup.examPreferences).length
		};
	}
	function savedChoicesBackupFilename(exportedAt) {
		return `npu-saved-choices-${exportedAt.slice(0, 10)}.json`;
	}
	function downloadSavedChoicesBackup(backup, documentRef = document, objectUrlApi = URL) {
		const filename = savedChoicesBackupFilename(backup.exportedAt);
		const blob = new Blob([serializeSavedChoicesBackup(backup)], { type: "application/json;charset=utf-8" });
		const url = objectUrlApi.createObjectURL(blob);
		const link = documentRef.createElement("a");
		link.href = url;
		link.download = filename;
		link.style.display = "none";
		documentRef.body.appendChild(link);
		try {
			link.click();
		} finally {
			link.remove();
			window.setTimeout(() => objectUrlApi.revokeObjectURL(url), 0);
		}
		return filename;
	}
	function chooseSavedChoicesBackupFile(documentRef = document) {
		return new Promise((resolve) => {
			const input = documentRef.createElement("input");
			input.type = "file";
			input.accept = "application/json,.json";
			input.style.display = "none";
			let settled = false;
			const finish = (file) => {
				if (settled) return;
				settled = true;
				input.remove();
				resolve(file);
			};
			input.addEventListener("change", () => finish(input.files?.[0] ?? null));
			input.addEventListener("cancel", () => finish(null));
			documentRef.body.appendChild(input);
			input.click();
		});
	}
	async function readSavedChoicesBackupFile(file) {
		if (file.size > 1e6) throw new Error("The selected backup is too large.");
		return file.text();
	}
	function describeSavedChoices(verb, counts) {
		return `${verb} ${counts.subjects} saved subject${counts.subjects === 1 ? "" : "s"}, ${counts.courses} course${counts.courses === 1 ? "" : "s"}, and ${counts.exams} exam${counts.exams === 1 ? "" : "s"}.`;
	}
	async function main() {
		const logger = createLogger("core");
		if (!isLikelyNeptunPortal()) return;
		logger.info("Neptun PowerUp! v3 starting...");
		if (typeof GM === "undefined" || typeof GM.getValue !== "function" || typeof GM.setValue !== "function") {
			logger.error("Tampermonkey GM storage API is unavailable; NPU will not activate.");
			return;
		}
		const gmStorage = {
			getValue: (key, defaultVal) => GM.getValue(key, defaultVal),
			setValue: (key, value) => GM.setValue(key, value)
		};
		const domain = extractDomain(window.location.href);
		function buildContext() {
			return {
				url: window.location.href,
				domain,
				path: extractPath(window.location.href)
			};
		}
		logger.info(`domain: ${domain}, path: ${buildContext().path}`);
		const bus = createEventBus();
		const rushStorage = createStorageService(gmStorage, domain);
		if (!await hasConsent(rushStorage)) {
			if (await showConsentDialog(getScriptVersion())) {
				await storeConsent(rushStorage);
				logger.info("consent accepted");
			} else {
				logger.info("consent declined — NPU will not activate");
				return;
			}
		}
		const courseRushInitial = await rushStorage.get("courseRushMode") ?? false;
		const examRushInitial = await rushStorage.get("examRushMode") ?? false;
		if (await rushStorage.get("pinkMode") === true) {
			await rushStorage.setForDomain("themeSettings", {
				enabled: true,
				color: "pink"
			});
			await rushStorage.remove("pinkMode");
			logger.info("migrated pinkMode=true to themeSettings");
		}
		const themeInitial = await rushStorage.getForDomain("themeSettings") ?? { ...DEFAULT_THEME };
		logger.info(`rush mode initial state — course: ${courseRushInitial}, exam: ${examRushInitial}`);
		const statusPanel = createStatusPanel(bus, {
			onCourseRushChange: async (on) => {
				try {
					await rushStorage.set("courseRushMode", on);
				} catch (err) {
					logger.error("failed to persist courseRushMode:", err);
				}
				logger.info(`Course Rush Mode ${on ? "ON" : "OFF"}`);
				statusPanel.addMessage("info", `Course Rush ${on ? "on" : "off"}`);
			},
			onExamRushChange: async (on) => {
				try {
					await rushStorage.set("examRushMode", on);
				} catch (err) {
					logger.error("failed to persist examRushMode:", err);
				}
				logger.info(`Exam Rush Mode ${on ? "ON" : "OFF"}`);
				statusPanel.addMessage("info", `Exam Rush ${on ? "on" : "off"}`);
			},
			onConsentReset: () => {
				resetConsent(rushStorage).catch((err) => logger.error("failed to reset consent:", err));
				logger.info("Consent reset — dialog will appear on next load");
				statusPanel.addMessage("info", "Consent prompt will appear on the next page load.");
			},
			onThemeChange: (settings) => {
				rushStorage.setForDomain("themeSettings", settings).catch((err) => logger.error("failed to persist themeSettings:", err));
				logger.info(`Theme ${settings.enabled ? `enabled (${settings.color})` : "disabled"}`);
			},
			onExportSavedChoices: async () => {
				try {
					const backup = await createSavedChoicesBackup(rushStorage);
					downloadSavedChoicesBackup(backup);
					const message = describeSavedChoices("Exported", countSavedChoices(backup));
					logger.info(message);
					return message;
				} catch (err) {
					logger.error("failed to export saved choices:", err);
					throw err;
				}
			},
			onImportSavedChoices: async () => {
				try {
					const file = await chooseSavedChoicesBackupFile();
					if (!file) return null;
					const backup = parseSavedChoicesBackup(await readSavedChoicesBackupFile(file));
					const counts = countSavedChoices(backup);
					if (!window.confirm(`Import ${counts.subjects} saved subject${counts.subjects === 1 ? "" : "s"}, ${counts.courses} course${counts.courses === 1 ? "" : "s"}, and ${counts.exams} exam${counts.exams === 1 ? "" : "s"}? This replaces the current saved course and exam choices for this Neptun domain.`)) return null;
					await restoreSavedChoicesBackup(rushStorage, backup);
					const message = describeSavedChoices("Imported", counts);
					logger.info(message);
					statusPanel.addMessage("info", message);
					bus.emit("saved-choices:restored", {});
					return message;
				} catch (err) {
					logger.error("failed to import saved choices:", err);
					throw err;
				}
			}
		}, {
			courseRush: courseRushInitial,
			examRush: examRushInitial
		}, themeInitial);
		const stopInterceptor = setupInterceptor(bus, createLogger("interceptor"));
		const registry = createModuleRegistry(bus, gmStorage, statusPanel);
		registry.register(versionWatchModule);
		registry.register(infiniteSessionModule);
		registry.register(courseStoreModule);
		registry.register(examSignupModule);
		registry.register(pinkModeModule);
		await registry.activateAll(buildContext());
		function tryRushRedirect(kind, reason) {
			const path = extractPath(window.location.href);
			const decision = decideRushRedirect(kind, path, hasAccessToken());
			if (decision.action === "already-there") {
				clearRedirectBudget();
				return false;
			}
			if (decision.action === "budget-exhausted") {
				logger.warn(`${kind} rush: redirect budget exhausted, staying on ${path}`);
				statusPanel.addMessage("warn", `Could not reach the ${kind === "course" ? "course registration" : "exam"} page automatically. Open it manually and re-enable the rush.`);
				return false;
			}
			if (decision.action === "wait-for-login") return false;
			logger.info(`${kind} rush: navigating to rush page (${reason})`);
			statusPanel.addMessage("info", `Opening ${kind === "course" ? "course registration" : "exam overview"} for ${kind === "course" ? "Course" : "Exam"} Rush...`);
			registry.disposeAll();
			performRushRedirect(decision.url);
			return true;
		}
		function armedRushKind() {
			if (statusPanel.getCourseRushMode()) return "course";
			if (statusPanel.getExamRushMode()) return "exam";
			return null;
		}
		const initialRush = armedRushKind();
		if (initialRush) {
			if (isOnRushPage(initialRush, extractPath(window.location.href))) clearRedirectBudget();
			else if (!tryRushRedirect(initialRush, "page load")) {
				const stopWaiting = bus.on("token:acquired", () => {
					const kind = armedRushKind();
					if (!kind) {
						stopWaiting();
						return;
					}
					if (tryRushRedirect(kind, "token acquired")) stopWaiting();
				});
			}
		} else clearRedirectBudget();
		observeRouteChanges(bus);
		bus.on("page:changed", async () => {
			logger.info(`route changed: ${window.location.pathname}`);
			const rushKind = armedRushKind();
			if (rushKind && tryRushRedirect(rushKind, "route change")) return;
			registry.disposeAll();
			await registry.activateAll(buildContext());
		});
		window.addEventListener("beforeunload", () => {
			try {
				stopInterceptor();
				registry.disposeAll();
				statusPanel.dispose();
			} catch (err) {
				logger.error("error during beforeunload cleanup:", err);
			}
		});
		logger.info("startup complete");
	}
	main().catch((error) => {
		console.error("[NPU:core] fatal startup error:", error);
	});
})();
