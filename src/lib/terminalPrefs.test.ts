import { beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_TERMINAL_PREFS, isLikeTerminalApp, LIKE_TERMINAL_APP, normalizeTerminalPrefs, readTerminalPrefs, setLikeTerminalApp, TERMINAL_PREFS_BEFORE_KEY, TERMINAL_PREFS_KEY, writeTerminalPrefs } from "./terminalPrefs";
describe("terminal preferences", () => {
  it("recovers invalid storage and bounds numeric settings", () => {
    localStorage.setItem(TERMINAL_PREFS_KEY, "broken");
    expect(readTerminalPrefs()).toEqual(DEFAULT_TERMINAL_PREFS);
    expect(normalizeTerminalPrefs({ family: " ", size: Infinity, lineHeight: -1 })).toEqual({ ...DEFAULT_TERMINAL_PREFS, lineHeight: 1 });
    expect(normalizeTerminalPrefs({ size: 100, lineHeight: 50 }).size).toBe(28);
  });
});

describe("the Like Terminal.app preset", () => {
  beforeEach(() => localStorage.clear());

  it("is off by default and survives storage as written", () => {
    expect(isLikeTerminalApp(readTerminalPrefs())).toBe(false);
    expect(normalizeTerminalPrefs(LIKE_TERMINAL_APP)).toEqual(LIKE_TERMINAL_APP);
  });

  it("gives back exactly what it replaced, after a relaunch too", () => {
    const mine = { family: "Menlo, monospace", size: 16, lineHeight: 1.3 };
    writeTerminalPrefs(mine);
    expect(setLikeTerminalApp(true)).toEqual(LIKE_TERMINAL_APP);
    expect(readTerminalPrefs()).toEqual(LIKE_TERMINAL_APP);
    expect(setLikeTerminalApp(false)).toEqual(mine);
    expect(readTerminalPrefs()).toEqual(mine);
    expect(localStorage.getItem(TERMINAL_PREFS_BEFORE_KEY)).toBeNull();
  });

  it("goes back to the defaults when there is nothing, or nonsense, to go back to", () => {
    for (const before of [null, "broken"]) {
      writeTerminalPrefs(LIKE_TERMINAL_APP);
      if (before) localStorage.setItem(TERMINAL_PREFS_BEFORE_KEY, before);
      expect(setLikeTerminalApp(false)).toEqual(DEFAULT_TERMINAL_PREFS);
      expect(readTerminalPrefs()).toEqual(DEFAULT_TERMINAL_PREFS);
    }
  });

  it("turned on twice, still remembers the user's own", () => {
    const mine = { family: "", size: 18, lineHeight: 1.2 };
    writeTerminalPrefs(mine);
    setLikeTerminalApp(true);
    setLikeTerminalApp(true);
    expect(setLikeTerminalApp(false)).toEqual(mine);
  });

  it("is off again once any part of it is changed by hand", () => {
    setLikeTerminalApp(true);
    writeTerminalPrefs({ ...readTerminalPrefs(), size: 12 });
    expect(isLikeTerminalApp(readTerminalPrefs())).toBe(false);
  });
});
