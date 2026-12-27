// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));
import { TerminalSettings } from "./TerminalSettings";
import { DEFAULT_TERMINAL_PREFS, LIKE_TERMINAL_APP, readTerminalPrefs, writeTerminalPrefs } from "../lib/terminalPrefs";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
/** The faces this pretend Mac has; every other name measures as its generic. */
let faces: string[];
const family = () => host.querySelector<HTMLSelectElement>("[aria-label='Terminal font']")!;
const size = () => host.querySelector<HTMLInputElement>("[aria-label='Terminal font size']")!;
const preset = () => host.querySelector<HTMLInputElement>("input[type=checkbox]")!;
const labels = () => [...family().options].map((o) => o.textContent);
const show = () => act(async () => root.render(<TerminalSettings />));
const pick = (value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(family(), value);
  family().dispatchEvent(new Event("change", { bubbles: true }));
});

beforeEach(() => {
  localStorage.clear();
  faces = ["ui-monospace", "Menlo", "Monaco", '"Andale Mono"'];
  let font = "";
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    set font(value: string) { font = value; },
    measureText: () => ({ width: faces.some((face) => font.includes(face)) ? 100 : font.includes("sans-serif") ? 80 : 90 }),
  } as unknown as null);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

describe("Settings → Terminal", () => {
  it("offers Andale Mono, and says which fonts this Mac does not have", async () => {
    await show();
    expect(labels()).toEqual(["App font", "SF Mono", "Menlo", "Monaco", "Andale Mono", "JetBrains Mono (not installed)", "Fira Code (not installed)"]);
    expect(host.querySelector("[role=status]")).toBeNull();
  });

  it("says what is really drawn for a font that is missing", async () => {
    await show();
    await pick('"JetBrains Mono", ui-monospace, Menlo, monospace');
    expect(host.querySelector("[role=status]")?.textContent).toBe("JetBrains Mono isn't installed, so this is SF Mono.");
    faces = ["Menlo"];
    writeTerminalPrefs(LIKE_TERMINAL_APP);
    await act(async () => root.render(null));
    await show();
    expect(host.querySelector("[role=status]")?.textContent).toBe("SF Mono isn't installed, so this is Menlo.");
  });

  it("turns Like Terminal.app on, shows it as on, and puts back what was there", async () => {
    writeTerminalPrefs({ ...DEFAULT_TERMINAL_PREFS, size: 16 });
    await show();
    expect(preset().checked).toBe(false);
    await act(async () => preset().click());
    expect(readTerminalPrefs()).toEqual(LIKE_TERMINAL_APP);
    expect([preset().checked, family().value, size().value]).toEqual([true, LIKE_TERMINAL_APP.family, "11"]);
    await act(async () => preset().click());
    expect(readTerminalPrefs()).toEqual({ ...DEFAULT_TERMINAL_PREFS, size: 16 });
    expect([preset().checked, size().value]).toEqual([false, "16"]);
  });

  it("a font picked by hand turns the preset off", async () => {
    await show();
    await act(async () => preset().click());
    await pick("Menlo, monospace");
    expect(preset().checked).toBe(false);
    expect(readTerminalPrefs().size).toBe(11);
  });
});
