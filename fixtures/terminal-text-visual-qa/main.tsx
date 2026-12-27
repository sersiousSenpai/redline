import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { TerminalView } from "../../src/components/TerminalView";
import { loadXterm } from "../../src/lib/xtermLoader";
import { applyTheme } from "../../src/theme/applyTheme";
import { TERMINAL_PREFS_KEY, writeTerminalPrefs } from "../../src/lib/terminalPrefs";
import type { ThemeName } from "../../src/theme/themes";
import { ptySizes } from "./services";
import { PLAIN_LINES } from "./sample";
import "../../src/styles.css";

// The production TerminalView over a PTY that prints one fixed screen, with
// the live xterm handed to the driver: its real metrics, its glyph pixels
// (read off the WebGL canvas in the frame that drew them, so no compositor or
// screenshot scaling is in the way) and any option to vary for a comparison.
//
//   ?theme=pro&size=14&line=1.2&family=…&x=0.5   (x: the tile's left edge)
const q = new URLSearchParams(location.search);
const num = (key: string, fallback: number) => Number(q.get(key) ?? fallback);
const theme = (q.get("theme") ?? "pro") as ThemeName;
localStorage.setItem(TERMINAL_PREFS_KEY, JSON.stringify({ family: q.get("family") ?? "", size: num("size", 14), lineHeight: num("line", 1.2) }));
applyTheme(theme);

// xterm has no public door to its renderer; this fixture reads what
// TerminalView's own guarded seams read.
interface Core {
  _core: {
    _charSizeService: { width: number; height: number };
    _renderService: {
      dimensions: { css: { cell: { width: number; height: number } }; device: { cell: { width: number; height: number }; char: { width: number; height: number; left: number; top: number } } };
      _renderer: { value: { constructor: { name: string }; renderRows(a: number, b: number): void; _charAtlas?: object } };
    };
  };
  cols: number;
  rows: number;
  options: Record<string, unknown>;
  element: HTMLElement;
}
const terms: Core[] = [];

const mods = await loadXterm();
const Real = mods.Terminal;
mods.Terminal = new Proxy(Real, {
  construct(target, args) {
    const term = Reflect.construct(target, args) as object;
    terms.push(term as Core);
    return term;
  },
});

// `renderer=dom`: what a terminal past the WebGL ceiling is drawn with.
if (q.get("renderer") === "dom") mods.WebglAddon = class { constructor() { throw new Error("no WebGL in this run"); } } as unknown as typeof mods.WebglAddon;

const canvasOf = (t: Core) => [...t.element.querySelectorAll("canvas")].find((c) => !c.className) as HTMLCanvasElement | undefined;
const live = () => terms[terms.length - 1];
const noop = () => {};
const qa = {
  show: noop as (tiles: readonly number[]) => void,
  plain: PLAIN_LINES,
  ptySizes,
  terms: () => terms.length,
  metrics() {
    const t = live();
    const render = t._core._renderService;
    const { device, css } = render.dimensions;
    const canvas = canvasOf(t);
    const box = canvas?.getBoundingClientRect();
    return {
      dpr: devicePixelRatio, webgl: !!canvas, advance: t._core._charSizeService.width, charHeight: t._core._charSizeService.height,
      device: { cellW: device.cell.width, cellH: device.cell.height, charW: device.char.width, charH: device.char.height, left: device.char.left, top: device.char.top },
      cssCellW: css.cell.width, cols: t.cols, rows: t.rows, letterSpacing: t.options.letterSpacing, fontWeight: t.options.fontWeight,
      contrast: t.options.minimumContrastRatio, fontFamily: t.options.fontFamily, fontSize: t.options.fontSize, lineHeight: t.options.lineHeight,
      canvas: canvas && { width: canvas.width, height: canvas.height }, origin: box && { x: box.x * devicePixelRatio, y: box.y * devicePixelRatio },
      atlases: new Set(terms.map((x) => x._core._renderService._renderer.value?._charAtlas).filter(Boolean)).size,
      pty: ptySizes[ptySizes.length - 1],
    };
  },
  /** Every terminal's cell, hidden ones too: they must all agree. */
  all: () => terms.map((t) => ({ cellW: t._core._renderService.dimensions.device.cell.width, letterSpacing: t.options.letterSpacing, cols: t.cols })),
  set(options: Record<string, unknown>) {
    Object.assign(live().options, options);
  },
  prefs: writeTerminalPrefs,
  theme: applyTheme,
  /** The rendered screen's own pixels, one per device pixel. */
  grab(): string | null {
    const t = live();
    const canvas = canvasOf(t);
    if (!canvas) return null;
    t._core._renderService._renderer.value.renderRows(0, t.rows - 1);
    return canvas.toDataURL("image/png");
  },
};
(window as unknown as { __qa: typeof qa }).__qa = qa;

const count = num("count", 1);
/** `?count=4`: that many terminals, the last one shown until `show` says. */
function Fixture() {
  const [shown, setShown] = useState<readonly number[]>([count - 1]);
  useEffect(() => { qa.show = setShown; }, []);
  return (
    <div style={{ position: "absolute", left: num("x", 0), top: num("y", 0), width: num("w", 620), height: num("h", 400), background: "var(--color-paper)" }}>
      {Array.from({ length: count }, (_, i) => {
        const at = shown.indexOf(i);
        return (
          <div key={i} style={{ position: "absolute", top: 0, bottom: 0, left: `${(Math.max(0, at) / shown.length) * 100}%`, width: `${100 / shown.length}%`, display: at < 0 ? "none" : undefined }}>
            <TerminalView id={`t${i}`} cwd="/repo" theme={theme} visible={at >= 0} onActivity={noop} onExit={noop} />
          </div>
        );
      })}
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<Fixture />);
const ready = setInterval(() => {
  if (!live()?.element?.querySelector(q.get("renderer") === "dom" ? ".xterm-rows" : "canvas")) return;
  clearInterval(ready);
  setTimeout(() => { document.documentElement.dataset.qaReady = "true"; }, 400);
}, 50);
