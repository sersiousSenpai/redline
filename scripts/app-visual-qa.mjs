#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
//! Headless walk of the workbench: the REAL App (src/main.tsx → App.tsx)
//! booted in headless Chrome against the fake backend in
//! fixtures/app-qa/services.ts, driven through the walk's scenes with real
//! clicks and keys, and captured.
//!
//!   node scripts/app-visual-qa.mjs [--scene home,door-tab,plan,agent,agent-cli,browser,sidebar]
//!       [--theme aurora,basic,studio] [--size 1440x900,1100x720,900x640]
//!   (W6 adds: tour — the first-run tour walked card by card, each
//!   anchored step lighting its region (a wall opened first from ⌘K);
//!   tour-no-wall — the same with no wall: the terminals card is centred
//!   and the tour opens no terminal; tile — the plan beside Localhost,
//!   the one split; drafter — the door's Draft destination in place)
//!       [--out docs/app-qa] [--probes fixtures/app-qa/probes.json]
//!       [--keep-going] [--motion on] [--clock live]
//!
//! Scenes (DRIVES below), each booted fresh from the `workbench` seed:
//!   home      boot: Home's door tab, the Front Door island landed on its plate
//!   door-tab  ⌘T (the native menu's `menu-new-tab`): a second door tab
//!   plan      a plan session picked in the sidebar: its [Plan][Agent] set
//!   agent     the Agent tab: the session's conversation, Chat | CLI header
//!   agent-cli the Agent tab showing its PTY (the CLI radio)
//!   browser   the door's Browse mode with an address
//!   browser-newtab  the same, then the pane's own New tab: the new-tab page
//!   sidebar   Places (Home · Browser · Localhost, one icon row) + a project's Plans and
//!             Chats groups: at 1440×900 (the whole sidebar) and at 900×640
//!             (the narrow pose) unless --size is given
//!   chat      the companion chat from its sidebar row: the compact composer
//!             centred under the thread, pinned to the pane's bottom (D27)
//!   sidebar-click  rows open tabs in the set on screen (D29): a plan row, a
//!             chat row, the plan row again — the strip never switches
//!   split-plan-browser  (W5) ⌘D on the plan, the new door's Browser
//!             destination, the divider dragged to 40 %
//!   split-three  (W5) ⌘D then ⌘⇧D: the plan | a column of two doors, a
//!             divider dragged, ⌃⌘← back to the plan (snapshot), ⌘⌥= evens
//!   split-two-walls  (W5, `walls` seed: two walls moved out of the terminal
//!             drawer into tabs) a Terminals tab merged into another
//!             from its tab menu: two walls in the one layer; a press on
//!             the other wall makes it the one worked on
//!   merge-drop  (W5, `walls` seed) a Terminals tab dragged onto the wall's
//!             right quarter (snapshot of the lit half), let go: merged
//!   door-min  (D40) Home's door at 1100×720 with both columns open: the
//!             door at its 560 px minimum, one chip row, a one-line headline
//!   door-under-browser  (W5 fix 1) split-plan-browser, then ⌘⇧D on the
//!             page: the new door focused under it, the island on its plate
//!
//! Per scene × theme × size it writes `<scene>.png` — `-<theme>` appended
//! for a theme other than aurora, `-<w>x<h>` when more than one size runs
//! for that scene. One `report.json` holds, per run: which drive steps ran,
//! the probes from probes.json measured against the workbench spec, the
//! copy check, a WCAG contrast sweep over the whole page, console errors,
//! and every command App invoked that the fake backend has no handler for.
//! There are no reference boards for the workbench: nothing is composited.

import { CHAIN_SCENES, chainDrives } from "./chain-visual-scenes.mjs";
import { ACTIVITY_SCENES, activityDrives } from "./activity-visual-scenes.mjs";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, writeFile, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const fixture = "fixtures/app-qa";
const service = path.join(root, fixture, "services.ts");
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ── Flags ──────────────────────────────────────────────────────────────────
function flag(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0) return fallback;
  const v = process.argv[i + 1];
  return v && !v.startsWith("--") ? v : true;
}
const list = (v) => String(v).split(",").map((s) => s.trim()).filter(Boolean);
const ALL_SCENES = [...CHAIN_SCENES, ...ACTIVITY_SCENES, "home", "door-tab", "plan", "agent", "agent-cli", "browser", "browser-newtab", "sidebar", "chat", "sidebar-click", "door-recents", "tour", "tour-no-wall", "tile", "drafter", "rail-plan-discussion", "rail-plan-talk", "rail-plan-files", "rail-plan-changes", "rail-browser-talk", "rail-browser-files", "rail-browser-changes", "rail-folded", "quick-open", "file-pane", "rail-file-talk", "rail-home-talk", "plan-split-door", "split-plan-browser", "split-three", "split-two-walls", "merge-drop", "plan-detached", "door-min", "door-under-browser", "page-chat", "page-chat-tiled"];
const SCENES = list(flag("scene", ALL_SCENES.join(",")));
const THEMES = list(flag("theme", "aurora"));
const sizeFlag = flag("size", null);
const parseSize = (s) => {
  const m = /^(\d+)x(\d+)$/.exec(s);
  if (!m) throw new Error(`Bad --size ${s}: want <width>x<height>`);
  return { width: +m[1], height: +m[2] };
};
const SIZES = sizeFlag ? list(sizeFlag).map(parseSize) : [{ width: 1440, height: 900 }];
const output = path.resolve(root, flag("out", "docs/app-qa"));
const probesFile = path.resolve(root, flag("probes", `${fixture}/probes.json`));
const keepGoing = !!flag("keep-going", false);
const motion = flag("motion", "off");
const clockMode = flag("clock", "frozen");
for (const s of SCENES) if (!ALL_SCENES.includes(s)) throw new Error(`Unknown scene ${s}`);

/** Per scene: the seed (`?board=`, a scenarios.ts id or alias) and, for a
 *  scene that reads best at one size, the sizes it runs at when --size is
 *  not given. */
const SCENE = {
  ...Object.fromEntries(CHAIN_SCENES.map(scene => [scene, { board: "workbench" }])),
  ...Object.fromEntries(ACTIVITY_SCENES.map(scene => [scene, { board: "activity" }])),
  home: { board: "workbench" },
  "door-tab": { board: "workbench" },
  plan: { board: "workbench" },
  agent: { board: "workbench" },
  "agent-cli": { board: "workbench" },
  browser: { board: "workbench" },
  "browser-newtab": { board: "workbench" },
  sidebar: { board: "workbench", sizes: [{ width: 1440, height: 900 }, { width: 900, height: 640 }] },
  chat: { board: "workbench", sizes: [{ width: 1440, height: 900 }, { width: 900, height: 640 }] },
  "sidebar-click": { board: "workbench" },
  "door-recents": { board: "workbench" },
  tour: { board: "workbench" },
  "tour-no-wall": { board: "workbench" },
  tile: { board: "workbench" },
  "plan-split-door": { board: "workbench" },
  "door-min": { board: "workbench" },
  drafter: { board: "workbench" },
  "rail-plan-discussion": { board: "workbench" },
  "rail-plan-talk": { board: "workbench" },
  "rail-plan-files": { board: "workbench" },
  "rail-plan-changes": { board: "workbench" },
  "rail-browser-talk": { board: "workbench" },
  "rail-browser-files": { board: "workbench" },
  "rail-browser-changes": { board: "workbench" },
  "rail-folded": { board: "workbench" },
  "quick-open": { board: "workbench" },
  "file-pane": { board: "workbench" },
  "rail-file-talk": { board: "workbench" },
  "rail-home-talk": { board: "workbench" },
  // W5: any split tree, at the two sizes the plan names.
  "split-plan-browser": { board: "workbench", sizes: [{ width: 1440, height: 900 }, { width: 900, height: 640 }] },
  "split-three": { board: "workbench", sizes: [{ width: 1440, height: 900 }, { width: 900, height: 640 }] },
  "split-two-walls": { board: "walls", sizes: [{ width: 1440, height: 900 }, { width: 900, height: 640 }] },
  "merge-drop": { board: "walls", sizes: [{ width: 1440, height: 900 }, { width: 900, height: 640 }] },
  // D41: the detached notice as one 28 px strip under the plan header.
  "plan-detached": { board: "plan-detached", sizes: [{ width: 1440, height: 900 }, { width: 900, height: 640 }] },
  "door-under-browser": { board: "workbench", sizes: [{ width: 1440, height: 900 }] },
  // The page chat across tabs and repos: launched for one, then moved about.
  "page-chat-tiled": { board: "repos", sizes: [{ width: 1440, height: 900 }] },
  "page-chat": { board: "repos", sizes: [{ width: 1440, height: 900 }, { width: 900, height: 640 }] },
};
const sizesFor = (scene) => (sizeFlag ? SIZES : SCENE[scene].sizes ?? SIZES);

// ── Drives ─────────────────────────────────────────────────────────────────
//
// How each scene's state is reached, with real input: CDP mouse events at an
// element's centre, `Input.insertText` for typing, key events for keys, and
// `emit` for what the native menu would send (the fake's `listen` hears
// `window.__qa.emit`). A step finds its target like a probe does (`css`
// candidates, then `text` / `textStarts` scoped by `within`, then
// `.closest(up)`). Steps marked `optional` are recorded as skipped when
// their target is absent and the drive carries on.

const PLAN_ROW = "Din roadmap: next steps";
const AT_HOME = [
  { do: "waitFor", expr: "!!document.querySelector('.rl-wb-door-plate')", timeout: 15000, why: "Home's door tab is the active pane" },
  { do: "waitFor", expr: "!!document.querySelector('.rl-fd-island')", timeout: 15000, why: "the Front Door island is on the plate" },
];
const CHAT_ROW = "Review status check";
const SELECT_PLAN = [
  { do: "click", within: ".rl-sb", text: PLAN_ROW, up: "button", why: "pick the roadmap plan's sidebar row" },
  { do: "waitFor", expr: "!!document.querySelector('.rl-plan-pane h1')", timeout: 15000, why: "the Plan tab shows the plan's h1" },
];
// D29: a row opens its plan as a tab of the set on screen; the session's
// Agent tab comes along from its terminal's row under it.
const OPEN_AGENT = [
  ...SELECT_PLAN,
  { do: "click", css: [".rl-session-view-tabs button[data-tour=agent-tab]", ".rl-sb .rl-session-row .rl-sb-term-row"], why: "the roadmap's agent terminal, under its row: its Agent tab" },
  { do: "waitFor", expr: "!!document.querySelector('.rl-agent-pane .rl-convo')", timeout: 15000, why: "the session's conversation in the Agent pane" },
];
/** The tab body on screen. */
const SHOWN = ".rl-wb-tab-body:not([data-hidden])";
/** The kinds of the panes the tab on screen really shows, in reading order: a
 *  session's folded view and a zoomed-over pane stay mounted, unpainted. */
const PANES_SHOWN = `[...document.querySelectorAll("${SHOWN} .rl-wb-pane")].filter((p) => p.getBoundingClientRect().width > 0 && getComputedStyle(p).visibility === 'visible').map((p) => p.dataset.paneKind)`;
/** The document's floating controls sit over the document itself, whatever
 *  is around it: the outline over the focused plan's text (`docked`), else
 *  put away; the zoom + width pill inside the plan. */
const CONTROLS_SEATED = (docked) => `(() => {
  const box = (e) => (e && getComputedStyle(e).visibility !== 'hidden' ? e.getBoundingClientRect() : null);
  const inside = (r, b) => r.left >= b.left - 1 && r.top >= b.top - 1 && r.right <= b.right + 1 && r.bottom <= b.bottom + 1;
  const article = document.querySelector("${SHOWN} .rl-wb-pane[data-focused] .doc-article") ?? document.querySelector("${SHOWN} .doc-article");
  const text = box(article?.parentElement), header = box(article?.closest('.rl-plan-pane')?.querySelector('.rl-plan-head')), rail = box(document.querySelector('.rl-toc-rail')), pill = box(document.querySelector('.rl-doc-zoom'));
  return !!text && !!pill && inside(pill, text) && (${docked} ? !!rail && Math.abs(rail.top - header.bottom) <= 1 && inside(rail, { left: text.left, right: text.right, top: header.bottom, bottom: text.bottom }) : !rail);
})()`;
/** A split where two panes don't fit (D40) is refused, and says so. */
const REFUSED = `[...document.querySelectorAll('body *')].some((e) => e.childElementCount === 0 && /^No room for another pane here/.test(e.textContent) && e.getClientRects().length)`;
const NARROW = "window.innerWidth < 1000";
/** The strip's tab titles, in order, and which one is selected. */
const STRIP = "[...document.querySelectorAll('.rl-wb-strip [role=tab]')]";
/** The compact composer sits centred in its pane, pinned to its bottom. */
const COMPOSER_PLACED = (pane) => `(() => { const box = document.querySelector('.rl-wb-tab-body:not([data-hidden]) ${pane} [data-compact-composer]'); const host = document.querySelector('.rl-wb-tab-body:not([data-hidden]) .rl-wb-pane:has(${pane})'); if (!box || !host) return false; const b = box.getBoundingClientRect(), h = host.getBoundingClientRect(); return b.width > 0 && b.width <= 721 && Math.abs((b.left + b.right) / 2 - (h.left + h.right) / 2) <= 2 && h.bottom - b.bottom >= 8 && h.bottom - b.bottom <= 24; })()`;
// The right rail (W4): a tab of the rail, by its data attribute.
// Below 1100 px the rail is folded (D18): its edge icon opens it on the tab.
const RAIL_TAB = (tab) => [
  { do: "click", css: [`.rl-rail-tab[data-rail-tab=${tab}]`, `.rl-rail-edge-btn[data-rail-tab=${tab}]`], why: `the rail's ${tab} tab` },
  { do: "waitFor", expr: `!!document.querySelector('.rl-rail[data-rail-tab=${tab}]')`, timeout: 8000, why: `the rail shows ${tab}` },
];
const OPEN_BROWSER = [
  ...AT_HOME,
  { do: "click", css: [".rl-fd-island .rl-composer-chip[aria-label=Mode]", ".rl-composer-chip[aria-label=Mode]"], why: "open the door's mode menu" },
  { do: "click", css: [".rl-fd-island .rl-composer-chip[aria-label=Mode]", ".rl-composer-chip[aria-label=Mode]"], when: "!document.querySelector('.rl-composer-menu')", why: "a narrow door opens on the first click; the menu on the second" },
  { do: "click", within: ".rl-composer-menu", text: "Browse", up: "button", why: "pick Browse: ⏎ opens the browser" },
  { do: "click", css: [".rl-fd-island .rl-fd-input", ".rl-fd-input"], why: "put the caret in the door's box" },
  { do: "type", text: "https://example.com", why: "type an address" },
  { do: "key", key: "Enter", why: "⏎: the door tab becomes the browser" },
  { do: "waitFor", expr: "[...document.querySelectorAll('.rl-wb-strip [role=tab][aria-selected=true]')].some(t => /Browser/.test(t.textContent))", timeout: 15000, why: "the active tab is the browser" },
  ...RAIL_TAB("talk"),
];
// The page chat: ask it something, and hold it to what the header says.
const CHAT = "[data-browser-chat]";
const CHAT_HEADER = (page, repo) => ({ do: "waitFor", expr: `(() => { const h = document.querySelector('[data-browser-chat-header]'); return !!h && h.querySelector('.rb-thread-context').textContent.includes(${JSON.stringify(page)}) && h.querySelector('.rl-composer-chip').textContent === ${JSON.stringify(repo)}; })()`, timeout: 8000, why: `the header says ${page} and ${repo}` });
const ASK = (page, repo) => [
  CHAT_HEADER(page, repo),
  { do: "click", css: [`${CHAT} textarea`], why: "the caret in the page chat" },
  { do: "type", text: "Which repo are you in?", why: "the walk's question" },
  { do: "key", key: "Enter", why: "send it" },
  { do: "waitFor", expr: `[...document.querySelectorAll('${CHAT} [data-reply]:not([data-reply=live])')].at(-1)?.textContent.includes(${JSON.stringify(page.toLowerCase())}) && [...document.querySelectorAll('${CHAT} [data-reply]:not([data-reply=live])')].at(-1).textContent.includes(${JSON.stringify(repo === "No repo" ? "no repo" : `works in ${repo}`)})`, timeout: 8000, why: `it answers ${page} and ${repo}` },
];
const CHATS = "(h => ({ title: h?.querySelector('.rb-chat-name').textContent ?? '', kept: h?.querySelector('[aria-label=\"Keep on this tab\"]').getAttribute('aria-pressed') === 'true' }))(document.querySelector('[data-browser-chat-header]'))";
const TAB = (n) => [{ do: "click", css: [`.rb-tab-rail [data-tab-id]:nth-child(${n} of [data-tab-id])`], why: `tab ${n}` }];
const CLOSE_TAB = [
  { do: "click", css: [".rb-tab-rail [role=tab][aria-selected=true]"], when: "!!document.querySelector('.rb-tab-rail [role=tab]')", why: "the tab in front" },
  { do: "key", key: "Delete", when: "!!document.querySelector('.rb-tab-rail [role=tab]')", why: "close it" },
];
const NEW_PAGE = (address) => [
  { do: "click", css: [".rb-tab-rail [aria-label=\"New tab\"]"], why: "a new browser tab" },
  { do: "waitFor", expr: "!!document.querySelector('.rb-home[data-loaded]')", timeout: 15000, why: "the new-tab page" },
  { do: "click", css: ["[aria-label=\"Address, or something to find\"]"], why: "the caret in its box" },
  { do: "type", text: address, why: "an address" },
  { do: "key", key: "Enter", why: "open it" },
];
const PLAN_FILES = [
  ...SELECT_PLAN,
  ...RAIL_TAB("files"),
  { do: "waitFor", expr: "[...document.querySelectorAll('.rl-rail .rl-file-row')].some(r => r.textContent.includes('src'))", timeout: 8000, why: "the project tree" },
  { do: "click", within: ".rl-rail", text: "src", up: ".rl-file-row", why: "open src" },
  { do: "click", within: ".rl-rail", text: "jobs", up: ".rl-file-row", why: "open src/jobs" },
];
const DRIVES = {
  ...activityDrives(OPEN_AGENT),
  "rail-plan-discussion": [...SELECT_PLAN, ...RAIL_TAB("discussion"), { do: "waitFor", expr: "!!document.querySelector('.rl-rail[data-rail-tab=discussion] .rl-fb-pile')", timeout: 8000, why: "the Discussion piles" }],
  "rail-plan-talk": [...SELECT_PLAN, ...RAIL_TAB("talk")],
  "rail-plan-files": PLAN_FILES,
  "rail-plan-changes": [...SELECT_PLAN, ...RAIL_TAB("changes")],
  "rail-browser-talk": [
    ...OPEN_BROWSER,
    { do: "waitFor", expr: "(() => { const t = document.querySelector('[data-browser-chat-composer] textarea'); return !!t && t.offsetWidth > 200 && t.offsetHeight >= 18 && t.offsetHeight <= 48; })()", timeout: 5000, why: "the page chat's empty box is a line or two tall, though its column opened from nothing" },
  ],
  // A page no session opened, tiled beside a plan: the strip, the chat's chip
  // and the repo its agent is told are one.
  "page-chat-tiled": [
    ...SELECT_PLAN,
    { do: "click", css: [".rl-sb button[aria-label*=Browser]", ".rl-sb button[title*=Browser]"], why: "the browser, from Home" },
    { do: "waitFor", expr: "!!document.querySelector('.rb-chrome')", timeout: 15000, why: "the browser pane" },
    { do: "click", css: [".rl-wb-right-btn[aria-label='Tile the plan alongside']"], why: "the plan beside it" },
    { do: "waitFor", expr: `!!document.querySelector("${SHOWN} .rl-wb-pane[data-pane-kind=plan]") && !!document.querySelector("${SHOWN} .rl-wb-pane[data-pane-kind=browser]")`, timeout: 8000, why: "one tab, two panes" },
    ...RAIL_TAB("talk"),
    ...ASK("On tab 1", "din"),
    { do: "waitFor", expr: "document.querySelector('.rl-wb-repo')?.textContent === 'din'", timeout: 4000, why: "the strip says the same" },
  ],
  "page-chat": [
    ...AT_HOME,
    { do: "viewport", width: 1440, height: 900, why: "the door's menus open only wide" },
    { do: "click", css: [".rl-fd-island .rl-composer-chip[aria-label=\"Choose project\"]", ".rl-composer-chip[aria-label=\"Choose project\"]"], why: "the door's repo" },
    { do: "click", within: ".rl-composer-menu", textStarts: "dialcrown", up: "button", why: "launch for dialcrown" },
    { do: "click", css: [".rl-fd-island .rl-composer-chip[aria-label=Mode]", ".rl-composer-chip[aria-label=Mode]"], why: "the door's mode" },
    { do: "click", within: ".rl-composer-menu", text: "Agent Websearch", up: "button", why: "browse with the page chat" },
    { do: "click", css: [".rl-fd-island .rl-fd-input", ".rl-fd-input"], why: "the caret in the door's box" },
    { do: "type", text: "portable-pty resize race", why: "something to find" },
    { do: "key", key: "Enter", why: "the search opens, and its chat asks at once" },
    { do: "waitFor", expr: "!!document.querySelector('[data-browser-chat] [data-reply=live]')", timeout: 15000, why: "the reply streams" },
    { do: "snapshot", name: "1-launched", why: "a new chat, in the repo it was launched for, streaming" },
    { do: "viewport", run: true, why: "to the run's size" },
    ...RAIL_TAB("talk").map((step) => ({ ...step, when: `!document.querySelector('${CHAT} textarea')?.getClientRects().length` })),
    // The browser had its own first tab, so the search is the second.
    ...ASK("On tab 2", "dialcrown"),
    ...NEW_PAGE("https://www.rust-lang.org"),
    ...ASK("On tab 3", "dialcrown"),
    { do: "snapshot", name: "2-followed", why: "the same chat, on the third tab" },
    ...TAB(1), CHAT_HEADER("On tab 1", "dialcrown"),
    { do: "click", css: ["[aria-label=\"Keep on this tab\"]"], why: "keep it on the first tab" },
    { do: "waitFor", expr: `${CHATS}.title.startsWith("Find the best page") && ${CHATS}.kept`, timeout: 4000, why: "it stays, pinned" },
    { do: "snapshot", name: "3-kept", why: "the pin is down" },
    ...TAB(3), CHAT_HEADER("On tab 3", "dialcrown"),
    { do: "waitFor", expr: `${CHATS}.title === "New chat" && !${CHATS}.kept`, timeout: 4000, why: "a new chat follows, in the same repo" },
    { do: "click", css: ["[data-browser-chat-header] .rl-composer-chip"], why: "the new chat's repo" },
    { do: "snapshot", name: "4-repo-menu", why: "the repos to move it to, No repo among them" },
    { do: "click", within: ".rl-composer-menu", text: "din", up: "button", why: "move it" },
    ...ASK("On tab 3", "din"),
    ...TAB(1), CHAT_HEADER("On tab 1", "dialcrown"),
    ...TAB(2), CHAT_HEADER("On tab 2", "din"),
    { do: "click", css: [".rb-chat-name"], why: "the Chats list" },
    { do: "waitFor", expr: "document.querySelectorAll('[role=menu][aria-label=Chats] button').length === 3", timeout: 4000, why: "New chat, and both chats" },
    { do: "snapshot", name: "5-chats", why: "each with its repo, and the tab one is kept on" },
    { do: "click", within: "[role=menu][aria-label=Chats]", textStarts: "Find the best page", up: "button", why: "back to the kept one" },
    CHAT_HEADER("On tab 1", "dialcrown"),
    { do: "click", css: ["[aria-label=\"Keep on this tab\"]"], why: "let it follow again" },
    ...TAB(3), CHAT_HEADER("On tab 3", "dialcrown"),
    { do: "click", css: [".rb-chat-name"], why: "the Chats list" },
    { do: "click", within: "[role=menu][aria-label=Chats]", text: "New chat", up: "button", why: "a new chat" },
    { do: "waitFor", expr: `${CHATS}.title === "New chat"`, timeout: 4000, why: "it takes the other's place" },
    CHAT_HEADER("On tab 3", "dialcrown"),
    { do: "snapshot", name: "6-new", why: "an empty chat still says its page and repo" },
    ...CLOSE_TAB, ...CLOSE_TAB, ...CLOSE_TAB,
    { do: "waitFor", expr: "!!document.querySelector('[data-browser-chat-header]') || !document.querySelector('.rb-chrome')", timeout: 4000, why: "closing the last tab leaves no chat without its page" },
    { do: "snapshot", name: "7-last-closed", why: "after the last tab" },
  ],
  "rail-browser-files": [...OPEN_BROWSER, ...RAIL_TAB("files")],
  "rail-browser-changes": [...OPEN_BROWSER, ...RAIL_TAB("changes")],
  "rail-folded": [
    ...SELECT_PLAN,
    ...RAIL_TAB("discussion"),
    { do: "click", css: [".rl-app-header button[aria-label='Hide rail']"], why: "◨ in the top bar folds the rail" },
    { do: "waitFor", expr: "!!document.querySelector('.rl-rail-edge')", timeout: 8000, why: "the edge strip" },
  ],
  "quick-open": [
    ...SELECT_PLAN,
    { do: "key", key: "p", modifiers: 4, why: "⌘P: go to a file" },
    { do: "waitFor", expr: "!!document.querySelector('.rl-qo-row')", timeout: 8000, why: "the folder's files" },
    { do: "type", text: "queue", why: "type a file name" },
  ],
  "file-pane": [
    ...PLAN_FILES,
    { do: "click", within: ".rl-rail", text: "queue.ts", up: ".rl-file-row", why: "preview queue.ts" },
    { do: "waitFor", expr: "!!document.querySelector('.rl-wb-strip [role=tab][data-preview]')", timeout: 8000, why: "a preview tab" },
  ],
  // Talk is never empty: a file pane in a session hosts its plan's voice,
  // Home the Companion.
  "rail-file-talk": [
    ...PLAN_FILES,
    { do: "click", within: ".rl-rail", text: "queue.ts", up: ".rl-file-row", why: "preview queue.ts" },
    ...RAIL_TAB("talk"),
    { do: "waitFor", expr: "!!document.querySelector('[data-rail-talk]')", timeout: 8000, why: "Talk holds a conversation" },
  ],
  "rail-home-talk": [...AT_HOME, ...RAIL_TAB("talk"), { do: "waitFor", expr: "!!document.querySelector('[data-rail-talk]')", timeout: 8000, why: "Talk holds the Companion" }],
  home: AT_HOME,
  "door-tab": [
    ...AT_HOME,
    { do: "emit", event: "menu-new-tab", payload: null, why: "⌘T / File ▸ New Tab: a second door tab" },
    { do: "waitFor", expr: "document.querySelectorAll('.rl-wb-strip [role=tab]').length >= 2", timeout: 8000, why: "a second tab in the strip" },
  ],
  plan: [
    ...SELECT_PLAN,
    { do: "waitFor", expr: CONTROLS_SEATED(true), timeout: 5000, why: "the outline and the zoom pill sit over the plan's text, clear of its header and footer" },
  ],
  "plan-detached": [...SELECT_PLAN, { do: "waitFor", expr: "[...document.querySelectorAll('.rl-plan-foot button')].some((b) => b.textContent === 'Reattach' && !b.disabled) && ![...document.querySelectorAll('.rl-plan-foot button')].some((b) => /^(Send|Approve)/.test(b.textContent)) && !!document.querySelector('.rl-plan-notice')", timeout: 15000, why: "Reattach where Send and Approve were, and the reason in the strip above" }, { do: "waitFor", expr: CONTROLS_SEATED(true), timeout: 5000, why: "the outline starts beside the strip, not under it" }],
  agent: [...OPEN_AGENT, { do: "waitFor", expr: COMPOSER_PLACED(".rl-agent-pane"), timeout: 8000, why: "the compact composer, centred and pinned (D27)" }],
  "agent-cli": [
    ...OPEN_AGENT,
    { do: "click", within: ".rl-agent-head", text: "CLI", up: "[role=radio]", why: "CLI in the header's Chat | CLI segment" },
    { do: "waitFor", expr: "!!document.querySelector('.rl-agent-pane .rl-agent-cli')", timeout: 8000, why: "the pane shows its PTY" },
    { do: "waitFor", expr: "!!document.querySelector('.rl-wb-terminal-layer:not([data-offscreen]) .xterm-screen')", timeout: 8000, why: "its terminal over the pane" },
    { do: "waitFor", expr: "[...document.querySelectorAll('.rl-agent-head [role=radio]')].length === 2 && [...document.querySelectorAll('.rl-agent-head [role=radio]')].every((e) => { const r = e.getBoundingClientRect(); return e.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); })", timeout: 3000, why: "the terminal leaves the header's Chat | CLI in reach: the way back" },
  ],
  browser: [
    ...AT_HOME,
    { do: "viewport", width: 1440, height: 900, why: "the door's mode menu opens only wide" },
    { do: "click", css: [".rl-fd-island .rl-composer-chip[aria-label=Mode]", ".rl-composer-chip[aria-label=Mode]"], why: "open the door's mode menu" },
    { do: "click", css: [".rl-fd-island .rl-composer-chip[aria-label=Mode]", ".rl-composer-chip[aria-label=Mode]"], when: "!document.querySelector('.rl-composer-menu')", why: "a narrow door opens on the first click; the menu on the second" },
    { do: "click", within: ".rl-composer-menu", text: "Browse", up: "button", why: "pick Browse: ⏎ opens the browser" },
    { do: "click", css: [".rl-fd-island .rl-fd-input", ".rl-fd-input"], why: "put the caret in the door's box" },
    { do: "type", text: "https://example.com", why: "type an address" },
    { do: "key", key: "Enter", why: "⏎: the door tab becomes the browser" },
    { do: "waitFor", expr: "!!document.querySelector('.rl-wb-strip [role=tab][aria-selected=true] svg.lucide-globe') || !!document.querySelector('.rl-wb-pane [data-browser-pane], .rl-wb-pane .rl-browser, .rl-wb-pane .rl-bp')", timeout: 15000, why: "the active tab is the browser" },
    { do: "viewport", run: true, why: "back to the run's size" },
  ],
  "browser-newtab": [
    ...AT_HOME,
    { do: "viewport", width: 1440, height: 900, why: "the door's mode menu opens only wide" },
    { do: "click", css: [".rl-fd-island .rl-composer-chip[aria-label=Mode]", ".rl-composer-chip[aria-label=Mode]"], why: "open the door's mode menu" },
    { do: "click", within: ".rl-composer-menu", text: "Browse", up: "button", why: "pick Browse: ⏎ opens the browser" },
    { do: "click", css: [".rl-fd-island .rl-fd-input", ".rl-fd-input"], why: "put the caret in the door's box" },
    { do: "type", text: "https://example.com", why: "type an address" },
    { do: "key", key: "Enter", why: "⏎: the door tab becomes the browser" },
    { do: "waitFor", expr: "!!document.querySelector('.rb-tab-rail [aria-label=\"New tab\"]')", timeout: 15000, why: "the browser pane's strip" },
    { do: "viewport", run: true, why: "back to the run's size" },
    { do: "click", css: [".rb-tab-rail [aria-label=\"New tab\"]"], why: "the pane's own New tab" },
    { do: "waitFor", expr: "!!document.querySelector('.rb-home[data-loaded]')", timeout: 15000, why: "the new-tab page, its history read" },
  ],
  // The first-run tour over a session with its Agent tab (W6): every step
  // that points at a region must find it and light it.
  tour: [
    ...OPEN_AGENT,
    { do: "key", key: "k", modifiers: 4, why: "⌘K: the palette" },
    { do: "waitFor", expr: "!!document.querySelector('input[placeholder^=\"Type a command\"]')", timeout: 8000, why: "the palette's box" },
    { do: "click", css: ["input[placeholder^=\"Type a command\"]"], why: "the caret in the palette's box" },
    { do: "type", text: "Show the terminals", why: "the palette's terminals command" },
    { do: "key", key: "Enter", why: "a wall in this session, as the user asked" },
    { do: "waitFor", expr: "!!document.querySelector('.rl-terminal-drawer [data-tour=terminals-tab]')", timeout: 8000, why: "the terminal drawer is open, its header the tour's anchor" },
    { do: "emit", event: "menu-open-tutorial", payload: null, why: "Redline → Getting Started" },
    { do: "waitFor", expr: "!!document.querySelector('[data-rl-tour-step]')", timeout: 8000, why: "the tour's first card" },
    { do: "tour", shots: true, expectSteps: 12, why: "every anchored step lights its region" },
  ],
  // A first run with no wall: the terminals step is a centred card, and the
  // tour opens no terminal (no PTY spawned, the drawer still shut).
  "tour-no-wall": [
    ...OPEN_AGENT,
    { do: "eval", expr: "window.__qaPtysBefore = window.__qa.terminals().length", why: "count the terminals" },
    { do: "emit", event: "menu-open-tutorial", payload: null, why: "Redline → Getting Started" },
    { do: "waitFor", expr: "!!document.querySelector('[data-rl-tour-step]')", timeout: 8000, why: "the tour's first card" },
    { do: "tour", centred: ["terminal"], expectSteps: 12, why: "every other anchored step lights its region" },
    { do: "waitFor", expr: "window.__qa.terminals().length === window.__qaPtysBefore && !document.querySelector('[data-tour=terminals-tab]')", timeout: 3000, why: "no terminal was opened and the drawer stays shut" },
  ],
  // D24: the one split — the plan beside a surface — is the tab's own
  // layout, its divider the tile's.
  tile: [
    ...SELECT_PLAN,
    { do: "emit", event: "menu-new-tab", payload: null, why: "⌘T: a door tab in the session" },
    { do: "waitFor", expr: "!!document.querySelector('.rl-fd-island')", timeout: 8000, why: "the door's composer" },
    { do: "viewport", width: 1440, height: 900, why: "the door's mode menu opens only wide" },
    { do: "click", css: [".rl-fd-island .rl-composer-chip[aria-label=Mode]", ".rl-composer-chip[aria-label=Mode]"], why: "open the door's mode menu" },
    { do: "click", css: [".rl-fd-island .rl-composer-chip[aria-label=Mode]", ".rl-composer-chip[aria-label=Mode]"], when: "!document.querySelector('.rl-composer-menu')", why: "a narrow door opens on the first click; the menu on the second" },
    { do: "click", within: ".rl-composer-menu", text: "Open Localhost", up: "button", why: "pick Open Localhost" },
    { do: "waitFor", expr: "[...document.querySelectorAll('.rl-wb-strip [role=tab][aria-selected=true]')].some(t => /Localhost/.test(t.textContent))", timeout: 8000, why: "the door tab became Localhost" },
    { do: "viewport", run: true, why: "back to the run's size" },
    { do: "click", css: [".rl-wb-right-btn[aria-label='Tile the plan alongside']"], why: "the strip's tile: the plan beside Localhost" },
    { do: "waitFor", expr: "!!document.querySelector('.rl-wb-tab-body:not([data-hidden]) .rl-wb-split .rl-split-divider') && !!document.querySelector('.rl-wb-tab-body:not([data-hidden]) .rl-wb-pane[data-pane-kind=plan]') && !!document.querySelector('.rl-wb-tab-body:not([data-hidden]) .rl-wb-pane[data-pane-kind=servers]')", timeout: 8000, why: "the tab is the plan beside Localhost, a divider between" },
  ],
  // D40: Home's door with both columns open at 1100 × 720, where the stage
  // sits at the door's minimum (560 px): one chip row, the
  // headline on one line.
  "door-min": [
    ...AT_HOME,
    { do: "viewport", width: 1100, height: 720, why: "the stage at its floor" },
    { do: "waitFor", expr: "(() => { const p = document.querySelector('[data-rl-door-plate]'); return !!p && Math.round(p.getBoundingClientRect().width) === 560 && !!document.querySelector('.rl-frontdoor-focus[data-landed] .rl-fd-tools'); })()", timeout: 8000, why: "the door plate is 560 px and the box has landed" },
  ],
  // ⌘D on a plan: the plan's tab splits right, a door in the new half,
  // and the door's composer lands on THAT half — never over the plan.
  "plan-split-door": [
    ...SELECT_PLAN,
    { do: "click", css: [".rl-plan-pane h1"], why: "the plan pane has the focus" },
    { do: "key", key: "d", modifiers: 4, why: "⌘D: split right with a door" },
    { do: "waitFor", expr: "!!document.querySelector('.rl-wb-tab-body:not([data-hidden]) .rl-wb-split .rl-split-divider') && !!document.querySelector('.rl-wb-tab-body:not([data-hidden]) [data-rl-door-plate]')", timeout: 8000, why: "the tab is the plan beside a door" },
    { do: "waitFor", expr: "(() => { const plate = document.querySelector('[data-rl-door-plate]').getBoundingClientRect(); const box = document.querySelector('.rl-frontdoor-focus[data-landed] .rl-fd-island'); if (!box) return false; const r = box.getBoundingClientRect(); return r.left >= plate.left - 1 && r.right <= plate.right + 1; })()", timeout: 8000, why: "the door's box lands inside its own half" },
    { do: "waitFor", expr: CONTROLS_SEATED(false), timeout: 3000, why: "the zoom pill stays over the plan, not the door; no outline over text that keeps no room for it" },
  ],
  // W5: the plan beside a browser — ⌘D on the plan, the door's Browser
  // destination in the new half — then the divider dragged.
  "split-plan-browser": [
    ...SELECT_PLAN,
    { do: "viewport", width: 1440, height: 900, why: "the door's mode menu opens only wide" },
    { do: "click", css: [".rl-plan-pane h1"], why: "the plan pane has the focus" },
    { do: "key", key: "d", modifiers: 4, why: "⌘D: split right with a door" },
    { do: "waitFor", expr: `!!document.querySelector("${SHOWN} .rl-wb-pane[data-pane-kind=door]")`, timeout: 8000, why: "the door in the new half" },
    { do: "click", css: [".rl-fd-island .rl-composer-chip[aria-label=Mode]", ".rl-composer-chip[aria-label=Mode]"], why: "open the door's mode menu" },
    { do: "click", css: [".rl-fd-island .rl-composer-chip[aria-label=Mode]", ".rl-composer-chip[aria-label=Mode]"], when: "!document.querySelector('.rl-composer-menu')", why: "a narrow door opens on the first click; the menu on the second" },
    { do: "click", within: ".rl-composer-menu", text: "Browse", up: "button", why: "pick Browse: ⏎ opens the browser" },
    { do: "click", css: [".rl-fd-island .rl-fd-input", ".rl-fd-input"], why: "put the caret in the door's box" },
    { do: "type", text: "https://example.com", why: "an address" },
    { do: "key", key: "Enter", why: "⏎: the door half becomes the browser" },
    { do: "waitFor", expr: `!!document.querySelector("${SHOWN} .rl-wb-pane[data-pane-kind=plan]") && !!document.querySelector("${SHOWN} .rl-wb-pane[data-pane-kind=browser]") && document.querySelectorAll("${SHOWN} .rl-split-divider").length === 1`, timeout: 15000, why: "one tab: the plan beside the browser, a divider between" },
    { do: "viewport", run: true, why: "back to the run's size" },
    // D40: below the split's minimums (the plan's 480 + the page's 420,
    // side columns folded) the stage zooms the focused pane — the page —
    // instead of squeezing both; the split stays, its divider hidden.
    { do: "waitFor", expr: `window.innerWidth >= 1000 ? !document.querySelector("${SHOWN}[data-zoomed]") : !!document.querySelector("${SHOWN}[data-zoomed] .rl-wb-pane[data-zoomed][data-pane-kind=browser]")`, timeout: 5000, why: "split when it fits, the page zoomed when it does not" },
    { do: "press", css: `${SHOWN} .rl-split-divider`, when: `!document.querySelector("${SHOWN}[data-zoomed]")`, why: "take the divider" },
    { do: "moveTo", css: `${SHOWN} > .rl-wb-split`, fx: 0.6, fy: 0.5, when: `!document.querySelector("${SHOWN}[data-zoomed]")`, why: "drag it toward 60 %" },
    { do: "release", css: `${SHOWN} > .rl-wb-split`, fx: 0.6, fy: 0.5, when: `!document.querySelector("${SHOWN}[data-zoomed]")`, why: "let go: the weights land" },
    // The plan keeps 480 px and the page 420: the drag moves toward 60 % and
    // stops no later than a minimum.
    { do: "waitFor", expr: `(() => { if (document.querySelector("${SHOWN}[data-zoomed]")) return true; const c = document.querySelector("${SHOWN} > .rl-wb-split > .rl-wb-split-cell"); const g = c ? Number(c.style.flexGrow) : NaN; return g >= 0.499 && g <= 0.63; })()`, timeout: 5000, why: "the plan's share moved toward 60 %, stopping at a minimum" },
    { do: "waitFor", when: `!document.querySelector("${SHOWN}[data-zoomed]")`, expr: CONTROLS_SEATED(false), timeout: 3000, why: "the zoom pill stays, over the plan and not the page" },
  ],
  // W5: three panes and a direction change — ⌘D, then ⌘⇧D in the new
  // door — a divider dragged, then ⌃⌘← back to the plan and ⌘⌥= evens all.
  // Counted by what shows: the plan's tab also holds its Agent view, folded.
  // At 900 px a split has no room (D40): it is refused, and says so; made
  // wide and then narrowed, the focused pane has the stage to itself.
  "split-three": [
    ...SELECT_PLAN,
    { do: "click", css: [".rl-plan-pane h1"], why: "the plan pane has the focus" },
    { do: "key", key: "d", modifiers: 4, when: NARROW, why: "⌘D where there is no room" },
    { do: "waitFor", when: NARROW, expr: `${REFUSED} && ${PANES_SHOWN}.join() === 'plan'`, timeout: 5000, why: "refused with its reason; the plan stays alone" },
    { do: "snapshot", name: "refused", when: NARROW, why: "the refusal" },
    { do: "viewport", width: 1440, height: 900, why: "room for three" },
    { do: "key", key: "d", modifiers: 4, why: "⌘D: split right with a door" },
    { do: "waitFor", expr: `!!document.querySelector("${SHOWN} .rl-wb-pane[data-pane-kind=door][data-focused]")`, timeout: 8000, why: "the new door has the focus" },
    { do: "key", key: "d", modifiers: 12, why: "⌘⇧D: split the door down with another" },
    { do: "waitFor", expr: `${PANES_SHOWN}.join() === 'plan,door,door' && document.querySelectorAll("${SHOWN} .rl-split-divider").length === 2 && !!document.querySelector("${SHOWN} .rl-wb-split .rl-wb-split.flex-col")`, timeout: 8000, why: "three panes: the plan | a column of two doors" },
    { do: "press", css: `${SHOWN} > .rl-wb-split > .rl-split-divider`, why: "take the plan's divider" },
    { do: "moveTo", css: `${SHOWN} > .rl-wb-split`, fx: 0.62, fy: 0.5, why: "drag it right" },
    { do: "release", css: `${SHOWN} > .rl-wb-split`, fx: 0.62, fy: 0.5, why: "let go" },
    { do: "key", key: "ArrowLeft", modifiers: 6, why: "⌃⌘←: the pane to the left on screen" },
    { do: "waitFor", expr: `!!document.querySelector("${SHOWN} .rl-wb-pane[data-pane-kind=plan][data-focused]")`, timeout: 5000, why: "the plan has the focus" },
    { do: "snapshot", name: "dragged", why: "the dragged tree" },
    { do: "key", key: "Equal", modifiers: 5, why: "⌘⌥=: even out the splits" },
    { do: "waitFor", expr: `(() => { const c = document.querySelector("${SHOWN} > .rl-wb-split > .rl-wb-split-cell"); return !!c && Math.abs(Number(c.style.flexGrow) - 0.5) < 0.001; })()`, timeout: 5000, why: "the shares are even again" },
    { do: "viewport", run: true, why: "back to the run's size" },
    { do: "waitFor", expr: `window.innerWidth >= 1000 ? ${PANES_SHOWN}.join() === 'plan,door,door' : ${PANES_SHOWN}.join() === 'plan'`, timeout: 5000, why: "all three where they fit, else the focused plan alone" },
  ],
  // W5: two walls side by side — the second Terminals tab merged into the
  // first from its tab menu (the keyboard's merge) — both walls live in the
  // one layer; a press on the other wall makes it the one worked on.
  "split-two-walls": [
    ...AT_HOME,
    { do: "click", within: ".rl-wb-strip", css: [".rl-wb-strip [role=tab][data-tab-id=tab-dev]"], why: "the first Terminals tab" },
    { do: "waitFor", expr: "!!document.querySelector('.rl-wb-terminal-layer:not([data-offscreen]) .rl-tile-wrap')", timeout: 15000, why: "its wall on screen" },
    { do: "rightClick", css: [".rl-wb-strip [role=tab][data-tab-id=tab-test]"], why: "the second Terminals tab's menu" },
    { do: "click", within: ".rl-row-menu", text: "Merge into ⟵", up: "button", why: "Merge into ⟵: beside the first wall" },
    // Two walls need 960 px: refused at 900, then merged once there is room.
    { do: "waitFor", when: NARROW, expr: `${REFUSED} && document.querySelectorAll('.rl-wb-strip [role=tab]').length === 3`, timeout: 5000, why: "refused with its reason; both tabs stay" },
    { do: "snapshot", name: "refused", when: NARROW, why: "the refusal" },
    { do: "viewport", width: 1440, height: 900, when: NARROW, why: "room for two" },
    { do: "rightClick", css: [".rl-wb-strip [role=tab][data-tab-id=tab-test]"], when: `${PANES_SHOWN}.length === 1`, why: "the menu again" },
    { do: "click", within: ".rl-row-menu", text: "Merge into ⟵", up: "button", when: "!!document.querySelector('.rl-row-menu')", why: "Merge into ⟵" },
    { do: "waitFor", expr: `document.querySelectorAll("${SHOWN} .rl-wb-pane[data-pane-kind=terminals]").length === 2 && !!document.querySelector('.rl-wb-terminal-layer[data-walls]')`, timeout: 8000, why: "one tab of two walls, the one layer spanning both" },
    { do: "waitFor", expr: "[...document.querySelectorAll('.rl-wb-terminal-layer .rl-tile-wrap')].filter((w) => w.style.display !== 'none').length === 2", timeout: 8000, why: "both walls' terminals show" },
    { do: "click", css: [".rl-wb-terminal-layer [data-peer-wall] .xterm-screen", ".rl-wb-terminal-layer [data-peer-wall]"], why: "a press on the other wall's terminal" },
    { do: "waitFor", expr: `!!document.querySelector("${SHOWN} .rl-wb-pane[data-pane-kind=terminals][data-pane-id=wall-dev][data-focused]") && !document.querySelector('.rl-wb-terminal-layer [data-peer-wall=wall-dev]')`, timeout: 8000, why: "that wall is the focused one, the other its peer" },
    { do: "viewport", run: true, why: "back to the run's size" },
    { do: "waitFor", expr: `window.innerWidth >= 1000 ? ${PANES_SHOWN}.length === 2 : ${PANES_SHOWN}.length === 1 && !!document.querySelector("${SHOWN} .rl-wb-pane[data-pane-id=wall-dev][data-focused]")`, timeout: 5000, why: "both where they fit, else the focused wall alone" },
  ],
  // W5: merge by drag — a Terminals tab dragged down out of the strip onto
  // the right quarter of the wall on screen lights the half it will take;
  // let go, it merges.
  "merge-drop": [
    ...AT_HOME,
    { do: "click", css: [".rl-wb-strip [role=tab][data-tab-id=tab-dev]"], why: "the first Terminals tab" },
    { do: "waitFor", expr: "!!document.querySelector('.rl-wb-terminal-layer:not([data-offscreen]) .rl-tile-wrap')", timeout: 15000, why: "its wall on screen" },
    { do: "press", css: ".rl-wb-strip [role=tab][data-tab-id=tab-test]", why: "take the second Terminals tab" },
    { do: "moveTo", css: `${SHOWN} .rl-wb-pane[data-pane-id=wall-dev]`, fx: 0.9, fy: 0.5, why: "down over the wall's right quarter" },
    { do: "waitFor", expr: "document.querySelector('.rl-wb-drop-zone')?.dataset.dropEdge === 'right'", timeout: 5000, why: "the right half is lit" },
    { do: "snapshot", name: "hover", why: "the drop zone over the wall" },
    { do: "release", css: `${SHOWN} .rl-wb-pane[data-pane-id=wall-dev]`, fx: 0.9, fy: 0.5, why: "let go: merged" },
    { do: "waitFor", when: NARROW, expr: `${REFUSED} && !document.querySelector('.rl-wb-drop-zone') && document.querySelectorAll('.rl-wb-strip [role=tab]').length === 3`, timeout: 5000, why: "no room at 900: refused with its reason; both tabs stay" },
    { do: "snapshot", name: "refused", when: NARROW, why: "the refusal" },
    { do: "viewport", width: 1440, height: 900, when: NARROW, why: "room for two" },
    { do: "press", css: ".rl-wb-strip [role=tab][data-tab-id=tab-test]", when: `${PANES_SHOWN}.length === 1`, why: "take the tab again" },
    { do: "moveTo", css: `${SHOWN} .rl-wb-pane[data-pane-id=wall-dev]`, fx: 0.9, fy: 0.5, when: `${PANES_SHOWN}.length === 1`, why: "over the right quarter" },
    { do: "release", css: `${SHOWN} .rl-wb-pane[data-pane-id=wall-dev]`, fx: 0.9, fy: 0.5, when: `${PANES_SHOWN}.length === 1`, why: "let go: merged" },
    { do: "waitFor", expr: `!document.querySelector('.rl-wb-drop-zone') && document.querySelectorAll("${SHOWN} .rl-wb-pane[data-pane-kind=terminals]").length === 2 && document.querySelectorAll('.rl-wb-strip [role=tab]').length === 2`, timeout: 8000, why: "one tab of two walls; the dragged tab left the strip" },
  ],
  drafter: [
    ...AT_HOME,
    { do: "viewport", width: 1440, height: 900, why: "the door's mode menu opens only wide" },
    { do: "click", css: [".rl-fd-island .rl-composer-chip[aria-label=Mode]", ".rl-composer-chip[aria-label=Mode]"], why: "open the door's mode menu" },
    { do: "click", css: [".rl-fd-island .rl-composer-chip[aria-label=Mode]", ".rl-composer-chip[aria-label=Mode]"], when: "!document.querySelector('.rl-composer-menu')", why: "a narrow door opens on the first click; the menu on the second" },
    { do: "click", within: ".rl-composer-menu", text: "Draft Prompt", up: "button", why: "pick Draft Prompt" },
    { do: "click", css: [".rl-fd-island .rl-fd-input", ".rl-fd-input"], why: "put the caret in the door's box" },
    { do: "type", text: "A brief for the durable jobs queue", why: "a sentence" },
    { do: "key", key: "Enter", why: "⏎: the door tab becomes the drafter" },
    { do: "waitFor", expr: "!!document.querySelector('.rl-wb-tab-body:not([data-hidden]) .rl-wb-pane[data-pane-kind=drafter] .ProseMirror')", timeout: 20000, why: "the drafter's editor in its pane" },
    { do: "waitFor", expr: "/A brief for the durable jobs queue/.test(document.querySelector('.rl-wb-tab-body:not([data-hidden]) .rl-wb-pane[data-pane-kind=drafter] .ProseMirror')?.textContent ?? '') && [...document.querySelectorAll('.rl-wb-strip [role=tab]')].filter((t) => t.getAttribute('aria-selected') === 'true').every((t) => /Draft/.test(t.textContent)) && !document.querySelector('.rl-wb-tab-body:not([data-hidden]) .rl-wb-pane[data-pane-kind=door]')", timeout: 20000, why: "the door converted in place: its tab is the Draft, and the sentence it sent is the document" },
    { do: "viewport", run: true, why: "back to the run's size" },
  ],
  sidebar: [
    ...AT_HOME,
    { do: "waitFor", expr: "!!document.querySelector('.rl-sb .rl-sb-places') && !!document.querySelector('.rl-sb .rl-sb-section .rl-sb-label')", timeout: 8000, why: "the Places and a project section" },
    { do: "waitFor", expr: "[...document.querySelectorAll('.rl-sb .rl-sb-place-row > .rl-sb-place')].map(b => b.dataset.place ?? b.getAttribute('aria-label')).join() === 'home,browser,servers,Hide sidebar'", timeout: 8000, why: "the Places are Home · Browser · Localhost (D30), one row of icons (D39), Hide sidebar at its end" },
    { do: "waitFor", expr: "!document.querySelector('.rl-sb .rl-sb-dots')", timeout: 3000, why: "no row at rest wears a ⋯ (D37)" },
    { do: "hover", within: ".rl-sb", text: PLAN_ROW, up: "button", why: "the pointer on the roadmap plan's row" },
    { do: "waitFor", expr: "document.querySelectorAll('.rl-sb .rl-sb-dots').length === 1 && !!document.querySelector('.rl-sb .rl-session-row > .rl-sb-dots')", timeout: 3000, why: "its ⋯ alone is out, at the row's far edge (D37)" },
    { do: "snapshot", name: "hover", why: "a hovered plan row: the chip, then its ⋯" },
    { do: "rightClick", within: ".rl-sb", text: CHAT_ROW, up: "button", why: "right-click the chat's row" },
    { do: "waitFor", expr: "[...document.querySelectorAll('.rl-row-menu .rl-row-menu-label')].map(l => l.textContent).join() === 'Open chat,Rename,Archive,Delete chat'", timeout: 3000, why: "the row's menu at the pointer, its items unchanged" },
    { do: "snapshot", name: "menu", why: "the chat row's menu from a right-click" },
    { do: "key", key: "Escape", why: "close the menu" },
    { do: "hover", css: [".rl-sb-part-label"], why: "the pointer off the rows" },
    { do: "eval", expr: "document.activeElement?.blur()", why: "focus off the rows" },
    { do: "waitFor", expr: "!document.querySelector('.rl-sb .rl-sb-dots, .rl-row-menu')", timeout: 3000, why: "at rest again: no ⋯ on any row" },
// Plans and chats share one list, newest first, or grouped by repo.
    { do: "waitFor", expr: "[...document.querySelectorAll('.rl-sb .rl-sb-section')].map(p => p.dataset.kind).join() === 'recent' && document.querySelectorAll('.rl-sb-section[data-kind=recent] li.rl-session-row').length === 3 && document.querySelectorAll('.rl-sb-section[data-kind=recent] li[data-kind=chat]').length === 1 && document.querySelector('.rl-sb-part-label').textContent === 'Sessions'", timeout: 8000, why: "Recent: the three plans and the chat in one list" },
    { do: "eval", expr: "(() => { const s = document.querySelector('.rl-sb select[aria-label=\"Organize sessions\"]'); s.value = 'repo'; s.dispatchEvent(new Event('change', { bubbles: true })); })()", why: "By repo" },
    { do: "waitFor", expr: "document.querySelector('.rl-sb-part-label').textContent === 'Repositories' && [...document.querySelectorAll('.rl-sb .rl-sb-section[data-kind=project] .rl-sb-proj-name')].map(e => e.textContent).join() === 'din' && document.querySelectorAll('.rl-sb-section[data-kind=project] li.rl-session-row').length === 3 && document.querySelectorAll('.rl-sb-section[data-kind=project] li[data-kind=chat]').length === 1", timeout: 3000, why: "one repo, din, over the same four rows" },
    { do: "snapshot", name: "by-repo", why: "the same sessions grouped by repo" },
    { do: "eval", expr: "(() => { const s = document.querySelector('.rl-sb select[aria-label=\"Organize sessions\"]'); s.value = 'recent'; s.dispatchEvent(new Event('change', { bubbles: true })); })()", why: "back to Recent" },
  ],
  chat: [
    ...AT_HOME,
    { do: "click", within: ".rl-sb", text: CHAT_ROW, up: "button", why: "the chat's sidebar row" },
    { do: "waitFor", expr: "!!document.querySelector('.rl-wb-tab-body:not([data-hidden]) [data-chat-room] [data-chat-composer] textarea')", timeout: 15000, why: "the chat pane, its native composer" },
    { do: "waitFor", expr: "(() => { const c=document.querySelector('[data-chat-room] [data-chat-composer]'), h=document.querySelector('[data-chat-room]'); if (!c || !h) return false; const r=c.getBoundingClientRect(), b=h.getBoundingClientRect(); return r.width > 0 && r.width <= 721 && Math.abs((r.left + r.right) / 2 - (b.left + b.right) / 2) <= 2 && b.bottom - r.bottom >= 8 && b.bottom - r.bottom <= 24; })()", timeout: 8000, why: "Home's box, centred in the pane at the design's measure, at its bottom" },
    { do: "waitFor", expr: "[...document.querySelectorAll('[data-chat-room] [data-chat-composer] button')].filter(b => b.getClientRects().length).map(b => b.dataset.chip ?? b.title.replace(/ \\(.*/, '')).length === 5", timeout: 3000, why: "its five controls: +, the mode, the model, the mic, Send" },
    { do: "waitFor", expr: "!document.querySelector('.rl-monochat-notch, .rl-monochat-float, footer.rl-app-footer')", timeout: 3000, why: "no pill (D27), and no bar under the columns" },
  ],
  // The door's recents jump back as tabs of the set on screen (D29), as
  // the sidebar's rows do: a chat chip, then a plan chip.
  "door-recents": [
    ...AT_HOME,
    { do: "eval", expr: `window.__qaTabsBefore = ${STRIP}.length`, why: "count Home's tabs" },
    { do: "click", css: [".rl-fd-recents .rl-fd-recent-row[data-kind=chat] button"], why: "the door's CHATS chip" },
    { do: "waitFor", expr: "!!document.querySelector('.rl-wb-tab-body:not([data-hidden]) [data-chat-room]')", timeout: 15000, why: "the chat's room is the pane on screen" },
    { do: "waitFor", expr: `document.querySelector('.rl-wb-stage').dataset.wbKey === 'home' && ${STRIP}.length === window.__qaTabsBefore + 1 && ${STRIP}.some(t => t.getAttribute('aria-selected') === 'true' && /Chat/.test(t.textContent))`, timeout: 3000, why: "a chat tab of Home's strip, in front (Home's own door stays)" },
    { do: "emit", event: "menu-new-tab", payload: null, why: "a fresh door tab, as the native menu sends ⌘T" },
    { do: "waitFor", expr: "!!document.querySelector('.rl-fd-recents:not(.is-hidden) .rl-fd-recent-row[data-kind=plan] button') && !document.querySelector('.rl-wb-tab-body:not([data-hidden]) [data-chat-room]')", timeout: 15000, why: "a door with its recents, the chat behind it" },
    { do: "click", css: [".rl-fd-recents:not(.is-hidden) .rl-fd-recent-row[data-kind=plan] button"], why: "the door's PLANS chip" },
    { do: "waitFor", expr: `document.querySelector('.rl-wb-stage').dataset.wbKey === 'home' && !!document.querySelector('.rl-wb-tab-body:not([data-hidden]) .rl-plan-pane h1')`, timeout: 15000, why: "the plan as a tab of Home's strip, on screen" },
    { do: "waitFor", expr: `${STRIP}.length === window.__qaTabsBefore + 2`, timeout: 3000, why: "the untouched ⌘T door it was picked from stepped aside" },
  ],
  "sidebar-click": [
    ...AT_HOME,
    { do: "eval", expr: `window.__qaTabsBefore = ${STRIP}.length`, why: "count Home's tabs" },
    { do: "click", within: ".rl-sb", text: PLAN_ROW, up: "button", why: "the roadmap's row" },
    { do: "waitFor", expr: `document.querySelector('.rl-wb-stage').dataset.wbKey === 'home' && ${STRIP}.length === window.__qaTabsBefore + 1 && ${STRIP}.some(t => t.getAttribute('aria-selected') === 'true' && /Din roadmap/.test(t.title))`, timeout: 15000, why: "a Plan tab in Home's strip, in front; the strip did not switch" },
    { do: "click", within: ".rl-sb", text: CHAT_ROW, up: "button", why: "the chat's row" },
    { do: "waitFor", expr: `document.querySelector('.rl-wb-stage').dataset.wbKey === 'home' && ${STRIP}.length === window.__qaTabsBefore + 2`, timeout: 15000, why: "its chat tab beside the plan, still Home" },
    { do: "click", within: ".rl-sb", text: PLAN_ROW, up: "button", why: "the roadmap's row again" },
    { do: "waitFor", expr: `${STRIP}.length === window.__qaTabsBefore + 2 && ${STRIP}.some(t => t.getAttribute('aria-selected') === 'true' && /Din roadmap/.test(t.title))`, timeout: 8000, why: "its tab comes forward: no second Plan tab" },
  ],
};
Object.assign(DRIVES, chainDrives(DRIVES.drafter, SELECT_PLAN, CONTROLS_SEATED));

// W5 fix 1: a door split down under the page (⌘⇧D with the page focused)
// is FOCUSED and has the island — the composer on its plate — though the
// tab's surface is the browser's; it was an empty plate.
DRIVES["door-under-browser"] = [
  ...DRIVES["split-plan-browser"],
  { do: "click", css: [`${SHOWN} .rl-wb-pane[data-pane-kind=browser]`], why: "the page has the focus" },
  { do: "key", key: "d", modifiers: 12, why: "⌘⇧D: split the page down with a door" },
  { do: "waitFor", expr: `!!document.querySelector("${SHOWN} .rl-wb-pane[data-pane-kind=door][data-focused] [data-rl-door-plate]") && !!document.querySelector(".rl-frontdoor-focus[data-landed]")`, timeout: 8000, why: "the new door is focused and the island landed on its plate" },
];

const temporary = await mkdtemp(path.join(tmpdir(), "redline-app-qa-"));
const report = {
  startedAt: new Date().toISOString(),
  fixture,
  scenes: SCENES,
  themes: THEMES,
  sizes: SIZES.map((s) => `${s.width}x${s.height}`),
  runs: [],
  errors: [],
  appWarnings: [],
  limitations: [
    "Headless Chrome (Blink), not WKWebView: fonts resolve through Chrome's stacks, and native chrome (traffic lights, vibrancy) is absent.",
    "Every Tauri command is answered by fixtures/app-qa/services.ts; no Rust, database, PTY or agent runs. The browser surface's native webview is faked, so its pane is a placeholder.",
    "Animations and transitions are collapsed to 1ms and the page clock is frozen at the scenario's time unless --motion on / --clock live.",
    "No reference boards exist for the workbench: captures are not composited against a design.",
  ],
};
let server, chrome, cdp;
let run = null; // the run being captured; console errors land in it

class CDP {
  constructor(url) {
    this.id = 0;
    this.pending = new Map();
    this.ws = new WebSocket(url);
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener("open", resolve, { once: true });
      this.ws.addEventListener("error", reject, { once: true });
    });
    this.ws.addEventListener("message", (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id) {
        const p = this.pending.get(msg.id);
        if (!p) return;
        clearTimeout(p.timeout);
        this.pending.delete(msg.id);
        msg.error ? p.reject(new Error(JSON.stringify(msg.error))) : p.resolve(msg.result);
      } else if (msg.method === "Runtime.exceptionThrown") {
        const d = msg.params.exceptionDetails;
        note(d.exception?.description ?? d.text);
      } else if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error") {
        note(msg.params.args.map((a) => a.value ?? a.description ?? a.type).join(" "));
      } else if (msg.method === "Log.entryAdded" && msg.params.entry.level === "error") {
        note(`[${msg.params.entry.source}] ${msg.params.entry.text}`);
      }
    });
  }
  async call(method, params = {}) {
    await this.ready;
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout: ${method}`));
      }, 60000);
      this.pending.set(id, { resolve, reject, timeout });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async evaluate(expression) {
    const result = await this.call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  }
  close() {
    this.ws.close();
  }
}

/** A console error, sorted into the run's errors or its App warnings. */
function note(text) {
  const t = String(text).slice(0, 2000);
  if (isAppWarning(t)) return void (run ? run.appWarnings : report.appWarnings).push(t);
  if (!run) return void report.errors.push(t);
  run.consoleErrors.push(t);
}

/** React's dev-only DOM-nesting / key warnings are the App's own (the
 *  shipped dev build logs them too), kept apart from errors a missing mock
 *  or a broken render causes. */
function isAppWarning(t) {
  // xterm 5's Viewport schedules a scroll sync on a timer at open; a
  // terminal disposed before it fires (StrictMode's dev double-mount, a
  // placeholder tab swapped for the real one) throws reading `dimensions`.
  // Upstream and dev-only, so it is the App's warning, not a fixture gap.
  return /cannot be a descendant of|cannot contain a nested|Each child in a list should have a unique "key"|validateDOMNesting|Viewport\.syncScrollArea/.test(t);
}

async function settle(ms = 120) {
  await cdp.evaluate("new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))");
  await delay(ms);
}

/** Until `expression` is truthy, or `timeout` ms. */
async function waitFor(expression, timeout = 15000, interval = 100) {
  const end = Date.now() + timeout;
  for (;;) {
    let value;
    try {
      value = await cdp.evaluate(expression);
    } catch {
      value = null;
    }
    if (value) return value;
    if (Date.now() > end) return null;
    await delay(interval);
  }
}

/** Quiet = no new invoke for `quiet` ms, fonts loaded, two frames painted. */
async function quiesce(quiet = 600, timeout = 10000) {
  const end = Date.now() + timeout;
  let last = -1;
  let since = Date.now();
  while (Date.now() < end) {
    const n = await cdp.evaluate("window.__qa ? window.__qa.calls().length : -1");
    if (n !== last) {
      last = n;
      since = Date.now();
    } else if (Date.now() - since >= quiet) break;
    await delay(100);
  }
  await cdp.evaluate("document.fonts ? document.fonts.ready.then(() => true) : true");
  await settle();
}

// ── In-page tools ──────────────────────────────────────────────────────────
//
// Installed once per page load. `find` is the shared finder for probes and
// drive steps; `measure` reads geometry and the computed type/colour a spec
// cell names; `sweep` is the contrast sweep from monochat-visual-qa.mjs,
// widened to the whole page and to icon-only controls (3:1).

function pageTools() {
  const visible = (el) => {
    if (!el || !el.isConnected) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    if (r.bottom < 0 || r.right < 0 || r.top > innerHeight || r.left > innerWidth) return false;
    const s = getComputedStyle(el);
    return s.visibility === "visible" && s.display !== "none" && !el.closest("[hidden], [aria-hidden=true], [inert]");
  };
  const norm = (s) => s.replace(/\s+/g, " ").trim();
  /** Visible elements under `scope` whose whole text is `text` (or starts
   *  with it), smallest first: the first is the tightest box around the
   *  words. */
  const byText = (text, starts, scope) => {
    const want = norm(text);
    const hits = [];
    for (const el of (scope ?? document.body).querySelectorAll("*")) {
      if (/^(SCRIPT|STYLE|SVG|PATH|TEMPLATE)$/i.test(el.tagName)) continue;
      const t = norm(el.textContent || "");
      if (!(starts ? t.startsWith(want) : t === want) || !visible(el)) continue;
      const r = el.getBoundingClientRect();
      hits.push({ el, area: r.width * r.height });
    }
    return hits.sort((a, b) => a.area - b.area).map((h) => h.el);
  };
  const find = (spec) => {
    for (const css of [].concat(spec.css ?? [])) {
      let all = [];
      try {
        all = [...document.querySelectorAll(css)];
      } catch {
        continue;
      }
      const hit = all.find(visible);
      if (hit) return { el: hit, via: `css ${css}` };
    }
    const text = spec.text ?? spec.textStarts;
    if (text) {
      // `within` scopes the text search to one region (the sidebar's row,
      // not the plan's h1 or a door recent with the same title).
      let scope = null;
      if (spec.within) {
        scope = [...document.querySelectorAll(spec.within)].find(visible) ?? null;
        if (!scope) return null;
      }
      const hits = byText(text, !!spec.textStarts, scope);
      // With `up`, the words that sit inside such an element win; without
      // one, or when none does, the tightest match.
      const inside = spec.up ? hits.map((el) => el.closest(spec.up)).find(Boolean) : null;
      const el = inside ?? hits[0];
      if (el) return { el, via: `${spec.textStarts ? "textStarts" : "text"} ${JSON.stringify(text)}${spec.within ? ` in ${spec.within}` : ""}${spec.up ? ` ↑${spec.up}${inside ? "" : " (no match; tightest text)"}` : ""}` };
    }
    return null;
  };
  // Colours are read back through a 1px canvas: Chrome serializes a
  // `color-mix()` token as `oklab(…)` / `color(srgb …)`, and the canvas both
  // parses every CSS colour space and composites layers exactly as the page
  // does (sRGB, source-over), so a stack of translucent fills reads as the
  // colour the eye gets.
  const probeEl = document.createElement("i");
  probeEl.style.cssText = "position:absolute;width:0;height:0;overflow:hidden";
  document.body.append(probeEl);
  const pixel = document.createElement("canvas");
  pixel.width = pixel.height = 1;
  const ink = pixel.getContext("2d", { willReadFrequently: true });
  /** A colour expression (tokens allowed) as the computed string. */
  const resolve = (css) => {
    probeEl.style.color = "";
    probeEl.style.color = css;
    return getComputedStyle(probeEl).color;
  };
  /** Paint `layers` bottom-up on an empty pixel; [r, g, b, a(0–1)]. */
  const paint = (...layers) => {
    ink.clearRect(0, 0, 1, 1);
    for (const c of layers) {
      ink.fillStyle = "rgba(0,0,0,0)";
      ink.fillStyle = c;
      ink.fillRect(0, 0, 1, 1);
    }
    const d = ink.getImageData(0, 0, 1, 1).data;
    return [d[0], d[1], d[2], d[3] / 255];
  };
  const fmt = (c) => `rgba(${c.slice(0, 3).join(",")},${+c[3].toFixed(3)})`;
  /** Same colour: the same serialization, or the same pixels over black and
   *  over white (which pins the alpha too). */
  const sameColour = (a, b) => {
    if (a === b) return true;
    const near = (x, y) => x.every((v, i) => Math.abs(v - y[i]) <= (i === 3 ? 0.02 : 2));
    return near(paint("#000", a), paint("#000", b)) && near(paint("#fff", a), paint("#fff", b));
  };
  const px = (v) => (v === "normal" ? null : parseFloat(v));
  const measure = (el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return {
      tag: el.tagName.toLowerCase(),
      cls: typeof el.className === "string" ? el.className.slice(0, 120) : "",
      text: norm(el.textContent || "").slice(0, 80),
      x: +r.x.toFixed(1), y: +r.y.toFixed(1), width: +r.width.toFixed(1), height: +r.height.toFixed(1),
      fontSize: px(s.fontSize), fontWeight: Number(s.fontWeight), lineHeight: px(s.lineHeight), letterSpacing: px(s.letterSpacing),
      fontFamily: s.fontFamily,
      borderRadius: px(s.borderTopLeftRadius),
      paddingTop: px(s.paddingTop), paddingRight: px(s.paddingRight), paddingBottom: px(s.paddingBottom), paddingLeft: px(s.paddingLeft),
      gap: px(s.columnGap),
      color: s.color, backgroundColor: s.backgroundColor,
      borderTopColor: s.borderTopColor, borderBottomColor: s.borderBottomColor, borderTopWidth: px(s.borderTopWidth),
      boxShadow: s.boxShadow === "none" ? null : s.boxShadow.slice(0, 160),
    };
  };
  const check = (spec) => {
    const hit = find(spec);
    if (!hit) return { name: spec.name, found: false, pass: false, failures: ["not found"] };
    const m = measure(hit.el);
    const failures = [];
    for (const [key, want] of Object.entries(spec.expect ?? {})) {
      if (key === "fontFamily~") {
        if (!m.fontFamily.toLowerCase().includes(String(want).toLowerCase())) failures.push(`fontFamily ${m.fontFamily} lacks ${want}`);
        continue;
      }
      if (key === "maxWidth") {
        if (!(m.width <= want + 1)) failures.push(`width ${m.width} > max ${want}`);
        continue;
      }
      if (key === "minWidth") {
        if (!(m.width >= want - 1)) failures.push(`width ${m.width} < min ${want}`);
        continue;
      }
      const got = m[key];
      const tol = key === "fontWeight" ? 0 : 1;
      if (typeof got !== "number" || Math.abs(got - want) > tol) failures.push(`${key} ${got} ≠ ${want}`);
    }
    const tokens = {};
    for (const [prop, token] of Object.entries(spec.tokens ?? {})) {
      // The token's own value off :root (the theme writes concrete colours
      // there). Resolving `var(token)` through the probe element read every
      // token as the inherited ink, so only a value that is itself a
      // reference goes through it.
      const raw = getComputedStyle(document.documentElement).getPropertyValue(token).trim();
      const defined = raw !== "";
      const want = raw.includes("var(") ? resolve(`var(${token})`) : raw;
      const got = getComputedStyle(hit.el)[prop];
      tokens[prop] = { token, want: fmt(paint(want)), got: fmt(paint(got)) };
      if (!defined) failures.push(`${token} is not defined`);
      else if (!sameColour(want, got)) failures.push(`${prop} ≠ var(${token})`);
    }
    return { name: spec.name, found: true, via: hit.via, pass: failures.length === 0, failures, measured: m, tokens };
  };
  const lin = (c) => {
    c /= 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const lum = (c) => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
  const ratio = (a, b) => {
    const x = lum(a), y = lum(b);
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
  };
  const sweep = () => {
    const base = resolve("var(--color-canvas, var(--color-paper))");
    /** The fills under `el`, bottom-up, down to the first opaque one (the
     *  window canvas when none is). Painted, they are what text sits on. */
    const under = (el) => {
      const layers = [];
      for (let n = el; n && n !== document.documentElement; n = n.parentElement) {
        const c = getComputedStyle(n).backgroundColor;
        const a = paint(c)[3];
        if (a > 0) {
          layers.push(c);
          if (a >= 1) break;
        }
      }
      return [base, ...layers.reverse()];
    };
    const contrast = (fg, el) => {
      const layers = under(el);
      return +ratio(paint(...layers, fg), paint(...layers)).toFixed(2);
    };
    const opacity = (el) => {
      let o = 1;
      for (let n = el; n; n = n.parentElement) o *= Number(getComputedStyle(n).opacity);
      return o;
    };
    const texts = [];
    const icons = [];
    for (const el of document.body.querySelectorAll("*")) {
      if (/^(SCRIPT|STYLE|TEMPLATE)$/.test(el.tagName) || !visible(el)) continue;
      if (el.closest("[disabled], [aria-disabled=true]") || opacity(el) < 0.99) continue;
      const s = getComputedStyle(el);
      const region = el.closest(".xterm") ? "terminal" : "ui";
      const own = [...el.childNodes].filter((n) => n.nodeType === 3 && n.textContent.trim()).map((n) => n.textContent.trim()).join(" ");
      if (own) texts.push({ text: own.slice(0, 48), ratio: contrast(s.color, el), size: parseFloat(s.fontSize), region });
      // A placeholder painted transparent is standing in for an overlay
      // that carries the words; the overlay is swept as text of its own.
      if ((el.tagName === "TEXTAREA" || el.tagName === "INPUT") && el.placeholder && !el.value && paint(getComputedStyle(el, "::placeholder").color)[3] > 0) {
        texts.push({ text: `placeholder: ${el.placeholder}`.slice(0, 48), ratio: contrast(getComputedStyle(el, "::placeholder").color, el), size: parseFloat(s.fontSize), region });
      }
      if (el.matches("button, [role=button], a[href]") && !norm(el.textContent || "") && el.querySelector("svg")) {
        icons.push({ label: (el.getAttribute("aria-label") || el.title || "icon").slice(0, 48), ratio: contrast(s.color, el), region });
      }
    }
    const shortText = texts.filter((t) => t.ratio < 4.5);
    const shortIcons = icons.filter((t) => t.ratio < 3);
    return { swept: texts.length, icons: icons.length, shortText, shortIcons, pass: shortText.filter((t) => t.region === "ui").length === 0 && shortIcons.filter((t) => t.region === "ui").length === 0 };
  };
  /** Everything a reader sees as copy: rendered text plus visible
   *  placeholders. */
  const copy = (want, absent) => {
    const fields = [...document.querySelectorAll("textarea, input")].filter(visible).map((e) => e.placeholder || "").join("\n");
    const text = norm(`${document.body.innerText}\n${fields}`);
    return {
      missing: (want ?? []).filter((s) => !text.includes(norm(s))),
      unexpected: (absent ?? []).filter((s) => text.includes(norm(s))),
    };
  };
  const centre = (spec) => {
    const hit = find(spec);
    if (!hit) return null;
    hit.el.scrollIntoView({ block: "nearest", inline: "nearest" });
    const r = hit.el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, via: hit.via };
  };
  window.__qaTools = { find, measure, check, sweep, copy, centre };
  return true;
}

async function tools(expr) {
  const has = await cdp.evaluate("!!window.__qaTools");
  if (!has) await cdp.evaluate(`(${pageTools})()`);
  return cdp.evaluate(expr);
}

// ── Input ──────────────────────────────────────────────────────────────────

async function mouse(point, button = "left") {
  await cdp.call("Input.dispatchMouseEvent", { type: "mouseMoved", x: point.x, y: point.y });
  await cdp.call("Input.dispatchMouseEvent", { type: "mousePressed", button, clickCount: 1, x: point.x, y: point.y });
  await cdp.call("Input.dispatchMouseEvent", { type: "mouseReleased", button, clickCount: 1, x: point.x, y: point.y });
}

const KEYS = { Delete: { code: "Delete", vk: 46 }, Enter: { code: "Enter", vk: 13, text: "\r" }, Escape: { code: "Escape", vk: 27 }, Backspace: { code: "Backspace", vk: 8 }, ArrowRight: { code: "ArrowRight", vk: 39 }, ArrowLeft: { code: "ArrowLeft", vk: 37 }, ArrowUp: { code: "ArrowUp", vk: 38 }, ArrowDown: { code: "ArrowDown", vk: 40 }, Equal: { code: "Equal", vk: 187 }, Backslash: { code: "Backslash", vk: 220 } };

async function key(name, modifiers = 0) {
  const k = KEYS[name] ?? { code: `Key${name.toUpperCase()}`, vk: name.toUpperCase().charCodeAt(0), text: modifiers ? undefined : name };
  const base = { key: name, code: k.code, windowsVirtualKeyCode: k.vk, nativeVirtualKeyCode: k.vk, modifiers };
  await cdp.call("Input.dispatchKeyEvent", { type: k.text ? "keyDown" : "rawKeyDown", ...base, ...(k.text ? { text: k.text, unmodifiedText: k.text } : {}) });
  await cdp.call("Input.dispatchKeyEvent", { type: "keyUp", ...base });
}

/** The capture's file name for a run, with an extra `-<tag>` for a snapshot. */
function shotName(scene, theme, size, tag) {
  const sizeTag = sizesFor(scene).length > 1 ? `-${size.width}x${size.height}` : "";
  return `${scene}${tag ? `-${tag}` : ""}${theme === "aurora" ? "" : `-${theme}`}${sizeTag}.png`;
}

async function drive(scene) {
  for (const step of DRIVES[scene] ?? []) {
    const rec = { do: step.do, why: step.why, ok: false };
    run.steps.push(rec);
    // `when`: a step that only runs while its condition holds (a narrow
    // pose's extra click, say).
    if (step.when && !(await cdp.evaluate(step.when).catch(() => false))) {
      rec.note = "skipped (condition false)";
      rec.ok = true;
      continue;
    }
    if (step.do === "click" || step.do === "rightClick" || step.do === "hover") {
      const at = await tools(`window.__qaTools.centre(${JSON.stringify(step)})`);
      if (!at) {
        rec.note = "target not found";
        if (step.optional) continue;
        throw new Error(`Drive ${scene}: ${step.why}: target not found`);
      }
      rec.via = at.via;
      // `hover`: the pointer moved onto it, no button.
      if (step.do === "hover") await cdp.call("Input.dispatchMouseEvent", { type: "mouseMoved", x: at.x, y: at.y });
      else await mouse(at, step.do === "rightClick" ? "right" : "left");
    } else if (step.do === "type") {
      const text = step.text ?? (await cdp.evaluate(`window.__qa.scenario().${step.from}`));
      await cdp.call("Input.insertText", { text });
      rec.note = text;
    } else if (step.do === "key") {
      await key(step.key, step.modifiers ?? 0);
    } else if (step.do === "emit") {
      await cdp.evaluate(`window.__qa.emit(${JSON.stringify(step.event)}, ${JSON.stringify(step.payload ?? null)})`);
      rec.note = step.event;
    } else if (step.do === "waitFor") {
      const ok = await waitFor(step.expr, step.timeout ?? 10000);
      if (!ok) {
        rec.note = "timed out";
        if (step.optional) continue;
        throw new Error(`Drive ${scene}: ${step.why}: timed out`);
      }
    } else if (step.do === "viewport") {
      // A drive that only works wide (the door's mode menu) opens
      // at 1440×900 and then takes the run's own size: `{ run: true }`.
      const to = step.run ? run.size : { width: step.width, height: step.height };
      await cdp.call("Emulation.setDeviceMetricsOverride", { width: to.width, height: to.height, deviceScaleFactor: 1, mobile: false });
      rec.note = `${to.width}x${to.height}`;
    } else if (step.do === "tour") {
      // The first-run tour, step by step: each card says which region it
      // points at (`data-rl-tour-anchor`) and whether it found and lit it
      // (`data-rl-tour-lit`). Every anchored step must light its region in
      // the real App (W6: the anchors follow the workbench's frame).
      run.tour = [];
      for (let i = 0; i < 40; i++) {
        await quiesce(300, 4000);
        await settle(300);
        const card = await cdp.evaluate(`(() => { const d = document.querySelector('[data-rl-tour-step]'); if (!d) return null; const a = d.dataset.rlTourAnchor || null; const el = a ? document.querySelector('[data-tour="' + a + '"]') : null; const r = el ? el.getBoundingClientRect() : null; return { step: d.dataset.rlTourStep, anchor: a, lit: d.hasAttribute('data-rl-tour-lit'), found: a ? !!el : null, rect: r ? [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)] : null }; })()`);
        if (!card) break;
        run.tour.push(card);
        if (step.shots) {
          const file = shotName(scene, run.theme, run.size, `${String(i + 1).padStart(2, "0")}-${card.step}`);
          await screenshot(file);
          run.extraShots.push(file);
        }
        const next = await tools(`window.__qaTools.centre(${JSON.stringify({ within: "[data-rl-tour-step]", text: "Next", up: "button" })}) ?? window.__qaTools.centre(${JSON.stringify({ within: "[data-rl-tour-step]", text: "Done", up: "button" })})`);
        if (!next) throw new Error(`Drive ${scene}: the tour's card at ${card.step} has no Next`);
        await mouse(next);
      }
      // `centred`: steps that must show as a centred card here (their
      // region is not on screen and the tour must not make it so).
      const centred = new Set(step.centred ?? []);
      const wrong = run.tour.filter((t) => centred.has(t.step) && (t.lit || t.found));
      if (wrong.length) throw new Error(`Drive ${scene}: ${wrong.map((t) => t.step).join(", ")} lit a region it should not have had`);
      const dark = run.tour.filter((t) => t.anchor && !centred.has(t.step) && !(t.lit && t.found));
      rec.note = `${run.tour.length} steps, ${run.tour.filter((t) => t.lit).length} lit`;
      if (step.expectSteps && run.tour.length !== step.expectSteps) throw new Error(`Drive ${scene}: the tour has ${run.tour.length} steps, expected ${step.expectSteps}`);
      if (dark.length) throw new Error(`Drive ${scene}: ${step.why}: not lit: ${dark.map((t) => `${t.step} → [data-tour=${t.anchor}]${t.found ? "" : " (absent)"}`).join(", ")}`);
    } else if (step.do === "press" || step.do === "moveTo" || step.do === "release") {
      // A held drag, step by step (W5's dividers and merge by drag): the
      // point is a fraction of an element's box (`css`, `fx`, `fy`).
      const at = await cdp.evaluate(`(() => { const el = ${JSON.stringify(step.css ?? "")} && document.querySelector(${JSON.stringify(step.css ?? "")}); if (!el) return null; const r = el.getBoundingClientRect(); return { x: Math.round(r.left + r.width * ${step.fx ?? 0.5}), y: Math.round(r.top + r.height * ${step.fy ?? 0.5}) }; })()`);
      if (!at) throw new Error(`Drive ${scene}: ${step.why}: target not found`);
      if (step.do === "press") {
        await cdp.call("Input.dispatchMouseEvent", { type: "mouseMoved", x: at.x, y: at.y });
        await cdp.call("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", buttons: 1, clickCount: 1, x: at.x, y: at.y });
      } else if (step.do === "moveTo") {
        // In a few steps, as a hand moves: a drag starts past its slop.
        const from = run.pointer ?? at;
        for (let i = 1; i <= 6; i++) {
          await cdp.call("Input.dispatchMouseEvent", { type: "mouseMoved", button: "left", buttons: 1, x: Math.round(from.x + ((at.x - from.x) * i) / 6), y: Math.round(from.y + ((at.y - from.y) * i) / 6) });
          await delay(16);
        }
      } else {
        await cdp.call("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", buttons: 0, clickCount: 1, x: at.x, y: at.y });
      }
      run.pointer = at;
      rec.note = `${at.x},${at.y}`;
    } else if (step.do === "eval") {
      await cdp.evaluate(step.expr);
    } else if (step.do === "snapshot") {
      await quiesce(300, 4000);
      const file = shotName(scene, run.theme, run.size, step.name);
      await screenshot(file);
      run.extraShots.push(file);
    }
    rec.ok = true;
    await settle(150);
  }
}

async function screenshot(file) {
  const shot = await cdp.call("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  await writeFile(path.join(output, file), Buffer.from(shot.data, "base64"));
}

// ── Self-test ──────────────────────────────────────────────────────────────
//
// The fake's conversation plumbing, proven through the real wrappers in
// src/components/agent/convo/api.ts: a subscription returns the seeded
// tail, a pushed batch reaches the subscriber through its Channel, a reset
// batch replaces, and a composer send is accepted.

async function selfTest(base) {
  await cdp.call("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await cdp.call("Page.navigate", { url: `${base}?board=workbench&theme=aurora` });
  await waitFor("!!(window.__qa && window.__qa.booted)", 60000);
  return cdp.evaluate(`(async () => {
    const api = await import("/src/components/agent/convo/api.ts");
    const batches = [];
    const snap = await api.convoSubscribe("t-din-roadmap", (b) => batches.push(b));
    const seeded = window.__qa.scenario().terminals[0].convo.length;
    const event = { id: "selftest-1", epoch: 0, offset: 999999, ts: Date.now(), kind: "assistant_text", text: "self-test" };
    const pushed = window.__qa.convoPush("t-din-roadmap", [event]);
    window.__qa.convoPush("t-din-roadmap", [event], true);
    const sent = await api.ptySubmit("t-din-roadmap", "Why is Xcode compile first?");
    const page = await api.convoPage("t-din-roadmap", 0, 0);
    await api.convoUnsubscribe("t-din-roadmap", snap.subscriptionId);
    const after = window.__qa.convoPush("t-din-roadmap", [event]);
    const result = {
      snapshotEvents: snap.events.length,
      seeded,
      firstKind: snap.events[0]?.kind,
      delivered: pushed && batches.length === 2 && batches[0].events[0].id === "selftest-1",
      resetFlag: batches[1]?.reset === true,
      submit: sent.status,
      pageShape: Array.isArray(page.events) && page.hasOlder === false,
      unsubscribed: after === false,
      frozenClock: Date.now() === window.__qa.scenario().now && new Date().getTime() === Date.now(),
    };
    result.pass = result.snapshotEvents === seeded && seeded > 0 && result.firstKind === "bound" && result.delivered && result.resetFlag && result.submit === "sent" && result.pageShape && result.unsubscribed && result.frozenClock;
    return result;
  })()`);
}

// ── Runs ───────────────────────────────────────────────────────────────────

async function boot(base, scene, theme, size) {
  const { width, height } = size;
  // Leave the previous scene first: resizing the viewport under it would
  // fire its resize handlers (an open menu's, say) into this run's log.
  await cdp.call("Page.navigate", { url: "about:blank" });
  await waitFor("location.href === 'about:blank' && document.readyState === 'complete'", 5000);
  await cdp.call("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
  const url = `${base}?board=${SCENE[scene].board}&theme=${theme}&motion=${motion}&clock=${clockMode}`;
  await cdp.call("Page.navigate", { url });
  const booted = await waitFor("!!(window.__qa && window.__qa.booted && document.querySelector('#root')?.children.length)", 60000);
  if (!booted) throw new Error(`App never mounted for ${url}`);
  // Park the pointer in a corner so no hover state leaks into a capture.
  await cdp.call("Input.dispatchMouseEvent", { type: "mouseMoved", x: width - 2, y: height - 2 });
  await quiesce(800, 20000);
}

async function capture(base, scene, theme, size, spec, shared) {
  await boot(base, scene, theme, size);
  await drive(scene);
  await cdp.call("Input.dispatchMouseEvent", { type: "mouseMoved", x: size.width - 2, y: size.height - 2 });
  await quiesce(600, 10000);
  const name = shotName(scene, theme, size);
  await screenshot(name);
  run.screenshot = name;
  const probes = [...(shared ?? []), ...(spec.probes ?? [])];
  run.probes = await tools(`(${JSON.stringify(probes)}).map((p) => window.__qaTools.check(p))`);
  run.copy = await tools(`window.__qaTools.copy(${JSON.stringify(spec.copy ?? [])}, ${JSON.stringify(spec.absent ?? [])})`);
  run.contrast = await tools("window.__qaTools.sweep()");
  run.unmocked = await cdp.evaluate("window.__qa.unmocked()");
  const pageErrors = await cdp.evaluate("window.__qa.errors");
  run.pageErrors = pageErrors.filter((t) => !isAppWarning(t));
  run.appWarnings.push(...pageErrors.filter(isAppWarning).map((t) => `[page] ${t}`));
  run.tabs = await cdp.evaluate("[...document.querySelectorAll('.rl-wb-strip [role=tab]')].map((t) => ({ title: t.title, active: t.getAttribute('aria-selected') === 'true' }))");
  run.terminals = await cdp.evaluate("window.__qa.terminals().map(({ input, ...t }) => ({ ...t, typed: input.length }))");
  run.invoked = await cdp.evaluate("Object.fromEntries(Object.entries(window.__qa.calls().reduce((m, c) => (m[c.cmd] = (m[c.cmd] || 0) + 1, m), {})).sort())");
  const probeFails = run.probes.filter((p) => !p.pass).length;
  run.summary = {
    probes: `${run.probes.length - probeFails}/${run.probes.length} pass`,
    copyMissing: run.copy.missing.length,
    contrastShort: run.contrast.shortText.filter((t) => t.region === "ui").length + run.contrast.shortIcons.filter((t) => t.region === "ui").length,
    consoleErrors: run.consoleErrors.length + run.pageErrors.length,
    unmocked: run.unmocked.length,
  };
}

async function main() {
  await mkdir(output, { recursive: true });
  const probes = existsSync(probesFile) ? JSON.parse(await readFile(probesFile, "utf8")) : {};

  server = await createServer({
    configFile: false,
    root,
    cacheDir: path.join(root, "node_modules/.cache/app-qa-vite"),
    logLevel: "warn",
    optimizeDeps: { entries: [`${fixture}/index.html`] },
    plugins: [react(), tailwindcss()],
    // Every `@tauri-apps/*` specifier, plugins included, is the fake.
    resolve: { alias: [{ find: /^@tauri-apps\/.*$/, replacement: service }] },
    server: { host: "127.0.0.1", port: 0, strictPort: false, hmr: false, watch: null },
    clearScreen: false,
  });
  await server.listen();
  const base = `http://127.0.0.1:${server.httpServer.address().port}/${fixture}/`;
  report.fixtureUrl = base;

  chrome = spawn(
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    [
      "--headless=new",
      `--user-data-dir=${path.join(temporary, "chrome-profile")}`,
      "--remote-debugging-port=0",
      "--remote-debugging-address=127.0.0.1",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-networking",
      "--disable-sync",
      "--disable-component-update",
      "--disable-extensions",
      "--hide-scrollbars",
      "--force-color-profile=srgb",
      "--font-render-hinting=none",
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  let chromeLog = "";
  chrome.stderr.on("data", (d) => (chromeLog += d));
  let port;
  for (let i = 0; i < 150; i++) {
    try {
      port = (await readFile(path.join(temporary, "chrome-profile/DevToolsActivePort"), "utf8")).split("\n")[0];
      break;
    } catch {}
    await delay(100);
  }
  if (!port) throw new Error(`Chrome failed to start: ${chromeLog.slice(-3000)}`);
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  cdp = new CDP(targets.find((t) => t.type === "page").webSocketDebuggerUrl);
  await cdp.call("Page.enable");
  await cdp.call("Runtime.enable");
  await cdp.call("Log.enable");
  report.browserVersion = (await cdp.call("Browser.getVersion")).product;
  // The scenarios' times are Los Angeles wall-clock (scenarios.ts).
  await cdp.call("Emulation.setTimezoneOverride", { timezoneId: "America/Los_Angeles" });
  await cdp.call("Emulation.setLocaleOverride", { locale: "en-US" });
  if (motion !== "on") await cdp.call("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });

  // The first load compiles and pre-bundles the whole App graph; boot once
  // untimed so a mid-run dependency re-optimisation can't reload a capture.
  await cdp.call("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await cdp.call("Page.navigate", { url: `${base}?board=workbench&theme=aurora` });
  await waitFor("!!(window.__qa && window.__qa.booted)", 120000);
  await delay(1500);

  report.selfTest = await selfTest(base);
  if (!report.selfTest.pass) report.errors.push(`Self-test failed: ${JSON.stringify(report.selfTest)}`);

  for (const scene of SCENES) {
    for (const theme of THEMES) {
      for (const size of sizesFor(scene)) {
        const sizeId = `${size.width}x${size.height}`;
        run = { scene, theme, size, steps: [], extraShots: [], consoleErrors: [], appWarnings: [], screenshot: null };
        report.runs.push(run);
        const t0 = Date.now();
        try {
          await capture(base, scene, theme, size, probes[scene] ?? {}, probes.all);
        } catch (error) {
          run.failure = String(error?.stack ?? error);
          if (!run.screenshot) {
            try {
              const file = shotName(scene, theme, size);
              await screenshot(file);
              run.screenshot = file;
            } catch {}
          }
        }
        run.ms = Date.now() - t0;
        const s = run.summary;
        console.log(`${scene} ${theme} ${sizeId}: ${run.failure ? `FAILED (${String(run.failure).split("\n")[0]})` : "ok"}${s ? ` · probes ${s.probes} · copy missing ${s.copyMissing} · contrast short ${s.contrastShort} · console ${s.consoleErrors} · unmocked ${s.unmocked}` : ""}`);
        if (run.failure && !keepGoing) throw new Error(run.failure);
      }
    }
  }
  run = null;
  await writeFile(path.join(output, "chrome.stderr.log"), chromeLog.slice(-200_000));
}

try {
  await main();
} catch (error) {
  report.errors.push(String(error?.stack ?? error));
} finally {
  report.finishedAt = new Date().toISOString();
  // Two verdicts. `harnessClean`: every run booted, drove and captured with
  // no console error and no command the fake doesn't answer — the fixture's
  // own bar. `fidelity`: how the walk measures against the workbench spec.
  report.harnessClean = !report.errors.length && report.runs.every((r) => !r.failure && !r.consoleErrors.length && !r.pageErrors?.length && !r.unmocked?.length);
  report.table = report.runs.map((r) => ({ run: `${r.scene} ${r.theme} ${r.size.width}x${r.size.height}`, ...(r.summary ?? { failure: String(r.failure).split("\n")[0] }) }));
  const probes = report.runs.flatMap((r) => r.probes ?? []);
  report.fidelity = {
    probesPassing: `${probes.filter((p) => p.pass).length}/${probes.length}`,
    copyMissing: report.runs.reduce((n, r) => n + (r.copy?.missing.length ?? 0), 0),
    contrastShort: report.runs.reduce((n, r) => n + (r.summary?.contrastShort ?? 0), 0),
  };
  await mkdir(output, { recursive: true });
  await writeFile(path.join(output, "report.json"), JSON.stringify(report, null, 2) + "\n");
  cdp?.close();
  if (chrome) {
    chrome.kill("SIGTERM");
    await Promise.race([new Promise((r) => chrome.once("exit", r)), delay(3000)]);
    if (chrome.exitCode === null) chrome.kill("SIGKILL");
  }
  await server?.close();
  await rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log(`harness ${report.harnessClean ? "clean" : "NOT CLEAN"} · ${report.runs.length} runs · fidelity: probes ${report.fidelity?.probesPassing}, copy missing ${report.fidelity?.copyMissing}, contrast short ${report.fidelity?.contrastShort} → ${path.relative(root, output)}/report.json`);
if (!report.harnessClean) {
  if (report.errors.length) console.error(report.errors.join("\n"));
  process.exitCode = 1;
}
