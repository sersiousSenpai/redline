// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
//
// How wide a terminal's cell is drawn. A cell is a whole number of device
// pixels, and xterm's WebGL renderer always rounds DOWN to one: SF Mono 14 is
// 8.65px wide and was drawn 8 wide on a 1x monitor, 7.6% too tight. Terminal
// text is set to the NEAREST pixel, so this hands the renderer the one it
// dropped. The arithmetic, in addon-webgl's `_updateDimensions`:
//
//   char.width = floor(advance * ratio)
//   cell.width = char.width + round(letterSpacing)      ← device pixels
//   char.left  = floor(letterSpacing / 2)               ← 0 for 0 and 1
//
// so `letterSpacing` is 0 or 1, in device pixels, whatever the ratio. The
// answer depends only on the font, its size and the screen, so every terminal
// asks for the same one and the glyph atlas stays shared.

/** The device pixels to add to a floored cell to make it the nearest one. */
export function nearestPixelSpacing(advance: number, ratio: number): number {
  const exact = advance * ratio;
  return Number.isFinite(exact) && exact > 0 ? Math.round(exact) - Math.floor(exact) : 0;
}

interface CharSize { width?: number; measure?: () => void }
/** A third guarded seam beside `terminalInput`'s two: xterm's own measure of
 *  the font, the very number the renderer floors. Absent (a future xterm
 *  moves it), the spacing is 0 and the cell is what xterm makes it. */
const charSize = (term: unknown): CharSize | undefined =>
  (term as { _core?: { _charSizeService?: CharSize } } | null)?._core?._charSizeService;

/** The `letterSpacing` this terminal's WebGL renderer needs right now. Its
 *  DOM renderer needs none: that one keeps the fraction. */
export function cellSpacing(term: unknown): number {
  return nearestPixelSpacing(charSize(term)?.width ?? 0, window.devicePixelRatio);
}

/** Measure the font again: xterm does so for a new family or size, never for
 *  a face that arrived after it measured the fallback. */
export function remeasureFont(term: unknown): void {
  charSize(term)?.measure?.();
}

/** Keep a WebGL terminal's canvas at exactly one canvas pixel per screen
 *  pixel. xterm rounds the canvas's CSS size to whole CSS pixels and leans on
 *  `devicePixelContentBoxSize` to put it right, which WebKit does not have:
 *  on a 2x screen an odd-width grid (69 columns of 17) was stretched by one
 *  pixel, softening the whole terminal. Runs only when xterm sizes the
 *  canvas, before the frame that shows it. Returns the undo. */
export function keepCanvasExact(canvas: HTMLCanvasElement): () => void {
  // Where the browser can say, xterm sets the canvas from the page; setting the
  // page from the canvas as well would have the two chase each other.
  if (typeof ResizeObserverEntry !== "undefined" && "devicePixelContentBoxSize" in ResizeObserverEntry.prototype) return () => {};
  const exact = () => {
    for (const side of ["width", "height"] as const) {
      const css = canvas[side] / window.devicePixelRatio;
      // Compared as numbers: the browser rounds what it stores, and a string
      // that never matches would answer its own mutation forever.
      if (Math.abs(parseFloat(canvas.style[side]) - css) > 0.01) canvas.style[side] = `${css}px`;
    }
  };
  exact();
  const sized = new MutationObserver(exact);
  sized.observe(canvas, { attributes: true, attributeFilter: ["style", "width", "height"] });
  return () => sized.disconnect();
}

/** What changed under a terminal's metrics: the screen's scale, or the web
 *  fonts that just finished loading (their family names). */
export type MetricsChange = { ratio: number } | { fonts: string[] };
const watchers = new Set<(change: MetricsChange) => void>();
let stopWatching: (() => void) | null = null;

/** One set of listeners for every open terminal. */
function watch(): () => void {
  let ratio = window.devicePixelRatio;
  let query: MediaQueryList | null = null;
  const tell = (change: MetricsChange) => {
    for (const watcher of Array.from(watchers)) watcher(change);
  };
  // A media query answers for one ratio, so each change arms the next one.
  const arm = () => {
    query?.removeEventListener("change", check);
    query = window.matchMedia?.(`(resolution: ${ratio}dppx)`) ?? null;
    query?.addEventListener("change", check);
  };
  const check = () => {
    if (window.devicePixelRatio === ratio) return;
    ratio = window.devicePixelRatio;
    arm();
    tell({ ratio });
  };
  const loaded = (event: Event) => {
    const faces = (event as FontFaceSetLoadEvent).fontfaces ?? [];
    if (faces.length) tell({ fonts: faces.map((face) => face.family.replace(/["']/g, "")) });
  };
  arm();
  window.addEventListener("resize", check);
  document.fonts?.addEventListener("loadingdone", loaded);
  return () => {
    query?.removeEventListener("change", check);
    window.removeEventListener("resize", check);
    document.fonts?.removeEventListener("loadingdone", loaded);
  };
}

/** Call `watcher` when the window lands on a screen of another scale (or is
 *  zoomed), and when a web font arrives. Returns the undo. */
export function watchTerminalMetrics(watcher: (change: MetricsChange) => void): () => void {
  watchers.add(watcher);
  stopWatching ??= watch();
  return () => {
    watchers.delete(watcher);
    if (watchers.size) return;
    stopWatching?.();
    stopWatching = null;
  };
}
