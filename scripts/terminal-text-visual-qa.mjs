#!/usr/bin/env node
// Terminal text against macOS's own, in numbers and side by side.
//
//   node scripts/terminal-text-visual-qa.mjs [out dir] [baseline checkout]
//
// The production TerminalView prints one fixed screen (fixtures/
// terminal-text-visual-qa) in headless Chrome at 1x and 2x, and in a WKWebView
// on a real screen of each scale attached (scripts/terminal-text/webkit.swift).
// CoreText draws the same lines as an AppKit app would (reference.swift). Given
// a baseline checkout (with node_modules), its TerminalView is the "before".
//
// WKWebView is the engine Redline ships in: where the two disagree, believe it.
// Chrome proves the arithmetic only: it finds no SF Mono and draws Menlo.
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { spawn } from "node:child_process";
import { cp, mkdtemp, readFile, writeFile, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const output = path.resolve(root, process.argv[2] ?? "build-analysis/terminal-text-visual-qa");
const baseline = process.argv[3] && path.resolve(process.argv[3]);
const temporary = await mkdtemp(path.join(tmpdir(), "redline-terminal-text-qa-"));
const fixture = "fixtures/terminal-text-visual-qa";
const W = 640, H = 420;
const SF = "/System/Applications/Utilities/Terminal.app/Contents/Resources/Fonts/SF-Mono-Regular.otf";
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const report = { startedAt: new Date().toISOString(), runs: [], checks: [], errors: [] };
const check = (name, passed, details) => { report.checks.push({ name, passed: !!passed, details }); if (!passed) console.error(`FAIL ${name}`, details); };
const run = (cmd, args) => new Promise((resolve) => {
  const child = spawn(cmd, args, { stdio: ["ignore", "ignore", "pipe"] });
  let stderr = "";
  child.stderr.on("data", (d) => { stderr += d; });
  child.on("close", (code) => resolve({ code, stderr }));
});

/** What is drawn: the shipped default and the Like Terminal.app preset. The
 *  reference's cell is a whole number of points, as Terminal.app's is. */
const CASES = [
  { id: "default-14", label: "SF Mono 14 (Redline's default)", query: "size=14&line=1.2&w=620", size: 14, cell: 9, row: 20 },
  { id: "preset-11", label: "SF Mono 11 (Like Terminal.app)", query: `size=11&line=1.1&w=620&family=${encodeURIComponent('"SF Mono", ui-monospace, Menlo, monospace')}`, size: 11, cell: 7, row: 14 },
];
const READY = `for (let i = 0; i < 400 && document.documentElement.dataset.qaReady !== "true"; i++) await new Promise((r) => setTimeout(r, 50));
await new Promise((r) => setTimeout(r, 300));
return JSON.stringify({ metrics: window.__qa.metrics(), png: window.__qa.grab(), all: window.__qa.all(), sizes: window.__qa.ptySizes });`;

class CDP {
  constructor(url) {
    this.id = 0; this.pending = new Map(); this.ws = new WebSocket(url);
    this.ready = new Promise((resolve, reject) => { this.ws.addEventListener("open", resolve, { once: true }); this.ws.addEventListener("error", reject, { once: true }); });
    this.ws.addEventListener("message", (event) => {
      const msg = JSON.parse(event.data);
      const p = msg.id && this.pending.get(msg.id);
      if (p) { this.pending.delete(msg.id); msg.error ? p.reject(new Error(JSON.stringify(msg.error))) : p.resolve(msg.result); }
      else if (msg.method === "Runtime.exceptionThrown") report.errors.push(msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text);
    });
  }
  async call(method, params = {}) { await this.ready; const id = ++this.id; return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.ws.send(JSON.stringify({ id, method, params })); }); }
  async evaluate(body) { const r = await this.call("Runtime.evaluate", { expression: `(async () => { ${body} })()`, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text); return r.result.value; }
  async goto(url) { await this.call("Page.navigate", { url }); await delay(250); }
  async shot() { return `data:image/png;base64,${(await this.call("Page.captureScreenshot", { format: "png" })).data}`; }
}

/** In the page, so no image library is needed: ink per glyph and stem width in
 *  device pixels, and how much sharpness the screen kept of the canvas. */
const ANALYSE = `
const load = async (src) => { const i = new Image(); i.src = src; await i.decode(); const c = document.createElement("canvas"); c.width = i.width; c.height = i.height; const x = c.getContext("2d", { willReadFrequently: true }); x.drawImage(i, 0, 0); const d = x.getImageData(0, 0, i.width, i.height).data; return { w: i.width, h: i.height, at: (px, py) => (px < 0 || py < 0 || px >= i.width || py >= i.height ? 0 : (d[(py * i.width + px) * 4] + d[(py * i.width + px) * 4 + 1] + d[(py * i.width + px) * 4 + 2]) / 3) }; };
const measure = async (src, cell, row, fg, lines) => {
  const img = await load(src); let ink = 0;
  for (let y = 0; y < lines.length * row; y++) for (let x = 0; x < img.w; x++) ink += img.at(x, y);
  const y0 = lines.findIndex((l) => l.includes("|")), x0 = lines[y0].indexOf("|") * cell, stems = [];
  for (let y = y0 * row; y < (y0 + 1) * row; y++) { let s = 0; for (let x = x0; x < x0 + cell; x++) s += img.at(x, y); stems.push(s / fg); }
  const solid = stems.filter((s) => s > Math.max(...stems) * 0.3).sort((a, b) => a - b);
  return { ink: ink / fg / lines.join("").replace(/ /g, "").length, stem: solid[solid.length >> 1] };
};
const kept = async (screen, canvas, ox, oy, h) => {
  const s = await load(screen), c = await load(canvas); const from = c.w >> 2, to = c.w - (c.w >> 2); let a = 0, b = 0;
  for (let y = 0; y < h; y++) for (let x = from; x < to; x++) { a += (s.at(ox + x + 1, oy + y) - s.at(ox + x, oy + y)) ** 2; b += (c.at(x + 1, y) - c.at(x, y)) ** 2; }
  return a / b;
};`;

const browsers = [];
/** A Chrome whose screen really has this scale. `setDeviceMetricsOverride`'s
 *  does not reach `devicePixelContentBoxSize`, which xterm sizes its canvas by. */
async function openChrome(scale) {
  const profile = path.join(temporary, `chrome-${scale}`);
  const child = spawn("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", ["--headless=new", `--force-device-scale-factor=${scale}`, `--window-size=${W},${H}`, `--user-data-dir=${profile}`, "--remote-debugging-port=0", "--remote-debugging-address=127.0.0.1", "--no-first-run", "--no-default-browser-check", "--disable-background-networking", "--disable-sync", "--disable-component-update", "--disable-extensions", "about:blank"], { stdio: "ignore" });
  browsers.push(child);
  let port;
  for (let i = 0; i < 150 && !port; i++) { await delay(100); port = await readFile(path.join(profile, "DevToolsActivePort"), "utf8").then((t) => t.split("\n")[0], () => undefined); }
  const cdp = new CDP((await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === "page").webSocketDebuggerUrl);
  await cdp.call("Page.enable"); await cdp.call("Runtime.enable");
  return cdp;
}
const servers = [];
async function serve(dir) {
  const service = path.join(dir, fixture, "services.ts");
  const server = await createServer({ configFile: false, root: dir, cacheDir: path.join(temporary, `vite-${servers.length}`), logLevel: "error", optimizeDeps: { entries: [`${fixture}/index.html`] }, plugins: [react(), tailwindcss()], resolve: { alias: [{ find: /^@tauri-apps\/.*$/, replacement: service }] }, server: { host: "127.0.0.1", port: 0, hmr: false, watch: null, fs: { strict: false } }, clearScreen: false });
  await server.listen();
  servers.push(server);
  return `http://127.0.0.1:${server.httpServer.address().port}/${fixture}/`;
}
try {
  await mkdir(output, { recursive: true });
  const builds = [{ id: "after", url: await serve(root) }];
  if (baseline) {
    if (baseline !== root) await cp(path.join(root, fixture), path.join(baseline, fixture), { recursive: true });
    builds.unshift({ id: "before", url: await serve(baseline) });
  }
  const tools = await Promise.all(["reference", "webkit"].map((name) => run("swiftc", ["-O", path.join(root, `scripts/terminal-text/${name}.swift`), "-o", path.join(temporary, name)])));
  if (tools.some((t) => t.code)) throw new Error(tools.map((t) => t.stderr).join("\n"));

  const pages = { 1: await openChrome(1), 2: await openChrome(2) };
  const cdp = pages[1];

  // Warm both servers, so the first WKWebView load is not Vite's cold start.
  let lines;
  for (const { url } of builds) { await cdp.goto(`${url}?theme=pro`); await cdp.evaluate(READY); lines = await cdp.evaluate("return window.__qa.plain;"); }
  const linesFile = path.join(temporary, "lines.txt"), scriptFile = path.join(temporary, "ready.js");
  await writeFile(linesFile, lines.join("\n")); await writeFile(scriptFile, READY);

  const images = {};
  const data = async (file) => `data:image/png;base64,${(await readFile(file)).toString("base64")}`;
  for (const c of CASES) for (const scale of [1, 2]) {
    const file = path.join(temporary, `reference-${c.id}-${scale}.png`);
    const drawn = await run(path.join(temporary, "reference"), [linesFile, file, SF, "SFMono-Regular", String(c.size), String(scale), String(c.cell * scale), String(c.row * scale), "#f2f2f2", "#000000", "1"]);
    if (drawn.code) throw new Error(drawn.stderr);
    images[`reference|${c.id}|${scale}`] = await data(file);
    for (const build of builds) {
      const url = `${build.url}?theme=pro&${c.query}`;
      await pages[scale].goto(url);
      const got = { chrome: { ...JSON.parse(await pages[scale].evaluate(READY)), screen: await pages[scale].shot() } };
      const out = path.join(temporary, `${build.id}-${c.id}-${scale}`);
      const webkit = await run(path.join(temporary, "webkit"), [url, String(scale), String(W), String(H), scriptFile, `${out}.json`, `${out}.png`]);
      if (webkit.code === 0) got.webkit = { ...JSON.parse(await readFile(`${out}.json`, "utf8")), screen: await data(`${out}.png`) };
      else if (webkit.code !== 4) throw new Error(`webkit: ${webkit.stderr}`);
      else report.skipped = [...(report.skipped ?? []), `WKWebView at ${scale}x: no such screen attached`];
      for (const [engine, r] of Object.entries(got)) {
        images[`${engine}-${build.id}|${c.id}|${scale}`] = r.screen;
        report.runs.push({ engine, build: build.id, case: c.id, scale, ...r });
      }
    }
  }
  // The window moved between the two kinds of screen, both ways.
  for (const [from, to] of [[2, 1], [1, 2]]) {
    const out = path.join(temporary, `move-${from}-${to}`);
    const moved = await run(path.join(temporary, "webkit"), [`${builds[builds.length - 1].url}?theme=pro&w=620`, String(from), String(W), String(H), scriptFile, `${out}-a.json`, `${out}-a.png`, String(to), scriptFile, `${out}-b.json`, `${out}-b.png`]);
    if (moved.code === 4) continue;
    if (moved.code) throw new Error(`webkit: ${moved.stderr}`);
    const [a, b] = await Promise.all(["a", "b"].map(async (s) => JSON.parse(await readFile(`${out}-${s}.json`, "utf8"))));
    check(`moved ${from}x → ${to}x: the cell is the new screen's nearest pixel, and the shell was told once`, b.metrics.device.cellW === Math.round(b.metrics.advance * to) && b.metrics.pty.cols === b.metrics.cols && b.sizes.length === a.sizes.length + 1, { before: a.metrics.pty, after: b.metrics.pty, cell: b.metrics.device.cellW });
  }

  await cdp.goto("about:blank");
  for (const c of CASES) for (const scale of [1, 2]) {
    const ref = await cdp.evaluate(`${ANALYSE} return measure(${JSON.stringify(images[`reference|${c.id}|${scale}`])}, ${c.cell * scale}, ${c.row * scale}, 242, ${JSON.stringify(lines)});`);
    report.runs.push({ engine: "coretext", build: "reference", case: c.id, scale, cell: c.cell * scale, row: c.row * scale, ...ref });
    for (const r of report.runs.filter((x) => x.png && x.case === c.id && x.scale === scale)) {
      const { device, advance, origin } = r.metrics;
      Object.assign(r, { cell: device.cellW, row: device.cellH, tight: device.cellW / (advance * scale) - 1 },
        await cdp.evaluate(`${ANALYSE} return { ...(await measure(${JSON.stringify(r.png)}, ${device.cellW}, ${device.cellH}, 242, ${JSON.stringify(lines)})), sharp: await kept(${JSON.stringify(r.screen)}, ${JSON.stringify(r.png)}, ${Math.round(origin.x)}, ${Math.round(origin.y)}, ${device.cellH * lines.length}) };`));
      r.inkVsMac = r.ink / ref.ink; r.stemVsMac = r.stem / ref.stem;
      if (r.build !== "after") continue;
      const name = `${r.engine} ${c.id} ${scale}x`;
      check(`${name}: the cell is the nearest device pixel`, r.cell === Math.round(advance * scale), { cell: r.cell, exact: advance * scale });
      check(`${name}: the shell has the columns on screen`, r.metrics.pty.cols === r.metrics.cols, r.metrics.pty);
      check(`${name}: the screen shows the canvas pixel for pixel`, r.sharp > 0.97 && r.sharp < 1.05, r.sharp);
      // Chrome has no `ui-monospace`: it draws both cases in Menlo.
      if (c.id === "preset-11" && r.engine === "webkit") check(`${name}: a cell is Terminal.app's ${c.cell}×${c.row}pt`, r.cell === c.cell * scale && r.row === c.row * scale, { cell: r.cell, row: r.row });
    }
  }

  // Side by side as the screen shows them, every device pixel magnified alike.
  const engine = images["webkit-after|default-14|1"] || images["webkit-after|default-14|2"] ? "webkit" : "chrome";
  const shown = [["reference", "macOS, drawn by CoreText"], ...builds.map((b) => [`${engine}-${b.id}`, `Redline ${b.id}`])];
  const html = CASES.map((c) => `<h2>${c.label}</h2>` + [1, 2].map((scale) => shown.map(([key, label]) => {
    const src = images[`${key}|${c.id}|${scale}`];
    const r = report.runs.find((x) => x.case === c.id && x.scale === scale && (key === "reference" ? x.engine === "coretext" : `${x.engine}-${x.build}` === key));
    const at = r?.metrics?.origin ?? { x: 0, y: 0 };
    return src ? `<figure><figcaption>${label} · ${scale}x · cell ${r.cell}px${r.tight === undefined ? "" : ` (${(r.tight * 100).toFixed(1)}%)`} · stem ${r.stem.toFixed(2)}px</figcaption><div style="width:1240px;height:${r.row * 5 * (3 / scale)}px;overflow:hidden"><img src="${src}" style="zoom:${3 / scale};margin:-${Math.round(at.y)}px 0 0 -${Math.round(at.x)}px"></div></figure>` : "";
  }).join("")).join("")).join("");
  await cdp.call("Emulation.setDeviceMetricsOverride", { width: 1280, height: 1000, deviceScaleFactor: 1, mobile: false });
  await cdp.evaluate(`document.body.innerHTML = ${JSON.stringify(`<style>body{margin:16px;background:#222;color:#ddd;font:13px system-ui}h2{font-size:15px;margin:18px 0 6px}figure{margin:0 0 10px}figcaption{margin:0 0 3px;color:#aaa}img{display:block;image-rendering:pixelated}</style>${html}`)}; await Promise.all([...document.images].map((i) => i.decode()));`);
  const { contentSize } = await cdp.call("Page.getLayoutMetrics");
  const sheet = await cdp.call("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { x: 0, y: 0, width: contentSize.width, height: contentSize.height, scale: 1 } });
  await writeFile(path.join(output, "side-by-side.png"), Buffer.from(sheet.data, "base64"));
} catch (error) { report.errors.push(String(error?.stack ?? error)); }
finally {
  for (const child of browsers) { child.kill("SIGTERM"); await Promise.race([new Promise((resolve) => child.once("exit", resolve)), delay(3000)]); if (child.exitCode === null) child.kill("SIGKILL"); }
  await Promise.all(servers.map((s) => s.close()));
  await rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
const table = report.runs.map((r) => ({ case: r.case, scale: r.scale, engine: r.engine, build: r.build, cell: r.cell, "cell vs font": r.tight === undefined ? "" : `${(r.tight * 100).toFixed(1)}%`, row: r.row, cols: r.metrics?.cols ?? "", "ink/glyph": r.ink?.toFixed(1), "ink vs mac": r.inkVsMac?.toFixed(3) ?? "", stem: r.stem?.toFixed(2), "kept sharp": r.sharp?.toFixed(3) ?? "" })).sort((a, b) => a.case.localeCompare(b.case) || a.scale - b.scale);
report.passed = !report.errors.length && report.checks.length > 0 && report.checks.every((c) => c.passed);
for (const r of report.runs) { delete r.png; delete r.screen; }
await writeFile(path.join(output, "results.json"), `${JSON.stringify(report, null, 2)}\n`);
console.table(table);
console.log(JSON.stringify({ passed: report.passed, checks: report.checks.length, failed: report.checks.filter((c) => !c.passed), skipped: report.skipped, errors: report.errors, output }, null, 2));
if (!report.passed) process.exitCode = 1;
