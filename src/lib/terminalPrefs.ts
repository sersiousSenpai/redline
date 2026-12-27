// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
/** `family` is empty until the user picks one: the terminal then follows the
 *  app's own mono font (`--font-mono`), as it always has. */
export interface TerminalPrefs { family: string; size: number; lineHeight: number }
export const TERMINAL_PREFS_KEY = "redline.terminalPrefs";
export const TERMINAL_PREFS_EVENT = "rl-terminal-prefs";
export const DEFAULT_TERMINAL_PREFS: TerminalPrefs = {
  family: "", size: 14, lineHeight: 1.2,
};
export function normalizeTerminalPrefs(value: unknown): TerminalPrefs {
  const p = (value && typeof value === "object" ? value : {}) as Partial<TerminalPrefs>;
  const bounded = (n: unknown, fallback: number, min: number, max: number) =>
    typeof n === "number" && Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
  return {
    family: typeof p.family === "string" ? p.family.trim().slice(0, 200) : DEFAULT_TERMINAL_PREFS.family,
    size: bounded(p.size, 14, 10, 28),
    lineHeight: bounded(p.lineHeight, 1.2, 1, 2),
  };
}
export function readTerminalPrefs(): TerminalPrefs {
  try { return normalizeTerminalPrefs(JSON.parse(localStorage.getItem(TERMINAL_PREFS_KEY) ?? "null")); }
  catch { return { ...DEFAULT_TERMINAL_PREFS }; }
}
export function writeTerminalPrefs(value: TerminalPrefs) {
  const prefs = normalizeTerminalPrefs(value);
  try { localStorage.setItem(TERMINAL_PREFS_KEY, JSON.stringify(prefs)); } catch { /* Session-only when storage is unavailable. */ }
  window.dispatchEvent(new CustomEvent(TERMINAL_PREFS_EVENT, { detail: prefs }));
}
/** SF Mono on any Mac. By its own name it is found only where someone has
 *  installed it: macOS keeps its copies inside Terminal.app and Xcode, out of
 *  reach of a page. `ui-monospace` is the system's own copy of the same face,
 *  equal in width and weight, so it draws SF Mono, not a stand-in. */
export const SF_MONO = '"SF Mono", ui-monospace, Menlo, monospace';
/** Terminal.app's default profile: SF Mono 11 at its normal line spacing. That
 *  spacing is a 14px row, where a line height of 1 gives this face 13. */
export const LIKE_TERMINAL_APP: TerminalPrefs = { family: SF_MONO, size: 11, lineHeight: 1.1 };
/** What the user had before turning the preset on, for turning it off. */
export const TERMINAL_PREFS_BEFORE_KEY = "redline.terminalPrefs.before";
export function isLikeTerminalApp(p: TerminalPrefs): boolean {
  return p.family === LIKE_TERMINAL_APP.family && p.size === LIKE_TERMINAL_APP.size && p.lineHeight === LIKE_TERMINAL_APP.lineHeight;
}
/** Turn the preset on, keeping what it replaces, or off, bringing that back
 *  (the defaults, if there is nothing to bring back). Returns the prefs now. */
export function setLikeTerminalApp(on: boolean): TerminalPrefs {
  const now = readTerminalPrefs();
  if (on === isLikeTerminalApp(now)) return now;
  let next = LIKE_TERMINAL_APP;
  try {
    if (on) localStorage.setItem(TERMINAL_PREFS_BEFORE_KEY, JSON.stringify(now));
    else {
      next = normalizeTerminalPrefs(JSON.parse(localStorage.getItem(TERMINAL_PREFS_BEFORE_KEY) ?? "null"));
      localStorage.removeItem(TERMINAL_PREFS_BEFORE_KEY);
    }
  } catch { if (!on) next = { ...DEFAULT_TERMINAL_PREFS }; }
  writeTerminalPrefs(next);
  return next;
}
/** The family xterm is given: the user's pick, else the app's mono font. */
export function terminalFamily(prefs: TerminalPrefs): string {
  return prefs.family ||
    getComputedStyle(document.documentElement).getPropertyValue("--font-mono").trim() ||
    "ui-monospace, Menlo, monospace";
}
