// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { cellSpacing, keepCanvasExact, nearestPixelSpacing, watchTerminalMetrics, type MetricsChange } from "./terminalMetrics";

const setRatio = (value: number) => Object.defineProperty(window, "devicePixelRatio", { configurable: true, value });
afterEach(() => { setRatio(1); vi.unstubAllGlobals(); });

/** Advances per em, measured in WebKit on macOS. */
const SF_MONO = 0.6181640625, MENLO = 0.60205078125, ANDALE = 0.60009765625;
/** The renderer's own two lines (addon-webgl `_updateDimensions`). */
const cell = (advance: number, ratio: number) => Math.floor(advance * ratio) + Math.round(nearestPixelSpacing(advance, ratio));

describe("a terminal's cell is the nearest whole device pixel", () => {
  it.each([
    ["SF Mono 14 on a monitor", SF_MONO * 14, 1, 9],
    ["SF Mono 14 on the MacBook: 17 is already the nearest", SF_MONO * 14, 2, 17],
    ["SF Mono 11 on a monitor, as Terminal.app: 7pt", SF_MONO * 11, 1, 7],
    ["SF Mono 11 on the MacBook, as Terminal.app: 7pt", SF_MONO * 11, 2, 14],
    ["Menlo 14 on a monitor", MENLO * 14, 1, 8],
    ["Menlo 14 on the MacBook", MENLO * 14, 2, 17],
    ["Andale Mono 12 on a monitor", ANDALE * 12, 1, 7],
    ["a zoomed page", SF_MONO * 14, 1.25, 11],
    ["a font exactly a pixel wide", 8, 2, 16],
  ])("%s", (_name, advance, ratio, expected) => {
    expect(cell(advance, ratio)).toBe(expected);
  });

  it("is never more than half a pixel out, for any font, size and ratio", () => {
    for (const em of [SF_MONO, MENLO, ANDALE, 0.55, 0.65])
      for (let size = 10; size <= 28; size += 0.5)
        for (const ratio of [1, 1.1, 1.25, 1.5, 2, 3])
          expect(Math.abs(cell(em * size, ratio) - em * size * ratio)).toBeLessThanOrEqual(0.5);
  });

  it("adds nothing when the font was never measured, or xterm moved the seam", () => {
    expect(nearestPixelSpacing(0, 2)).toBe(0);
    expect(nearestPixelSpacing(Number.NaN, 2)).toBe(0);
    expect(cellSpacing({})).toBe(0);
    expect(cellSpacing(null)).toBe(0);
  });

  it("reads the width xterm measured, at the ratio of the screen the window is on", () => {
    const term = { _core: { _charSizeService: { width: SF_MONO * 14 } } };
    expect(cellSpacing(term)).toBe(1);
    setRatio(2);
    expect(cellSpacing(term)).toBe(0);
  });

  // The sums above are only right while the installed renderer does the same
  // ones. An upgrade that changes them fails here, not on somebody's monitor.
  it("matches the arithmetic in the installed WebGL renderer", () => {
    const shipped = readFileSync(join(process.cwd(), "node_modules/@xterm/addon-webgl/lib/addon-webgl.js"), "utf8");
    for (const line of [
      "device.char.width=Math.floor(this._charSizeService.width*this._devicePixelRatio)",
      "device.cell.width=this.dimensions.device.char.width+Math.round(this._optionsService.rawOptions.letterSpacing)",
      "device.char.left=Math.floor(this._optionsService.rawOptions.letterSpacing/2)",
      "css.canvas.width=Math.round(this.dimensions.device.canvas.width/this._devicePixelRatio)",
    ]) expect(shipped).toContain(line);
  });
});

describe("the canvas stays one canvas pixel to one screen pixel", () => {
  const tick = () => new Promise((done) => setTimeout(done, 0));
  it("undoes xterm's rounding of an odd width at 2x, each time xterm sizes it", async () => {
    setRatio(2);
    const canvas = document.createElement("canvas");
    const size = (width: number, height: number) => {
      canvas.width = width;
      canvas.height = height;
      canvas.style.width = `${Math.round(width / 2)}px`;
      canvas.style.height = `${Math.round(height / 2)}px`;
    };
    size(1173, 760);
    const stop = keepCanvasExact(canvas);
    expect([canvas.style.width, canvas.style.height]).toEqual(["586.5px", "380px"]);
    size(1139, 37);
    await tick();
    expect([canvas.style.width, canvas.style.height]).toEqual(["569.5px", "18.5px"]);
    stop();
    size(1173, 760);
    await tick();
    expect(canvas.style.width).toBe("587px");
  });

  it("leaves the canvas to xterm where the browser reports device pixels itself", () => {
    vi.stubGlobal("ResizeObserverEntry", class { get devicePixelContentBoxSize() { return []; } });
    setRatio(2);
    const canvas = document.createElement("canvas");
    canvas.width = 1173;
    canvas.style.width = "587px";
    keepCanvasExact(canvas)();
    expect(canvas.style.width).toBe("587px");
  });

  it("settles when the browser stores a rounded size, instead of answering itself forever", async () => {
    setRatio(1.1);
    const canvas = document.createElement("canvas");
    canvas.width = 1173;
    canvas.height = 100;
    const stop = keepCanvasExact(canvas);
    canvas.style.width = "1066.36px"; // what WebKit gives back for 1173 / 1.1
    await tick();
    expect(canvas.style.width).toBe("1066.36px");
    stop();
  });
});

describe("what changes a cell's width", () => {
  it("hears a screen of another scale once, from the media query or a resize, with one listener for all", () => {
    const queries: { media: string; listeners: Set<() => void> }[] = [];
    vi.stubGlobal("matchMedia", (media: string) => {
      const query = { media, listeners: new Set<() => void>() };
      queries.push(query);
      return { addEventListener: (_: string, fn: () => void) => query.listeners.add(fn), removeEventListener: (_: string, fn: () => void) => query.listeners.delete(fn) };
    });
    const heard: MetricsChange[] = [];
    const stops = [watchTerminalMetrics((c) => heard.push(c)), watchTerminalMetrics(() => {})];
    expect(queries.map((q) => q.media)).toEqual(["(resolution: 1dppx)"]);
    setRatio(2);
    queries[0].listeners.forEach((fn) => fn());
    window.dispatchEvent(new Event("resize"));
    expect(heard).toEqual([{ ratio: 2 }]);
    // Armed again for the new ratio, so the move back is heard as well.
    expect(queries[queries.length - 1].media).toBe("(resolution: 2dppx)");
    setRatio(1);
    window.dispatchEvent(new Event("resize"));
    expect(heard).toEqual([{ ratio: 2 }, { ratio: 1 }]);
    stops.forEach((stop) => stop());
    setRatio(2);
    window.dispatchEvent(new Event("resize"));
    expect(heard).toHaveLength(2);
    expect(queries.every((q) => q.listeners.size === 0)).toBe(true);
  });

  it("names the web fonts that arrived", () => {
    const fonts = new EventTarget();
    Object.defineProperty(document, "fonts", { configurable: true, value: fonts });
    const heard: MetricsChange[] = [];
    const stop = watchTerminalMetrics((c) => heard.push(c));
    fonts.dispatchEvent(Object.assign(new Event("loadingdone"), { fontfaces: [{ family: '"JetBrains Mono"' }] }));
    fonts.dispatchEvent(Object.assign(new Event("loadingdone"), { fontfaces: [] }));
    expect(heard).toEqual([{ fonts: ["JetBrains Mono"] }]);
    stop();
    Reflect.deleteProperty(document, "fonts");
  });
});
