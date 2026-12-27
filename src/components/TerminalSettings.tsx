// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { isLikeTerminalApp, readTerminalPrefs, setLikeTerminalApp, SF_MONO, writeTerminalPrefs, type TerminalPrefs } from "../lib/terminalPrefs";

interface KeepSettings {
  helper: boolean;
  helperActive: boolean;
  keepOnQuit: boolean;
  askOnQuit: boolean;
}

// "" = the app's own mono font; the rest are faces macOS ships or a developer
// is likely to have. A family that is not installed falls back to the next,
// so `faces` (any one will do) says whether the label is what is drawn.
const FAMILIES: { label: string; value: string; faces?: string[] }[] = [
  { label: "App font", value: "" },
  { label: "SF Mono", value: SF_MONO, faces: ['"SF Mono"', "ui-monospace"] },
  { label: "Menlo", value: "Menlo, monospace", faces: ["Menlo"] },
  { label: "Monaco", value: "Monaco, monospace", faces: ["Monaco"] },
  { label: "Andale Mono", value: '"Andale Mono", Menlo, monospace', faces: ['"Andale Mono"'] },
  { label: "JetBrains Mono", value: '"JetBrains Mono", ui-monospace, Menlo, monospace', faces: ['"JetBrains Mono"'] },
  { label: "Fira Code", value: '"Fira Code", ui-monospace, Menlo, monospace', faces: ['"Fira Code"'] },
];

/** Whether this Mac has one of `faces`: text set in a missing one measures
 *  the same as each generic it falls back to. (`document.fonts.check` says yes
 *  to any name that is not a web font.) */
function hasFace(faces: readonly string[]): boolean {
  const ctx = document.createElement("canvas").getContext("2d");
  if (!ctx) return true;
  const width = (font: string) => {
    ctx.font = `72px ${font}`;
    return ctx.measureText("mmmiiiWWW").width;
  };
  return faces.some((face) => ["serif", "sans-serif"].some((generic) => width(`${face}, ${generic}`) !== width(generic)));
}
const LINE_HEIGHTS = [1, 1.1, 1.2, 1.3, 1.4, 1.5];

const control = {
  height: 24,
  padding: "0 6px",
  borderRadius: "var(--rl-radius-chip)",
  border: "1px solid var(--color-rule)",
  background: "var(--color-fill-1)",
  color: "var(--color-ink)",
  fontSize: "var(--rl-text-xs)",
} as const;

/** Settings → Terminal: family, size and line height, applied live to every
 *  open terminal (TerminalView listens for the prefs event), or all three as
 *  Terminal.app has them; and whether terminals keep running after Redline
 *  quits (the terminal helper). */
export function TerminalSettings() {
  const [prefs, setPrefs] = useState(readTerminalPrefs);
  const [keep, setKeep] = useState<KeepSettings | null>(null);
  const [missing] = useState(() => new Set(FAMILIES.filter((f) => f.faces && !hasFace(f.faces)).map((f) => f.value)));
  useEffect(() => {
    let gone = false;
    void invoke<KeepSettings>("terminal_settings").then((s) => { if (!gone && s) setKeep(s); }).catch(() => {});
    return () => { gone = true; };
  }, []);
  const toggleKeep = (on: boolean) => {
    setKeep((k) => (k ? { ...k, keepOnQuit: on } : k));
    void invoke("set_terminal_setting", { key: "keepOnQuit", on }).catch(() => {});
  };
  const change = (patch: Partial<TerminalPrefs>) => {
    const next = { ...prefs, ...patch };
    setPrefs(next);
    writeTerminalPrefs(next);
  };
  const known = FAMILIES.some((f) => f.value === prefs.family);
  const absent = missing.has(prefs.family) ? FAMILIES.find((f) => f.value === prefs.family) : undefined;
  return (
    // The menu's room beside its label; anything wider runs off the screen.
    <div className="flex flex-col gap-1.5" style={{ width: 168, whiteSpace: "normal" }}>
      <select
        aria-label="Terminal font"
        value={prefs.family}
        onChange={(e) => change({ family: e.target.value })}
        style={{ ...control, width: "100%" }}
      >
        {!known && <option value={prefs.family}>{prefs.family}</option>}
        {FAMILIES.map((f) => (
          <option key={f.label} value={f.value}>{missing.has(f.value) ? `${f.label} (not installed)` : f.label}</option>
        ))}
      </select>
    <div className="flex items-center gap-1.5">
      <input
        aria-label="Terminal font size"
        type="number"
        min={10}
        max={28}
        value={prefs.size}
        onChange={(e) => {
          const size = Number(e.target.value);
          if (Number.isFinite(size) && size >= 10 && size <= 28) change({ size });
        }}
        style={{ ...control, width: 44 }}
      />
      <select
        aria-label="Terminal line height"
        value={String(prefs.lineHeight)}
        onChange={(e) => change({ lineHeight: Number(e.target.value) })}
        style={{ ...control, width: 52 }}
      >
        {!LINE_HEIGHTS.includes(prefs.lineHeight) && (
          <option value={String(prefs.lineHeight)}>{prefs.lineHeight}</option>
        )}
        {LINE_HEIGHTS.map((h) => (
          <option key={h} value={String(h)}>{h.toFixed(1)}</option>
        ))}
      </select>
    </div>
    {absent && (
      <div role="status" style={{ fontSize: "var(--rl-text-xs)", color: "var(--color-ink-muted)" }}>
        {absent.label} isn't installed, so this is {absent.value.includes("ui-monospace") && !missing.has(SF_MONO) ? "SF Mono" : "Menlo"}.
      </div>
    )}
    <label
      className="flex items-center gap-1.5"
      style={{ fontSize: "var(--rl-text-xs)", color: "var(--color-ink)" }}
      title="SF Mono 11 at Terminal's normal line spacing. Turn it off to go back to the font you had."
    >
      <input type="checkbox" checked={isLikeTerminalApp(prefs)} onChange={(e) => setPrefs(setLikeTerminalApp(e.target.checked))} />
      Like Terminal.app
    </label>
    {keep && keep.helper && (
      <label
        className="flex items-center gap-1.5"
        style={{ fontSize: "var(--rl-text-xs)", color: "var(--color-ink)" }}
        title={keep.helperActive ? "Quit keeps terminals running; Quit and Stop Terminals (⌥⌘Q) ends them. Off: quitting ends every terminal." : "The terminal helper could not start this time, so terminals close with Redline until it relaunches."}
      >
        <input type="checkbox" checked={keep.keepOnQuit} onChange={(e) => toggleKeep(e.target.checked)} />
        Keep terminals running after Redline quits
      </label>
    )}
    </div>
  );
}
