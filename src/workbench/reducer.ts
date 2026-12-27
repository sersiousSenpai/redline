// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
//
// Every way the workbench state moves, as one pure reducer. The store wraps
// it; App (from W1) dispatches through the adapter; nothing here knows about
// React, storage or the DOM, so every rule below is a unit test away.
//
// Conventions:
// - An action's `key` names the tab set; absent, it is the active set.
// - Actions that make a tab or a pane accept the ids to use (tests pass them
//   so the result is deterministic); otherwise `newId` mints one.
// - An action that cannot apply returns the SAME state object, so a store
//   can skip notifying.

import {
  AGENTS_FILLED_CAP,
  CLOSED_CAP,
  DEFAULT_DOOR_DRAFT_KEY,
  HOME_KEY,
  MAX_WALL_TILES,
  RECENT_TABS_CAP,
  activeTabOf,
  doorDraftKey,
  emptyTabSet,
  isSplit,
  launchIdOf,
  layoutMinWidth,
  normalizeWeights,
  paneIdsOf,
  sessionIdOf,
  sessionOfPane,
  type AnyPane,
  type ClosedTab,
  type LayoutNode,
  type PaneDataByKind,
  type PaneInit,
  type PaneKind,
  type SessionKey,
  type SplitDirection,
  type Tab,
  type TabSet,
  type WorkbenchState,
} from "./model";
import { neighbourTab, placePane, type PaneDropEdge } from "./movePane";
import { normalizeWall, sameWall } from "./wall";
import { attachWorkView } from "./attachWorkView";
import { groupOf, joinSessionViews, mapSession, normalizeWorkTabs, revealSessionView, revealFocusedViews } from "./sessionLayout";
import { dockAutomaticWalls, drawerScope } from "./drawer";

// The door draft keys live in model.ts (a leaf persist.ts can read without
// this module); re-exported for the callers that learnt them here.
export { DEFAULT_DOOR_DRAFT_KEY, doorDraftKey } from "./model";

/** What the defaults need to know that the state does not hold. */
export interface DefaultsContext {
  /** The terminal the session's CLI runs in, when bound (`useSessionTerminals`). */
  agentTerminalId?: string | null;
  /** Home's door draft key; defaults to the shared Front Door sentence. */
  draftKey?: string;
}

export type FocusDirection = "left" | "right" | "up" | "down";

/** Which side of a pane a dragged tab lands on. */
export type DropEdge = "left" | "right" | "top" | "bottom";

/** A pane's box as rendered, in any one coordinate space. */
export interface PaneRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** How the Files rail opens a file: a plain click previews, a second click
 *  (or a double-click, or an edit) pins, ⌘-click opens a tab of its own. */
export type OpenFileMode = "preview" | "pin" | "tab";

export type WorkbenchAction =
  | { type: "attachWorkView"; sourcePaneId: string; pane: PaneInit; paneId?: string; activate?: boolean; focusTab?: boolean; key?: SessionKey }
  | { type: "expandView"; paneId: string; key?: SessionKey }
  | { type: "collapseView"; tabId?: string; paneId?: string; key?: SessionKey }
  | { type: "setAgentView"; paneId: string; view: "chat" | "cli"; key?: SessionKey }
  | { type: "extractTerminal"; terminalId: string; title?: string }
  /** `quiet`: nobody is in the chat to see its plan open. */
  | { type: "linkConversation"; companionId: string; sessionId: string; quiet?: boolean }
  | { type: "promoteTerminal"; terminalId: string }
  | { type: "demoteAgent"; paneId: string }
  | { type: "placePane"; paneId: string; targetId: string; edge: PaneDropEdge }
  | { type: "drawer"; open?: boolean; maximized?: boolean; height?: number; paneId?: string }
  | { type: "dockPane"; paneId: string; docked: boolean }
  | { type: "sessionView"; session: string; paneId?: string }
  | { type: "selectSession"; key: SessionKey; defaults?: DefaultsContext }
  /** `quiet`: nobody is there to see the plan arrive, so its Agent tabs
   *  learn their session and no Plan tab opens beside them. */
  | { type: "rekeySession"; from: SessionKey; to: SessionKey; planTabId?: string; activate?: boolean; quiet?: boolean }
  | {
      type: "openTab";
      key?: SessionKey;
      pane: PaneInit;
      tabId?: string;
      paneId?: string;
      /** Insert position; absent appends. */
      at?: number;
      /** Default true. */
      activate?: boolean;
    }
  /** The active tab closing hands the strip to its neighbour, the right one
   *  first (`neighbourTab`). `back` is a cancel, not a close (an untouched ⌘T
   *  door's Esc): it returns to the tab you came from. */
  | { type: "closeTab"; key?: SessionKey; tabId: string; back?: boolean }
  | { type: "reopenClosed"; key?: SessionKey }
  | { type: "selectTab"; key?: SessionKey; tabId: string }
  /** Tab N (0-based); -1 or past the end selects the last tab (⌘9). */
  | { type: "selectTabIndex"; key?: SessionKey; index: number }
  | { type: "cycleTab"; key?: SessionKey; delta: number }
  | { type: "reorderTab"; key?: SessionKey; tabId: string; to: number }
  | {
      type: "splitPane";
      key?: SessionKey;
      paneId: string;
      direction: SplitDirection;
      pane: PaneInit;
      newPaneId?: string;
      /** Place the new pane before the target instead of after. */
      before?: boolean;
      /** The widest the stage can be at this window, its side columns
       *  folded (D40). Given, a split whose panes' minimums (`layoutMinWidth`)
       *  would not fit in it is refused. */
      room?: number;
    }
  | { type: "closePane"; key?: SessionKey; paneId: string }
  | { type: "replacePreview"; key?: SessionKey; pane: PaneInit; tabId?: string; paneId?: string }
  | { type: "pinPane"; key?: SessionKey; paneId: string }
  /** The Files rail, ⌘P, a `file:line` link (W4): a file that is open in
   *  the set comes forward (pinned when asked); otherwise "preview" replaces
   *  the preview pane, "pin" opens it pinned in its place, "tab" opens a
   *  new pinned tab. A `line` scrolls there, again on every ask with a new
   *  `at` (the caller's clock: the reducer is pure). */
  | { type: "openFile"; key?: SessionKey; path: string; line?: number; mode: OpenFileMode; at?: number }
  /** A title of the user's own; empty clears it. */
  | { type: "renamePane"; key?: SessionKey; paneId: string; title: string }
  /** The pane becomes something else in place — a door tab converting into
   *  the destination picked in it — keeping its id, its tab and its focus. */
  | { type: "replacePane"; key?: SessionKey; paneId: string; pane: PaneInit }
  /** A tab leaves one set for another, panes and all (the door a launch
   *  came through follows the launch; W5 drags tabs between sessions). */
  | { type: "moveTab"; from: SessionKey; to: SessionKey; tabId: string; at?: number; activate?: boolean }
  | { type: "focusPane"; key?: SessionKey; paneId: string }
  /** ⌃⌘ + an arrow: the neighbour that way. With `rects` (each shown pane's
   *  box as rendered) it is the geometric neighbour; without, the tree's. */
  | { type: "focusPane"; key?: SessionKey; dir: FocusDirection; rects?: Readonly<Record<string, PaneRect>> }
  /** A split's weights, by its child-index path from the root; every share
   *  is kept at `MIN_SPLIT_SHARE` or more. */
  | { type: "resizeSplit"; key?: SessionKey; tabId?: string; path: number[]; weights: number[] }
  | { type: "equalize"; key?: SessionKey; tabId?: string }
  /** ⌘⇧↩: the pane (default: the focused one) fills its tab, or the tab
   *  comes back when one is zoomed. Only a split zooms. */
  | { type: "zoomPane"; key?: SessionKey; tabId?: string; paneId?: string }
  /** The window settled at a width whose stage (side columns folded) is
   *  `room` px (D40): the tab on screen zooms its focused pane while its
   *  split cannot keep every pane's minimum there, and that automatic zoom
   *  clears once it can. A user's own zoom is left alone. */
  | { type: "fitStage"; key?: SessionKey; room: number }
  /** "Move to new tab": the pane leaves its split for a tab of its own, just
   *  after the one it left, in front. A tab of one pane stays as it is. */
  | { type: "movePaneToTab"; key?: SessionKey; paneId: string; tabId?: string }
  /** Merge a tab into another: dropped on a pane's edge (`paneId`), the
   *  pane splits that way with the tab's whole layout; on a tab (`intoTabId`,
   *  the tab menu's "Merge into ⟵/⟶"), its root does. The tab leaves the
   *  strip (still open: no ⌘⇧T entry) and the merged tab comes forward. */
  | {
      type: "mergeTab";
      key?: SessionKey;
      tabId: string;
      paneId?: string;
      intoTabId?: string;
      edge: DropEdge;
      /** As `splitPane`'s (D40): no room for the merged panes at their
       *  minimums, the merge is refused. */
      room?: number;
    }
  | {
      type: "openSurface";
      key?: SessionKey;
      kind: PaneKind;
      data?: PaneDataByKind[PaneKind];
      tabId?: string;
      paneId?: string;
      /** A door only: the door panes nobody has typed in (the host knows the
       *  drafts, the store does not). A tab in this set that is one of them
       *  alone comes forward instead of a second empty door (Home, D39). */
      reuse?: readonly string[];
    }
  | { type: "ensureDefaults"; key: SessionKey; defaults?: DefaultsContext; tabIds?: string[]; paneIds?: string[] }
  | { type: "revealTerminal"; ptyId: string; key?: SessionKey; tabId?: string; paneId?: string }
  | { type: "adoptTerminal"; ptyId: string; key: SessionKey; tabId?: string; paneId?: string }
  /** A wall's tiles, focus, zoom and pins, as the one `TerminalTabs` holds
   *  them for the wall on screen (`onWallChange`). A tile new to this wall
   *  moves here: it leaves every other wall and this wall's set owns it. A
   *  wall left with nothing closes. */
  | { type: "setWall"; paneId: string; data: PaneDataByKind["terminals"] }
  /** Close a terminals pane. Its terminals are either kept running
   *  (`keep`: stowed, listed under their session until a click puts them
   *  back on a wall, and the wall remembered for ⌘⇧T, which puts back the
   *  ones still kept) or terminated (the host kills them; they leave
   *  `owners`, and nothing is remembered: a wall is its terminals). */
  | { type: "closeWall"; key?: SessionKey; paneId: string; keep: boolean }
  /** Open a session's pane as a tab in the ACTIVE set, or bring it forward
   *  if that set already has it (D29: a sidebar row, a palette pick, an
   *  arrival, ⌘⇧J). Never switches the strip. A plan matches by session
   *  (any version), an Agent pane by terminal, a companion chat by room;
   *  a new Plan tab sits just before its own session's Agent tab when the
   *  set has one, else after the tab in front. `activate: false` lands it
   *  without bringing it forward (a plan arriving behind a surface). */
  | { type: "openInActive"; pane: PaneInit; tabId?: string; paneId?: string; activate?: boolean }
  /** A session left (deleted, archived): its Plan and Agent panes leave
   *  every set but its own (whose fate `prune` decides). */
  | { type: "dropSessionPanes"; sessionIds: readonly string[] }
  /** A session's agent now runs in `terminalId` (a restore, an automatic
   *  resume, a build's Retry): every Agent pane of that session, in every
   *  set, follows it there — or leaves, when its set already shows that
   *  terminal. */
  | { type: "followAgent"; sessionId: string; terminalId: string }
  /** `knownSessions`, when given, is every session that still exists: a
   *  Plan pane opened in another set for one that does not closes too. */
  | { type: "prune"; liveSessions: readonly string[]; livePtys: readonly string[]; knownSessions?: readonly string[] };

/** The narrowest share a child of a split keeps (10 %): a pane goes by its
 *  own ✕, never by a divider dragged to the edge. */
export const MIN_SPLIT_SHARE = 0.1;


/** `weights` (summing to 1) with every share at least `min`, the shortfall
 *  taken from the others in proportion to what they have above `min`. */
export function clampWeights(weights: readonly number[], min: number = MIN_SPLIT_SHARE): number[] {
  const n = weights.length;
  if (n === 0) return [];
  const floor = Math.min(min, 1 / n);
  const out = weights.slice();
  for (let pass = 0; pass < n; pass++) {
    const short = out.reduce((acc, w) => acc + Math.max(0, floor - w), 0);
    if (short <= 1e-12) break;
    const spare = out.reduce((acc, w) => acc + Math.max(0, w - floor), 0);
    for (let i = 0; i < n; i++) {
      out[i] = out[i] < floor ? floor : out[i] - (spare > 0 ? ((out[i] - floor) / spare) * short : 0);
    }
  }
  return out;
}

let counter = 0;
function newId(prefix: string): string {
  counter += 1;
  return `${prefix}-${Date.now().toString(36)}-${counter.toString(36)}`;
}

// ── Small pure helpers ─────────────────────────────────────────────────────

function keyOf(state: WorkbenchState, key: SessionKey | undefined): SessionKey {
  return key ?? state.activeKey;
}

function setOf(state: WorkbenchState, key: SessionKey): TabSet | null {
  return state.sets[key] ?? null;
}

function putSet(state: WorkbenchState, key: SessionKey, set: TabSet): WorkbenchState {
  return { ...state, sets: { ...state.sets, [key]: withRecent(state.sets[key], withZoomKept(set)) } };
}

/** A zoom holds only while it can: the tab is a split, the zoomed pane is
 *  in it, and it is the focused pane. Focus moving elsewhere (a click
 *  through, ⌃⌘ + an arrow, a reveal), a split, a close or a merge puts the
 *  tab back. The same set back when no tab changed. */
function withZoomKept(set: TabSet): TabSet {
  let tabs: Record<string, Tab> | null = null;
  for (const [id, tab] of Object.entries(set.tabs)) {
    if (!tab.zoomed) continue;
    if (isSplit(tab.root) && tab.focusedPaneId === tab.zoomed && paneIdsOf(tab.root).includes(tab.zoomed)) continue;
    // The stage's own zoom (D40) follows the focus to another pane of the
    // split instead of dropping it into a stage too narrow for it.
    if ((tab.autoZoomed || (tab.home && isSplit(tab.root) && tab.root.session)) && isSplit(tab.root) && paneIdsOf(tab.root).includes(tab.focusedPaneId)) {
      tabs = { ...(tabs ?? set.tabs), [id]: { ...tab, zoomed: tab.focusedPaneId } };
      continue;
    }
    tabs = { ...(tabs ?? set.tabs), [id]: unzoomed(tab) };
  }
  return tabs ? { ...set, tabs } : set;
}

/** `tab` with no zoom, the stage's or the user's. */
function unzoomed(tab: Tab): Tab {
  const rest = { ...tab };
  delete rest.zoomed;
  delete rest.autoZoomed;
  return rest;
}

/** `next` with the tab it stops showing remembered as the most recent one
 *  (`TabSet.recent`), every tab it no longer has forgotten. */
function withRecent(prev: TabSet | undefined, next: TabSet): TabSet {
  const left = prev?.activeTabId && prev.activeTabId !== next.activeTabId && next.tabs[prev.activeTabId] ? prev.activeTabId : null;
  const before = next.recent ?? [];
  const recent = [...(left ? [left] : []), ...before.filter((id) => id !== left && id !== next.activeTabId && next.tabs[id])].slice(0, RECENT_TABS_CAP);
  if (recent.length === before.length && recent.every((id, i) => id === before[i])) return next;
  if (recent.length === 0) {
    const rest = { ...next };
    delete rest.recent;
    return rest;
  }
  return { ...next, recent };
}

function mruFront(mru: readonly SessionKey[], key: SessionKey): SessionKey[] {
  return [key, ...mru.filter((k) => k !== key)];
}

function makePane(init: PaneInit, id: string): AnyPane {
  const pane = { id, kind: init.kind, data: init.data } as AnyPane;
  if (init.preview) pane.preview = true;
  if (init.titleOverride) pane.titleOverride = init.titleOverride;
  return pane;
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

/** Shallow-equal pane data, enough to say "that pane is already open". */
function sameData(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  const ka = Object.keys(a as object);
  const kb = Object.keys(b as object);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => (a as Record<string, unknown>)[k] === (b as Record<string, unknown>)[k]);
}

/** Replace the node at `path` (child indices from the root). */
function replaceAt(node: LayoutNode, path: readonly number[], next: LayoutNode): LayoutNode {
  if (path.length === 0) return next;
  if (!isSplit(node)) return node;
  const [i, ...rest] = path;
  const child = node.children[i];
  if (!child) return node;
  const children = node.children.slice();
  children[i] = replaceAt(child, rest, next);
  return { ...node, children };
}

function nodeAt(node: LayoutNode, path: readonly number[]): LayoutNode | null {
  let cur: LayoutNode | null = node;
  for (const i of path) {
    if (!cur || !isSplit(cur)) return null;
    cur = cur.children[i] ?? null;
  }
  return cur;
}

/** The path to the pane's leaf, or null. */
function pathTo(node: LayoutNode, paneId: string, prefix: number[] = []): number[] | null {
  if (!isSplit(node)) return node.pane === paneId ? prefix : null;
  for (let i = 0; i < node.children.length; i++) {
    const found = pathTo(node.children[i], paneId, [...prefix, i]);
    if (found) return found;
  }
  return null;
}

/** Remove the leaf for `paneId`; collapse one-child splits. Null when the
 *  tree would be empty. */
function removePane(node: LayoutNode, paneId: string): LayoutNode | null {
  if (!isSplit(node)) return node.pane === paneId ? null : node;
  const children: LayoutNode[] = [];
  const weights: number[] = [];
  node.children.forEach((child, i) => {
    const kept = removePane(child, paneId);
    if (kept) {
      children.push(kept);
      weights.push(node.weights[i] ?? 1);
    }
  });
  if (children.length === 0) return null;
  if (children.length === 1) return children[0];
  return { ...node, children, selected: node.selected === paneId ? paneIdsOf(children[0])[0] : node.selected, weights: normalizeWeights(weights, children.length) };
}

function equalizeNode(node: LayoutNode): LayoutNode {
  if (!isSplit(node)) return node;
  const children = node.children.map(equalizeNode);
  return { ...node, children, weights: normalizeWeights([], children.length) };
}

/** Insert `leaf` beside the pane at `path`, in `direction`. A parent split
 *  of the same direction grows by one child (n-ary); otherwise the target
 *  is wrapped in a new two-way split. */
function workPath(root: LayoutNode, paneId: string): number[] | null {
  const path = pathTo(root, paneId);
  if (!path) return null;
  for (let n = path.length - 1; n >= 0; n--) {
    const node = nodeAt(root, path.slice(0, n));
    if (node && isSplit(node) && node.session) return path.slice(0, n);
  }
  return path;
}

function insertBeside(
  root: LayoutNode,
  path: readonly number[],
  direction: SplitDirection,
  leaf: LayoutNode,
  before: boolean,
): LayoutNode {
  const parentPath = path.slice(0, -1);
  const parent = path.length ? nodeAt(root, parentPath) : null;
  const index = path[path.length - 1];
  // A node of the split's own direction joins as its children (a merged
  // tab's row beside a pane of a row is one row, not a row in a row).
  const parts: { node: LayoutNode; weight: number }[] =
    isSplit(leaf) && !leaf.session && leaf.direction === direction
      ? leaf.children.map((node, i) => ({ node, weight: leaf.weights[i] ?? 1 / leaf.children.length }))
      : [{ node: leaf, weight: 1 }];
  if (parent && isSplit(parent) && !parent.session && parent.direction === direction && index !== undefined) {
    const children = parent.children.slice();
    const weights = parent.weights.slice();
    const share = (weights[index] ?? 1 / children.length) / 2;
    weights[index] = share;
    const at = before ? index : index + 1;
    children.splice(at, 0, ...parts.map((p) => p.node));
    weights.splice(at, 0, ...parts.map((p) => p.weight * share));
    return replaceAt(root, parentPath, {
      ...parent,
      children,
      weights: normalizeWeights(weights, children.length),
    });
  }
  const target = nodeAt(root, path);
  if (!target) return root;
  const added = parts.map((p) => p.node);
  const addedWeights = parts.map((p) => p.weight / 2);
  const children = before ? [...added, target] : [target, ...added];
  const weights = before ? [...addedWeights, 0.5] : [0.5, ...addedWeights];
  const wrapped: LayoutNode = { split: true, direction, children, weights: normalizeWeights(weights, children.length) };
  return replaceAt(root, path, wrapped);
}

/** The pane you reach by moving `dir` from `from` on screen: of the panes
 *  wholly beyond `from`'s edge that way, the one sharing the most of its
 *  span across that axis, then the nearest, then the first in reading
 *  order. Null at the edge of the tab. */
export function geometricNeighbour(rects: Readonly<Record<string, PaneRect>>, from: string, dir: FocusDirection): string | null {
  const a = rects[from];
  if (!a) return null;
  const EPS = 2;
  const horizontal = dir === "left" || dir === "right";
  let best: { id: string; overlap: number; gap: number } | null = null;
  for (const [id, b] of Object.entries(rects)) {
    if (id === from) continue;
    let gap: number;
    if (dir === "right") gap = b.left - (a.left + a.width);
    else if (dir === "left") gap = a.left - (b.left + b.width);
    else if (dir === "down") gap = b.top - (a.top + a.height);
    else gap = a.top - (b.top + b.height);
    if (gap < -EPS) continue;
    const overlap = horizontal
      ? Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top)
      : Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left);
    if (overlap <= 0) continue;
    if (!best || overlap > best.overlap + EPS || (Math.abs(overlap - best.overlap) <= EPS && gap < best.gap)) best = { id, overlap, gap };
  }
  return best?.id ?? null;
}

/** The pane you reach by moving `dir` from `paneId`, or null at an edge.
 *  Walks up to the nearest split on that axis with a sibling that way,
 *  then takes that sibling's nearest pane in reading order. */
export function neighbourPane(root: LayoutNode, paneId: string, dir: FocusDirection): string | null {
  const path = pathTo(root, paneId);
  if (!path) return null;
  const axis: SplitDirection = dir === "left" || dir === "right" ? "row" : "column";
  const step = dir === "left" || dir === "up" ? -1 : 1;
  for (let depth = path.length - 1; depth >= 0; depth--) {
    const parent = nodeAt(root, path.slice(0, depth));
    if (!parent || !isSplit(parent) || parent.direction !== axis) continue;
    const sibling = parent.children[path[depth] + step];
    if (!sibling) continue;
    const ids = paneIdsOf(sibling);
    return step < 0 ? ids[ids.length - 1] : ids[0];
  }
  return null;
}

/** Which tab (if any) in `set` holds `paneId`. */
function tabHolding(set: TabSet, paneId: string): Tab | null {
  for (const id of set.order) {
    const tab = set.tabs[id];
    if (tab && paneIdsOf(tab.root).includes(paneId)) return tab;
  }
  return null;
}

/** Panes of `kind` in the set, active tab's first, then strip order. */
function panesOfKind<K extends PaneKind>(set: TabSet, kind: K): { tab: Tab; pane: Extract<AnyPane, { kind: K }> }[] {
  const out: { tab: Tab; pane: Extract<AnyPane, { kind: K }> }[] = [];
  const order = set.activeTabId
    ? [set.activeTabId, ...set.order.filter((id) => id !== set.activeTabId)]
    : set.order;
  for (const tabId of order) {
    const tab = set.tabs[tabId];
    if (!tab) continue;
    for (const paneId of paneIdsOf(tab.root)) {
      const pane = set.panes[paneId];
      if (pane && pane.kind === kind) out.push({ tab, pane: pane as Extract<AnyPane, { kind: K }> });
    }
  }
  return out;
}

function closedPush(closed: readonly ClosedEntry[], entry: ClosedEntry): ClosedEntry[] {
  const next = [...closed, entry];
  return next.length > CLOSED_CAP ? next.slice(next.length - CLOSED_CAP) : next;
}
type ClosedEntry = TabSet["closed"][number];

// ── Set-level operations (each returns a new TabSet or the same one) ───────

function addTab(set: TabSet, init: PaneInit, ids: { tabId?: string; paneId?: string }, at?: number, activate = true): { set: TabSet; tabId: string; paneId: string } {
  const paneId = ids.paneId ?? newId("pane");
  const tabId = ids.tabId ?? newId("tab");
  const pane = makePane(init, paneId);
  const tab: Tab = { id: tabId, root: { pane: paneId }, focusedPaneId: paneId, ...(pane.kind === "chat" ? { home: paneId } : {}) };
  const order = set.order.slice();
  order.splice(at === undefined ? order.length : clamp(at, 0, order.length), 0, tabId);
  return {
    set: {
      ...set,
      order,
      activeTabId: activate || !set.activeTabId ? tabId : set.activeTabId,
      tabs: { ...set.tabs, [tabId]: tab },
      panes: { ...set.panes, [paneId]: pane },
    },
    tabId,
    paneId,
  };
}

function removeTab(set: TabSet, tabId: string, remember: boolean, back = false): TabSet {
  const tab = set.tabs[tabId];
  if (!tab) return set;
  const index = set.order.indexOf(tabId);
  const order = set.order.filter((id) => id !== tabId);
  const paneIds = paneIdsOf(tab.root);
  const tabs = { ...set.tabs };
  delete tabs[tabId];
  const panes = { ...set.panes };
  const removed: AnyPane[] = [];
  for (const id of paneIds) {
    const pane = panes[id];
    if (pane) removed.push(pane);
    delete panes[id];
  }
  // Closing a tab you are not on never moves the view.
  let activeTabId = set.activeTabId;
  if (activeTabId === tabId) {
    activeTabId = (back && set.recent?.find((id) => order.includes(id) && !tabs[id]?.docked)) || neighbourTab(order, tabs, index);
  }
  return {
    ...set,
    order,
    activeTabId,
    tabs,
    panes,
    closed: remember ? closedPush(set.closed, { tab, panes: removed, index }) : set.closed,
  };
}

function withTab(set: TabSet, tabId: string, fn: (tab: Tab) => Tab): TabSet {
  const tab = set.tabs[tabId];
  if (!tab) return set;
  const next = fn(tab);
  return next === tab ? set : { ...set, tabs: { ...set.tabs, [tabId]: next } };
}

function dropPane(set: TabSet, paneId: string, remember = true): TabSet {
  const tab = tabHolding(set, paneId);
  if (!tab) return set;
  const root = removePane(tab.root, paneId);
  if (!root) return removeTab(set, tab.id, remember);
  const panes = { ...set.panes };
  delete panes[paneId];
  let focusedPaneId = tab.focusedPaneId;
  if (focusedPaneId === paneId) {
    const before = paneIdsOf(tab.root);
    const i = before.indexOf(paneId);
    const after = paneIdsOf(root);
    focusedPaneId = after[clamp(i - 1, 0, after.length - 1)] ?? after[0];
  }
  return { ...set, panes, tabs: { ...set.tabs, [tab.id]: { ...tab, root, focusedPaneId } } };
}

/** The wall data with dead or moved tiles stripped; null when nothing changed. */
function stripTiles(data: PaneDataByKind["terminals"], gone: (id: string) => boolean): PaneDataByKind["terminals"] | null {
  if (!data.tiles.some(gone) && !data.pinned.some(gone) && !(data.zoomed && gone(data.zoomed))) return null;
  const tiles = data.tiles.filter((t) => !gone(t));
  return {
    tiles,
    focus: clamp(data.focus, 0, Math.max(0, tiles.length - 1)),
    zoomed: data.zoomed && !gone(data.zoomed) ? data.zoomed : null,
    pinned: data.pinned.filter((t) => !gone(t)),
  };
}

/** Strip tiles across every wall of the set (tabs and closed stack); walls
 *  left empty close, collapsing their splits. */
function stripSetTiles(set: TabSet, gone: (id: string) => boolean): TabSet {
  let next = set;
  for (const { pane } of panesOfKind(set, "terminals")) {
    const data = stripTiles(pane.data, gone);
    if (!data) continue;
    if (data.tiles.length === 0) {
      // A wall with nothing left is not worth a ⌘⇧T.
      next = dropPane(next, pane.id, false);
    } else {
      next = { ...next, panes: { ...next.panes, [pane.id]: { ...pane, data } } };
    }
  }
  const closed = next.closed.map((entry) => {
    let changed = false;
    const panes = entry.panes.map((p) => {
      if (p.kind !== "terminals") return p;
      const data = stripTiles(p.data, gone);
      if (!data) return p;
      changed = true;
      return { ...p, data };
    });
    return changed ? { ...entry, panes } : entry;
  });
  return closed.some((e, i) => e !== next.closed[i]) ? { ...next, closed } : next;
}

/** Put `ptyId` on a wall in `set`: the wall that has it, else one with room
 *  (the active tab's first), else a new Terminals tab. Focuses the tile. */
function showOnWall(set: TabSet, ptyId: string, ids: { tabId?: string; paneId?: string }): TabSet {
  const walls = panesOfKind(set, "terminals");
  const holder = walls.find(({ pane }) => pane.data.tiles.includes(ptyId));
  if (holder) {
    const { tab, pane } = holder;
    const data = {
      ...pane.data,
      focus: pane.data.tiles.indexOf(ptyId),
      zoomed: pane.data.zoomed === ptyId ? ptyId : null,
    };
    return {
      ...set,
      activeTabId: tab.id,
      tabs: { ...set.tabs, [tab.id]: { ...tab, focusedPaneId: pane.id } },
      panes: { ...set.panes, [pane.id]: { ...pane, data } },
    };
  }
  const room = walls.find(({ pane }) => pane.data.tiles.length < MAX_WALL_TILES);
  if (room) {
    const { tab, pane } = room;
    const tiles = [...pane.data.tiles, ptyId];
    const data = { ...pane.data, tiles, focus: tiles.length - 1, zoomed: null };
    return {
      ...set,
      activeTabId: tab.id,
      tabs: { ...set.tabs, [tab.id]: { ...tab, focusedPaneId: pane.id } },
      panes: { ...set.panes, [pane.id]: { ...pane, data } },
    };
  }
  return addTab(set, { kind: "terminals", data: { tiles: [ptyId], focus: 0, zoomed: null, pinned: [] } }, ids).set;
}

/** The ptys `key` owns that are not stowed. */
function ownedPtys(state: WorkbenchState, key: SessionKey): string[] {
  return Object.keys(state.owners).filter((pty) => state.owners[pty] === key && !state.stowed.includes(pty));
}

/** `set`, remembering that `agent` has had its default Agent tab. */
function markAgentFilled(set: TabSet, agent: string): TabSet {
  const filled = set.agentsFilled ?? [];
  if (filled.includes(agent)) return set;
  return { ...set, agentsFilled: [...filled, agent].slice(-AGENTS_FILLED_CAP) };
}

/** Whether `tabId` is Home's own door with no other tab on the strip. */
function isRestingHome(set: TabSet, tabId: string): boolean {
  const { root } = set.tabs[tabId];
  const door = isSplit(root) ? null : set.panes[root.pane];
  return door?.kind === "door" && door.data.draftKey === DEFAULT_DOOR_DRAFT_KEY && !set.order.some((id) => id !== tabId && !set.tabs[id].docked);
}

/** Whether the strip has nothing to show for `set` (the drawer's docked walls
 *  are not in it). */
function isBare(set: TabSet): boolean {
  return !set.order.some((id) => !set.tabs[id]?.docked);
}

/** A set's default tabs, filled ONCE: when the set is created, and when a
 *  new agent terminal binds to it for the first time. Called on every
 *  session switch and every terminal-list change, so it must not undo the
 *  user: an agent the set has already given a tab (`agentsFilled`) gets no
 *  second one after they close it with ⌘W, and a set whose tabs were all
 *  closed is filled again only by opening it (`selectSession`), never from
 *  the background (`ensureDefaults`). */
function fillDefaults(
  state: WorkbenchState,
  key: SessionKey,
  defaults: DefaultsContext | undefined,
  tabIds: readonly string[] | undefined,
  paneIds: readonly string[] | undefined,
): WorkbenchState {
  let set = setOf(state, key) ?? emptyTabSet();
  let n = 0;
  const ids = () => {
    const i = n++;
    return { tabId: tabIds?.[i], paneId: paneIds?.[i] };
  };
  // A launch IS its agent terminal; when nothing says which, the one the
  // set owns is it (a refill after its last tab closed).
  const agent = defaults?.agentTerminalId ?? (launchIdOf(key) ? (ownedPtys(state, key)[0] ?? null) : null);
  const sessionId = sessionIdOf(key);
  const filledBefore = agent !== null && (set.agentsFilled ?? []).includes(agent);
  if (isBare(set)) {
    if (key === HOME_KEY) {
      set = addTab(set, { kind: "door", data: { draftKey: defaults?.draftKey ?? DEFAULT_DOOR_DRAFT_KEY } }, ids()).set;
    } else if (sessionId) {
      set = addTab(set, { kind: "plan", data: { sessionId, version: null } }, ids()).set;
      if (agent && !filledBefore) set = addTab(set, { kind: "chat", data: { source: "agent", terminalId: agent, sessionId } }, ids(), undefined, false).set;
      const tiles = ownedPtys(state, key).filter((p) => p !== agent).slice(0, MAX_WALL_TILES);
      if (tiles.length && !panesOfKind(set, "terminals").length) set = addTab(set, { kind: "terminals", data: { tiles, focus: 0, zoomed: null, pinned: [] } }, ids(), undefined, false).set;
    } else if (launchIdOf(key) && agent) {
      set = addTab(set, { kind: "chat", data: { source: "agent", terminalId: agent, sessionId: null } }, ids()).set;
    }
    if (agent && (sessionId || launchIdOf(key))) set = markAgentFilled(set, agent);
  } else if (agent && (sessionId || launchIdOf(key)) && !filledBefore) {
    // A terminal binding to the set for the first time: an Agent tab joins
    // the strip (not activated: nothing moves under the user). Once.
    const chats = panesOfKind(set, "chat");
    const has = chats.some(({ pane }) => pane.data.source === "agent" && pane.data.terminalId === agent);
    // A restore or an automatic resume brings the session's agent back in a
    // fresh PTY: the session's own Agent pane follows it there — the same
    // tab, now on the new terminal — rather than a second Agent tab per
    // resume. A fork's pane (no session of its own yet) is not this agent's.
    const own = !has && sessionId
      ? chats.find(({ pane }) => pane.data.source === "agent" && pane.data.sessionId === sessionId)?.pane
      : undefined;
    if (own && own.data.source === "agent") {
      set = { ...set, panes: { ...set.panes, [own.id]: { ...own, data: { ...own.data, terminalId: agent } } } };
    } else if (!has) set = addTab(set, { kind: "chat", data: { source: "agent", terminalId: agent, sessionId } }, ids(), undefined, false).set;
    set = markAgentFilled(set, agent);
  }
  if (!set.activeTabId && set.order.length) set = { ...set, activeTabId: set.order[0] };
  let next = state;
  if (agent && state.owners[agent] !== key) next = { ...next, owners: { ...next.owners, [agent]: key } };
  return set === state.sets[key] ? next : putSet(next, key, set);
}

/** The stage never shows nothing, however the last tab of the strip went (a
 *  close, a wall's last tile, a pane dragged out, a prune). Home grows a door
 *  back. A session's or a launch's own set gives way to Home and stays bare
 *  behind the strip: what you closed is not put back under you. Its ⌘⇧T
 *  entry goes to Home with it, naming the set it returns to. */
function settleBare(before: WorkbenchState, state: WorkbenchState): WorkbenchState {
  let next = state;
  const key = state.activeKey;
  const set = state.sets[key];
  const was = before.sets[key];
  // A launch's set can be on screen before its agent has a tab: that one is
  // waiting, not closed.
  if (key !== HOME_KEY && set && isBare(set) && (sessionIdOf(key) || (was && !isBare(was)))) {
    const home = state.sets[HOME_KEY] ?? emptyTabSet();
    const last = set.closed[set.closed.length - 1];
    const moved = last && last !== was?.closed[was.closed.length - 1] ? last : null;
    next = {
      ...state,
      activeKey: HOME_KEY,
      mru: mruFront(state.mru, HOME_KEY),
      sets: {
        ...state.sets,
        [key]: moved ? { ...set, closed: set.closed.slice(0, -1) } : set,
        [HOME_KEY]: moved ? { ...home, closed: closedPush(home.closed, { ...moved, from: key }) } : home,
      },
    };
  }
  const home = next.sets[HOME_KEY];
  return home && isBare(home) ? fillDefaults(next, HOME_KEY, undefined, undefined, undefined) : next;
}

/** Make `key` the owner of `ptyId` and show it there. One attachment per
 *  PTY holds: the tile leaves every other set's wall first. */
function takeTerminal(state: WorkbenchState, key: SessionKey, ptyId: string, ids: { tabId?: string; paneId?: string }): WorkbenchState {
  const gone = (id: string) => id === ptyId;
  let sets = state.sets;
  for (const k of Object.keys(state.sets) as SessionKey[]) {
    if (k === key) continue;
    const set = state.sets[k];
    if (!set) continue;
    const stripped = stripSetTiles(set, gone);
    if (stripped !== set) sets = { ...sets, [k]: stripped };
  }
  const next: WorkbenchState = {
    ...state,
    sets,
    owners: { ...state.owners, [ptyId]: key },
    stowed: state.stowed.filter((p) => p !== ptyId),
  };
  const set = setOf(next, key) ?? emptyTabSet();
  return putSet(next, key, showOnWall(set, ptyId, ids));
}

/** Data a kind can open with when none is given; undefined means the kind
 *  needs explicit data (a file, a chat room, a draft, a review). A plan is
 *  the set's own session, so a plan set has one and Home has none. */
function defaultData(kind: PaneKind, paneId: string, key: SessionKey): PaneDataByKind[PaneKind] | undefined {
  switch (kind) {
    case "door":
      return { draftKey: doorDraftKey(paneId) };
    case "plan": {
      const sessionId = sessionIdOf(key);
      return sessionId ? { sessionId, version: null } : undefined;
    }
    case "browser":
      return { workspace: "regular" };
    case "terminals":
      return { tiles: [], focus: 0, zoomed: null, pinned: [] };
    case "servers":
    case "memory":
      return {};
    default:
      return undefined;
  }
}

/** Whether `openSurface(kind)` with no data means this pane: a chat surface
 *  is a companion room (never the session's own agent chat, which is the
 *  dock's), a plan surface is the set's own session; other kinds are one of
 *  a kind. */
function isSurfacePane(pane: AnyPane, key: SessionKey): boolean {
  if (pane.kind === "chat") return pane.data.source === "companion";
  if (pane.kind === "plan") return pane.data.sessionId === sessionIdOf(key);
  return true;
}

/** The pane in `set` that `init` means for `openInActive`, with its tab. */
function matchingPane(set: TabSet, init: PaneInit): { tab: Tab; pane: AnyPane } | null {
  const same = (pane: AnyPane): boolean => {
    if (pane.kind !== init.kind) return false;
    if (pane.kind === "plan" && init.kind === "plan") return pane.data.sessionId === init.data.sessionId;
    if (pane.kind === "chat" && init.kind === "chat") {
      if (pane.data.source === "agent" && init.data.source === "agent") return pane.data.terminalId === init.data.terminalId;
      if (pane.data.source === "companion" && init.data.source === "companion") return pane.data.companionId === init.data.companionId;
      return false;
    }
    return sameData(pane.data, init.data);
  };
  const order = set.activeTabId ? [set.activeTabId, ...set.order.filter((id) => id !== set.activeTabId)] : set.order;
  for (const tabId of order) {
    const tab = set.tabs[tabId];
    if (!tab) continue;
    for (const id of paneIdsOf(tab.root)) {
      const pane = set.panes[id];
      if (pane && same(pane)) return { tab, pane };
    }
  }
  return null;
}

/** The index of the tab holding `sessionId`'s Agent pane in `set`, or -1. */
function agentTabIndex(set: TabSet, sessionId: string): number {
  return set.order.findIndex((tabId) => {
    const tab = set.tabs[tabId];
    return !!tab && paneIdsOf(tab.root).some((id) => {
      const pane = set.panes[id];
      return pane?.kind === "chat" && pane.data.source === "agent" && pane.data.sessionId === sessionId;
    });
  });
}

/** `set` without the panes `drop` names (their tabs close when emptied,
 *  remembered for ⌘⇧T like any closed tab). */
function dropPanesWhere(set: TabSet, drop: (pane: AnyPane) => boolean): TabSet {
  let next = set;
  for (const pane of Object.values(set.panes)) if (drop(pane)) next = dropPane(next, pane.id, true);
  return next;
}

// ── The reducer ────────────────────────────────────────────────────────────

export function reduce(state: WorkbenchState, action: WorkbenchAction): WorkbenchState {
  let next = reduceAction(state, action);
  if (next !== state) next = settleBare(state, dockAutomaticWalls(next));
  if (action.type === "revealTerminal") {
    const wall = Object.values(next.sets).flatMap(set => set ? Object.values(set.panes) : []).find(p => p.kind === "terminals" && p.data.tiles.includes(action.ptyId));
    const previous = state.sets[state.activeKey];
    const current = next.sets[state.activeKey];
    const docked = !!wall && Object.values(next.sets).some(set => set && Object.values(set.tabs).some(tab => tab.docked && paneIdsOf(tab.root).includes(wall.id)));
    if (docked && previous?.activeTabId && current?.tabs[previous.activeTabId]) next = { ...next, activeKey: state.activeKey, sets: { ...next.sets, [state.activeKey]: { ...current, activeTabId: previous.activeTabId } } };
    if (wall && docked) next = { ...next, drawer: { open: true, maximized: next.drawer?.maximized ?? false, height: next.drawer?.height ?? 280, paneId: wall.id, scope: drawerScope(next) } };
  }
  // The launch's last tab went to the drawer and left Home on screen: the
  // drawer it opened is Home's now.
  if (action.type === "demoteAgent" && next !== state && next.drawer?.open) next = { ...next, drawer: { ...next.drawer, scope: drawerScope(next) } };
  if (action.type === "openSurface" && action.kind === "terminals") {
    next = { ...next, drawer: { open: true, height: next.drawer?.height ?? 280, maximized: next.drawer?.maximized ?? false, scope: drawerScope(next) } };
  }
  if (["promoteTerminal", "selectSession", "ensureDefaults", "rekeySession", "openInActive", "openSurface", "followAgent"].includes(action.type)) next = joinSessionViews(next);
  const set = next.sets[next.activeKey];
  for (const key of Object.keys(next.sets) as SessionKey[]) {
    const current = next.sets[key]!;
    const normalized = normalizeWorkTabs(current);
    if (normalized !== current) next = { ...next, sets: { ...next.sets, [key]: normalized } };
  }
  if (set) {
    const current = next.sets[next.activeKey]!;
    const revealed = revealFocusedViews(current);
    if (revealed !== current) next = { ...next, sets: { ...next.sets, [next.activeKey]: revealed } };
  }
  return next;
}

function reduceAction(state: WorkbenchState, action: WorkbenchAction): WorkbenchState {
  switch (action.type) {
    case "attachWorkView": return attachWorkView(state, action, newId);
    case "setAgentView": {
      const key = keyOf(state, action.key);
      const set = setOf(state, key);
      const pane = set?.panes[action.paneId];
      if (!set || pane?.kind !== "chat" || pane.data.source !== "agent" || pane.data.view === action.view) return state;
      return putSet(state, key, { ...set, panes: { ...set.panes, [pane.id]: { ...pane, data: { ...pane.data, view: action.view } } } });
    }
    case "expandView":
    case "collapseView": {
      const key = keyOf(state, action.key);
      const set = setOf(state, key);
      const tab = set && (action.paneId ? tabHolding(set, action.paneId) : action.type === "collapseView" && action.tabId ? set.tabs[action.tabId] : activeTabOf(set));
      if (!set || !tab) return state;
      const group = groupOf(tab.root, action.paneId ?? tab.focusedPaneId);
      const paneId = action.type === "expandView" ? action.paneId : group?.session ?? (!isSplit(tab.root) ? tab.home : undefined);
      if (!paneId || !paneIdsOf(tab.root).includes(paneId)) return state;
      return putSet(state, key, { ...set, activeTabId: tab.id, tabs: { ...set.tabs, [tab.id]: { ...tab, root: group?.session ? mapSession(tab.root, group.session, paneId) : revealSessionView(tab.root, paneId), focusedPaneId: paneId, zoomed: tab.zoomed ? paneId : undefined } } });
    }
    case "extractTerminal": {
      const stripped = Object.fromEntries(Object.entries(state.sets).map(([key, set]) => [key, set && stripSetTiles(set, id => id === action.terminalId)]));
      const next = { ...state, sets: stripped };
      return reduceAction(next, { type: "openTab", pane: { kind: "terminals", data: { tiles: [action.terminalId], focus: 0, zoomed: null, pinned: [] }, titleOverride: action.title || "Terminal" } });
    }
    case "linkConversation": {
      let next = state;
      for (const key of Object.keys(state.sets) as SessionKey[]) {
        const set = next.sets[key]!;
        const chat = Object.values(set.panes).find(p => p.kind === "chat" && p.data.source === "companion" && p.data.companionId === action.companionId);
        if (!chat || chat.kind !== "chat") continue;
        next = putSet(next, key, { ...set, panes: { ...set.panes, [chat.id]: { ...chat, data: { ...chat.data, sessionId: action.sessionId } } } });
        if (!action.quiet && !Object.values(set.panes).some(p => p.kind === "plan" && p.data.sessionId === action.sessionId)) next = reduceAction(next, { type: "openTab", key, pane: { kind: "plan", data: { sessionId: action.sessionId, version: null } }, activate: false });
      }
      return joinSessionViews(next);
    }
    case "promoteTerminal": {
      const key = state.owners[action.terminalId];
      if (!key) return state; // Only the managed PTY fleet, never headless helpers.
      if (Object.values(state.sets).some(set => set && Object.values(set.panes).some(p => p.kind === "chat" && p.data.source === "agent" && p.data.terminalId === action.terminalId))) return state;
      const result = reduceAction(state, { type: "openTab", key, pane: { kind: "chat", data: { source: "agent", terminalId: action.terminalId, sessionId: sessionIdOf(key) } } });
      return result.activeKey === key ? result : { ...result, activeKey: state.activeKey };
    }
    case "demoteAgent": {
      const key = (Object.keys(state.sets) as SessionKey[]).find(key => state.sets[key]?.panes[action.paneId]);
      const pane = key && state.sets[key]?.panes[action.paneId];
      if (!key || !pane || pane.kind !== "chat" || pane.data.source !== "agent") return state;
      const next = putSet(state, key, dropPane(state.sets[key]!, pane.id, false));
      return reduce(next, { type: "revealTerminal", ptyId: pane.data.terminalId });
    }
    case "placePane": return placePane(state, action.paneId, action.targetId, action.edge);
    case "drawer": {
      const { type: _type, ...changes } = action;
      return { ...state, drawer: { open: state.drawer?.open ?? false, maximized: state.drawer?.maximized ?? false, height: state.drawer?.height ?? 280, ...state.drawer, ...changes, scope: drawerScope(state) } };
    }
    case "dockPane": {
      const key = (Object.keys(state.sets) as SessionKey[]).find(k => state.sets[k]?.panes[action.paneId]);
      if (!key) return state;
      let next = state;
      let set = next.sets[key]!;
      let tab = tabHolding(set, action.paneId);
      if (!tab || set.panes[action.paneId]?.kind !== "terminals") return state;
      if (isSplit(tab.root)) {
        next = reduceAction(next, { type: "movePaneToTab", key, paneId: action.paneId });
        set = next.sets[key]!;
        tab = tabHolding(set, action.paneId)!;
      }
      const tabs = { ...set.tabs, [tab.id]: { ...tab, docked: action.docked } };
      // Leaving the strip is a close to the strip: the neighbour takes its
      // place, and docking a wall you are not on moves nothing.
      const shown = !action.docked ? tab.id : set.activeTabId === tab.id ? neighbourTab(set.order, tabs, set.order.indexOf(tab.id)) : set.activeTabId;
      next = { ...next, sets: { ...next.sets, [key]: { ...set, tabs, activeTabId: shown } } };
      if (!action.docked) {
        if (key !== state.activeKey) next = reduceAction(next, { type: "moveTab", from: key, to: state.activeKey, tabId: tab.id });
        return next;
      }
      return { ...next, drawer: { ...next.drawer, open: true, maximized: next.drawer?.maximized ?? false, height: next.drawer?.height ?? 280, paneId: action.paneId, scope: drawerScope(next) } };
    }
    case "sessionView": {
      const set = state.sets[state.activeKey];
      const tab = set && activeTabOf(set);
      if (!set || !tab) return state;
      if (action.paneId && !paneIdsOf(tab.root).includes(action.paneId)) return state;
      const root = mapSession(tab.root, action.session, action.paneId);
      return putSet(state, state.activeKey, { ...set, tabs: { ...set.tabs, [tab.id]: { ...tab, root, focusedPaneId: action.paneId ?? tab.focusedPaneId, zoomed: undefined, autoZoomed: undefined } } });
    }
    case "selectSession": {
      const next = fillDefaults(state, action.key, action.defaults, undefined, undefined);
      if (next.activeKey === action.key && next.mru[0] === action.key) return next;
      return { ...next, activeKey: action.key, mru: mruFront(next.mru, action.key) };
    }

    case "ensureDefaults": {
      const set = setOf(state, action.key);
      const agent = action.defaults?.agentTerminalId;
      // Emptied by the user (a plan's set always starts with its Plan, a
      // launch's with its Agent): only the ownership is news.
      if (set && isBare(set) && (sessionIdOf(action.key) || set.agentsFilled?.length)) {
        return agent && state.owners[agent] !== action.key ? { ...state, owners: { ...state.owners, [agent]: action.key } } : state;
      }
      return fillDefaults(state, action.key, action.defaults, action.tabIds, action.paneIds);
    }

    case "rekeySession": {
      const { from, to } = action;
      const old = sessionIdOf(from);
      if (from === to) return state;
      // A plan back under a new id: its panes follow, open or closed, in every
      // set. None of what a launch's plan opens for itself below is for it.
      if (old) {
        const sets = JSON.stringify(state.sets).split(`"sessionId":"${old}"`).join(`"sessionId":"${sessionIdOf(to)}"`).split(`"from":"${from}"`).join(`"from":"${to}"`);
        state = { ...state, sets: JSON.parse(sets) as WorkbenchState["sets"] };
      }
      const moving = setOf(state, from);
      if (!moving) return state;
      const sessionId = old ? null : sessionIdOf(to);
      // The launch's panes learn their session: the agent's chat binds, and
      // the door that launched it — the first door in the strip, exactly
      // one — becomes the Plan tab in place. Any other door stays a door.
      const firstDoor = moving.order.flatMap((tabId) => paneIdsOf(moving.tabs[tabId]?.root ?? { pane: "" })).find((id) => moving.panes[id]?.kind === "door");
      const panes: Record<string, AnyPane> = {};
      let hasPlan = false;
      let planTabId: string | null = null;
      for (const [id, pane] of Object.entries(moving.panes)) {
        if (pane.kind === "chat" && pane.data.source === "agent" && pane.data.sessionId === null && sessionId) {
          panes[id] = { ...pane, data: { ...pane.data, sessionId } };
        } else if (pane.kind === "door" && id === firstDoor && sessionId) {
          panes[id] = { id, kind: "plan", data: { sessionId, version: null } };
          hasPlan = true;
          planTabId = tabHolding(moving, id)?.id ?? null;
        } else {
          if (pane.kind === "plan") hasPlan = true;
          panes[id] = pane;
        }
      }
      let merged: TabSet = { ...moving, panes };
      const existing = setOf(state, to);
      if (existing) {
        // A set already waits under the new key: the launch's tabs follow it.
        merged = {
          ...existing,
          order: [...existing.order, ...merged.order.filter((id) => !existing.tabs[id])],
          tabs: { ...existing.tabs, ...merged.tabs },
          panes: { ...existing.panes, ...merged.panes },
          closed: [...existing.closed, ...merged.closed].slice(-CLOSED_CAP),
          activeTabId: existing.activeTabId ?? merged.activeTabId,
        };
        // Both halves' filled agents: the launch's own agent is the plan's.
        for (const agent of moving.agentsFilled ?? []) merged = markAgentFilled(merged, agent);
        hasPlan = hasPlan || panesOfKind(existing, "plan").length > 0;
      }
      if (!hasPlan && sessionId) {
        const added = addTab(merged, { kind: "plan", data: { sessionId, version: null } }, { tabId: action.planTabId }, 0, false);
        merged = added.set;
        planTabId = added.tabId;
      }
      // D1: the plan arriving is what the user was waiting for, so when they
      // are looking at this set the Plan tab is selected; on another set it
      // lands without moving anything under them.
      if (planTabId && state.activeKey === from && action.activate !== false) merged = { ...merged, activeTabId: planTabId };
      const sets: WorkbenchState["sets"] = { ...state.sets, [to]: merged };
      delete sets[from];
      // D29: the launch's Agent pane may also be a tab in another set (a
      // sidebar row opened it there). It learns its session too, and in the
      // set on screen the plan arrives beside it: a Plan tab just before
      // the Agent tab, in front only when the Agent tab was (D1's rule, for
      // the tab the user is looking at).
      const agents = new Set(Object.values(moving.panes).flatMap((pane) => (pane.kind === "chat" && pane.data.source === "agent" && pane.data.sessionId === null ? [pane.data.terminalId] : [])));
      if (sessionId && agents.size) {
        for (const k of Object.keys(sets) as SessionKey[]) {
          if (k === to) continue;
          const other = sets[k];
          if (!other) continue;
          let changed = false;
          const panes: Record<string, AnyPane> = {};
          for (const [id, pane] of Object.entries(other.panes)) {
            if (pane.kind === "chat" && pane.data.source === "agent" && pane.data.sessionId === null && agents.has(pane.data.terminalId)) {
              panes[id] = { ...pane, data: { ...pane.data, sessionId } };
              changed = true;
            } else panes[id] = pane;
          }
          if (!changed) continue;
          let updated: TabSet = { ...other, panes };
          if (!action.quiet && !Object.values(updated.panes).some((pane) => pane.kind === "plan" && pane.data.sessionId === sessionId)) {
            const at = agentTabIndex(updated, sessionId);
            const looking = action.activate !== false && k === state.activeKey && at >= 0 && updated.order[at] === updated.activeTabId;
            updated = addTab(updated, { kind: "plan", data: { sessionId, version: null } }, {}, at >= 0 ? at : undefined, looking).set;
          }
          sets[k] = withRecent(other, updated);
        }
      }
      const owners: Record<string, SessionKey> = {};
      for (const [pty, owner] of Object.entries(state.owners)) owners[pty] = owner === from ? to : owner;
      const mru = state.mru.map((k) => (k === from ? to : k)).filter((k, i, all) => all.indexOf(k) === i);
      return {
        ...state,
        sets,
        owners,
        mru,
        activeKey: state.activeKey === from ? to : state.activeKey,
      };
    }

    case "openTab": {
      const key = keyOf(state, action.key);
      const set = setOf(state, key) ?? emptyTabSet();
      const added = addTab(set, action.pane, { tabId: action.tabId, paneId: action.paneId }, action.at, action.activate ?? true);
      const next = action.pane.kind === "terminals" ? { ...added.set, tabs: { ...added.set.tabs, [added.tabId]: { ...added.set.tabs[added.tabId], docked: false } } } : added.set;
      return putSet(state, key, next);
    }

    case "closeTab": {
      const key = keyOf(state, action.key);
      const set = setOf(state, key);
      if (!set || !set.tabs[action.tabId]) return state;
      // Home's own door, alone on the strip: closing it would only grow the
      // same door back, and leave a closed door for ⌘⇧T ahead of the tab
      // it should bring back.
      if (key === HOME_KEY && isRestingHome(set, action.tabId)) return state;
      return putSet(state, key, removeTab(set, action.tabId, true, action.back));
    }

    case "reopenClosed": {
      const key = keyOf(state, action.key);
      const set = setOf(state, key);
      if (!set || set.closed.length === 0) return state;
      const raw = set.closed[set.closed.length - 1];
      // The last tab of a set that gave way to Home (`settleBare`): back into
      // that set, on screen again. One since gone leaves the tab here.
      const { from, ...own } = raw;
      const origin = from && from !== key ? state.sets[from] : null;
      if (from && origin) {
        // Its plan came back from the sidebar meanwhile: that tab, not a twin.
        const plan = own.panes.length === 1 && own.panes[0].kind === "plan" ? own.panes[0].data.sessionId : null;
        const open = plan && Object.values(origin.panes).find((pane) => pane.kind === "plan" && pane.data.sessionId === plan);
        const holder = open && tabHolding(origin, open.id);
        if (holder) {
          const sets = { ...state.sets, [key]: { ...set, closed: set.closed.slice(0, -1) }, [from]: { ...origin, activeTabId: holder.id } };
          return { ...state, activeKey: from, mru: mruFront(state.mru, from), sets };
        }
        const sets = { ...state.sets, [key]: { ...set, closed: set.closed.slice(0, -1) }, [from]: { ...origin, closed: closedPush(origin.closed, own) } };
        return reduceAction({ ...state, activeKey: from, mru: mruFront(state.mru, from), sets }, { type: "reopenClosed", key: from });
      }
      // A wall closed with "Keep running" comes back with the terminals it
      // kept that still are: alive and on no other wall since (`stowed`).
      // One that was put back elsewhere stays there (one tile per PTY); a
      // wall left with none closes again, and a tab left with nothing is
      // skipped for the one before it.
      const back = new Set<string>();
      const entryPanes: AnyPane[] = [];
      let root: LayoutNode | null = raw.tab.root;
      for (const pane of raw.panes) {
        if (pane.kind !== "terminals") {
          entryPanes.push(pane);
          continue;
        }
        const data = stripTiles(pane.data, (id) => !state.stowed.includes(id)) ?? pane.data;
        if (data.tiles.length === 0) {
          root = root && removePane(root, pane.id);
          continue;
        }
        data.tiles.forEach((id) => back.add(id));
        entryPanes.push({ ...pane, data });
      }
      if (!root) return reduce(putSet(state, key, { ...set, closed: set.closed.slice(0, -1) }), action);
      const kept = paneIdsOf(root);
      const entry: ClosedTab = {
        ...raw,
        panes: entryPanes,
        tab: { ...raw.tab, root, focusedPaneId: kept.includes(raw.tab.focusedPaneId) ? raw.tab.focusedPaneId : kept[0] },
      };
      // The ids may be live again (a tab reopened twice): mint fresh ones then.
      const taken = (id: string) => Boolean(set.tabs[id] || set.panes[id]);
      const paneMap = new Map<string, string>();
      const panes = { ...set.panes };
      for (const pane of entry.panes) {
        const id = taken(pane.id) ? newId("pane") : pane.id;
        paneMap.set(pane.id, id);
        panes[id] = { ...pane, id } as AnyPane;
      }
      const remap = (node: LayoutNode): LayoutNode =>
        isSplit(node) ? { ...node, session: node.session ? paneMap.get(node.session) ?? node.session : undefined, selected: node.selected ? paneMap.get(node.selected) ?? node.selected : undefined, children: node.children.map(remap) } : { pane: paneMap.get(node.pane) ?? node.pane };
      const tabId = taken(entry.tab.id) ? newId("tab") : entry.tab.id;
      const tab: Tab = {
        ...entry.tab,
        home: entry.tab.home ? paneMap.get(entry.tab.home) ?? entry.tab.home : undefined,
        zoomed: entry.tab.zoomed ? paneMap.get(entry.tab.zoomed) ?? entry.tab.zoomed : undefined,
        id: tabId,
        root: remap(entry.tab.root),
        focusedPaneId: paneMap.get(entry.tab.focusedPaneId) ?? entry.tab.focusedPaneId,
      };
      const order = set.order.slice();
      order.splice(clamp(entry.index, 0, order.length), 0, tabId);
      const reopened = putSet(state, key, {
        ...set,
        order,
        activeTabId: tabId,
        tabs: { ...set.tabs, [tabId]: tab },
        panes,
        closed: set.closed.slice(0, -1),
      });
      if (back.size === 0) return reopened;
      const owners = { ...reopened.owners };
      back.forEach((id) => (owners[id] = key));
      return { ...reopened, owners, stowed: reopened.stowed.filter((id) => !back.has(id)) };
    }

    case "selectTab": {
      const key = keyOf(state, action.key);
      const set = setOf(state, key);
      if (!set || !set.tabs[action.tabId] || set.activeTabId === action.tabId) return state;
      return putSet(state, key, { ...set, activeTabId: action.tabId });
    }

    case "selectTabIndex": {
      const key = keyOf(state, action.key);
      const set = setOf(state, key);
      const order = set?.order.filter(id => !set.tabs[id]?.docked) ?? [];
      if (!set || order.length === 0) return state;
      const index = action.index < 0 || action.index >= order.length ? order.length - 1 : action.index;
      const tabId = order[index];
      return set.activeTabId === tabId ? state : putSet(state, key, { ...set, activeTabId: tabId });
    }

    case "cycleTab": {
      const key = keyOf(state, action.key);
      const set = setOf(state, key);
      const order = set?.order.filter(id => !set.tabs[id]?.docked) ?? [];
      if (!set || order.length < 2) return state;
      const i = Math.max(0, order.indexOf(set.activeTabId ?? ""));
      const n = order.length;
      const tabId = order[(((i + action.delta) % n) + n) % n];
      return putSet(state, key, { ...set, activeTabId: tabId });
    }

    case "reorderTab": {
      const key = keyOf(state, action.key);
      const set = setOf(state, key);
      if (!set || !set.tabs[action.tabId]) return state;
      const order = set.order.filter((id) => id !== action.tabId);
      order.splice(clamp(action.to, 0, order.length), 0, action.tabId);
      if (order.every((id, i) => id === set.order[i])) return state;
      return putSet(state, key, { ...set, order });
    }

    case "splitPane": {
      const key = keyOf(state, action.key);
      const set = setOf(state, key);
      const tab = set && tabHolding(set, action.paneId);
      if (!set || !tab) return state;
      const path = workPath(tab.root, action.paneId);
      if (!path) return state;
      const paneId = action.newPaneId ?? newId("pane");
      const pane = makePane(action.pane, paneId);
      const root = insertBeside(tab.root, path, action.direction, { pane: paneId }, action.before ?? false);
      // D40: no room at this window for every pane at its minimum (a door's
      // one-row composer above all) — the split is refused.
      if (action.room !== undefined && layoutMinWidth(root, { ...set.panes, [paneId]: pane }) > action.room) return state;
      return putSet(state, key, {
        ...set,
        activeTabId: tab.id,
        panes: { ...set.panes, [paneId]: pane },
        tabs: { ...set.tabs, [tab.id]: { ...tab, root, focusedPaneId: paneId } },
      });
    }

    case "closePane": {
      const key = keyOf(state, action.key);
      const set = setOf(state, key);
      if (!set || !set.panes[action.paneId]) return state;
      return putSet(state, key, dropPane(set, action.paneId));
    }

    case "replacePreview": {
      const key = keyOf(state, action.key);
      const set = setOf(state, key) ?? emptyTabSet();
      const tab = (action.tabId && set.tabs[action.tabId]) || activeTabOf(set);
      const previewId = tab ? paneIdsOf(tab.root).find((id) => set.panes[id]?.preview) : undefined;
      if (tab && previewId) {
        const pane = makePane({ ...action.pane, preview: true } as PaneInit, previewId);
        return putSet(state, key, {
          ...set,
          activeTabId: tab.id,
          panes: { ...set.panes, [previewId]: pane },
          tabs: { ...set.tabs, [tab.id]: { ...tab, focusedPaneId: previewId } },
        });
      }
      const at = tab ? set.order.indexOf(tab.id) + 1 : undefined;
      const { set: next } = addTab(set, { ...action.pane, preview: true } as PaneInit, { tabId: action.tabId && !set.tabs[action.tabId] ? action.tabId : undefined, paneId: action.paneId }, at);
      return putSet(state, key, next);
    }

    case "pinPane": {
      const key = keyOf(state, action.key);
      const set = setOf(state, key);
      const pane = set?.panes[action.paneId];
      if (!set || !pane || !pane.preview) return state;
      const pinned = { ...pane } as AnyPane;
      delete pinned.preview;
      return putSet(state, key, { ...set, panes: { ...set.panes, [action.paneId]: pinned } });
    }

    case "openFile": {
      const key = keyOf(state, action.key);
      const set = setOf(state, key) ?? emptyTabSet();
      // The reveal nonce comes with the action: the reducer stays pure.
      const data: PaneDataByKind["file"] =
        action.line && action.line > 0
          ? { path: action.path, line: action.line, ...(action.at !== undefined ? { at: action.at } : {}) }
          : { path: action.path };
      const open = panesOfKind(set, "file").find(({ pane }) => pane.data.path === action.path);
      if (open) {
        const { tab, pane } = open;
        const next = { ...pane, data: action.line && action.line > 0 ? data : pane.data } as AnyPane;
        if (action.mode !== "preview") delete next.preview;
        const same = set.activeTabId === tab.id && tab.focusedPaneId === pane.id && next.data === pane.data && !!next.preview === !!pane.preview;
        if (same) return state;
        return putSet(state, key, {
          ...set,
          activeTabId: tab.id,
          panes: { ...set.panes, [pane.id]: next },
          tabs: { ...set.tabs, [tab.id]: { ...tab, focusedPaneId: pane.id } },
        });
      }
      if (action.mode === "tab") {
        const tab = activeTabOf(set);
        const { set: next } = addTab(set, { kind: "file", data }, {}, tab ? set.order.indexOf(tab.id) + 1 : undefined);
        return putSet(state, key, next);
      }
      const previewed = reduce(state, { type: "replacePreview", key, pane: { kind: "file", data } });
      if (action.mode === "preview") return previewed;
      const pset = setOf(previewed, key);
      const ptab = pset && activeTabOf(pset);
      return ptab ? reduce(previewed, { type: "pinPane", key, paneId: ptab.focusedPaneId }) : previewed;
    }

    case "renamePane": {
      const key = keyOf(state, action.key);
      const set = setOf(state, key);
      const pane = set?.panes[action.paneId];
      if (!set || !pane) return state;
      const title = action.title.trim();
      if ((pane.titleOverride ?? "") === title) return state;
      const next = { ...pane } as AnyPane;
      if (title) next.titleOverride = title;
      else delete next.titleOverride;
      return putSet(state, key, { ...set, panes: { ...set.panes, [action.paneId]: next } });
    }

    case "replacePane": {
      const key = keyOf(state, action.key);
      const set = setOf(state, key);
      if (!set || !set.panes[action.paneId]) return state;
      return putSet(state, key, { ...set, panes: { ...set.panes, [action.paneId]: makePane(action.pane, action.paneId) } });
    }

    case "moveTab": {
      const { from, to, tabId } = action;
      const source = setOf(state, from);
      const tab = source?.tabs[tabId];
      if (!source || !tab || from === to) return state;
      const target = setOf(state, to) ?? emptyTabSet();
      const ids = paneIdsOf(tab.root);
      const panes = { ...target.panes };
      for (const id of ids) {
        const pane = source.panes[id];
        if (pane) panes[id] = pane;
      }
      const order = target.order.filter((id) => id !== tabId);
      order.splice(action.at === undefined ? order.length : clamp(action.at, 0, order.length), 0, tabId);
      const moved: TabSet = {
        ...target,
        order,
        activeTabId: action.activate ?? true ? tabId : (target.activeTabId ?? tabId),
        tabs: { ...target.tabs, [tabId]: tab },
        panes,
      };
      // Gone from its old set without a ⌘⇧T entry: it is still open.
      const left = removeTab(source, tabId, false);
      return { ...state, sets: { ...state.sets, [from]: left, [to]: moved } };
    }

    case "focusPane": {
      const key = keyOf(state, action.key);
      const set = setOf(state, key);
      if (!set) return state;
      if ("paneId" in action) {
        const tab = tabHolding(set, action.paneId);
        if (!tab) return state;
        if (tab.docked) return state;
        if (tab.id === set.activeTabId && tab.focusedPaneId === action.paneId) return state;
        return putSet(state, key, {
          ...set,
          activeTabId: tab.id,
          tabs: { ...set.tabs, [tab.id]: { ...tab, focusedPaneId: action.paneId } },
        });
      }
      const tab = activeTabOf(set);
      if (!tab) return state;
      const ids = paneIdsOf(tab.root);
      const rects = action.rects ? Object.fromEntries(Object.entries(action.rects).filter(([id]) => ids.includes(id))) : null;
      const target = rects && rects[tab.focusedPaneId] ? geometricNeighbour(rects, tab.focusedPaneId, action.dir) : neighbourPane(tab.root, tab.focusedPaneId, action.dir);
      if (!target) return state;
      return putSet(state, key, withTab(set, tab.id, (t) => ({ ...t, focusedPaneId: target })));
    }

    case "resizeSplit": {
      const key = keyOf(state, action.key);
      const set = setOf(state, key);
      const tab = set && (action.tabId ? set.tabs[action.tabId] : activeTabOf(set));
      if (!set || !tab) return state;
      const node = nodeAt(tab.root, action.path);
      if (!node || !isSplit(node) || action.weights.length !== node.children.length) return state;
      const weights = clampWeights(normalizeWeights(action.weights, node.children.length));
      if (weights.every((w, i) => Math.abs(w - node.weights[i]) < 1e-9)) return state;
      return putSet(state, key, withTab(set, tab.id, (t) => ({ ...t, root: replaceAt(t.root, action.path, { ...node, weights }) })));
    }

    case "zoomPane": {
      const key = keyOf(state, action.key);
      const set = setOf(state, key);
      const tab = set && (action.tabId ? set.tabs[action.tabId] : activeTabOf(set));
      if (!set || !tab) return state;
      if (tab.zoomed) return putSet(state, key, { ...set, tabs: { ...set.tabs, [tab.id]: unzoomed(tab) } });
      const paneId = action.paneId ?? tab.focusedPaneId;
      if (!isSplit(tab.root) || !paneIdsOf(tab.root).includes(paneId)) return state;
      return putSet(state, key, { ...set, tabs: { ...set.tabs, [tab.id]: { ...tab, focusedPaneId: paneId, zoomed: paneId } } });
    }

    case "fitStage": {
      const key = keyOf(state, action.key);
      const set = setOf(state, key);
      const tab = set && activeTabOf(set);
      if (!set || !tab || !isSplit(tab.root)) return state;
      const fits = layoutMinWidth(tab.root, set.panes) <= action.room;
      if (tab.autoZoomed && fits) return putSet(state, key, { ...set, tabs: { ...set.tabs, [tab.id]: unzoomed(tab) } });
      if (tab.zoomed || fits) return state;
      return putSet(state, key, { ...set, tabs: { ...set.tabs, [tab.id]: { ...tab, zoomed: tab.focusedPaneId, autoZoomed: true } } });
    }

    case "movePaneToTab": {
      const key = keyOf(state, action.key);
      const set = setOf(state, key);
      const from = set && tabHolding(set, action.paneId);
      const pane = set?.panes[action.paneId];
      if (!set || !from || !pane || !isSplit(from.root)) return state;
      const root = removePane(from.root, action.paneId);
      if (!root) return state;
      const left = paneIdsOf(root);
      const tabId = action.tabId ?? newId("tab");
      const order = set.order.slice();
      order.splice(order.indexOf(from.id) + 1, 0, tabId);
      return putSet(state, key, {
        ...set,
        order,
        activeTabId: tabId,
        tabs: {
          ...set.tabs,
          [from.id]: { ...from, root, focusedPaneId: left.includes(from.focusedPaneId) ? from.focusedPaneId : left[0] },
          [tabId]: { id: tabId, root: { pane: action.paneId }, focusedPaneId: action.paneId, docked: false, sessionDetached: true },
        },
      });
    }

    case "mergeTab": {
      const key = keyOf(state, action.key);
      const set = setOf(state, key);
      const source = set?.tabs[action.tabId];
      if (!set || !source) return state;
      const target = action.paneId ? tabHolding(set, action.paneId) : action.intoTabId ? (set.tabs[action.intoTabId] ?? null) : null;
      if (!target || target.id === source.id) return state;
      const direction: SplitDirection = action.edge === "left" || action.edge === "right" ? "row" : "column";
      const before = action.edge === "left" || action.edge === "top";
      const path = action.paneId ? workPath(target.root, action.paneId) : [];
      if (!path) return state;
      const root = insertBeside(target.root, path, direction, source.root, before);
      if (action.room !== undefined && layoutMinWidth(root, set.panes) > action.room) return state;
      const tabs = { ...set.tabs, [target.id]: { ...target, root, focusedPaneId: source.focusedPaneId } };
      delete tabs[source.id];
      return putSet(state, key, {
        ...set,
        order: set.order.filter((id) => id !== source.id),
        activeTabId: target.id,
        tabs,
      });
    }

    case "equalize": {
      const key = keyOf(state, action.key);
      const set = setOf(state, key);
      const tab = set && (action.tabId ? set.tabs[action.tabId] : activeTabOf(set));
      if (!set || !tab || !isSplit(tab.root)) return state;
      return putSet(state, key, withTab(set, tab.id, (t) => ({ ...t, root: equalizeNode(t.root) })));
    }

    case "openSurface": {
      const key = keyOf(state, action.key);
      const set = setOf(state, key) ?? emptyTabSet();
      // A door is always new (⌘T), unless the host names pristine ones and
      // the set holds one alone in a tab (Home): that tab comes forward.
      // Anything else comes forward if it is open with the same data, in the
      // current set, never navigating away.
      if (action.kind === "door" && action.reuse?.length) {
        const pristine = new Set(action.reuse);
        const tab = set.order.map((id) => set.tabs[id]).find((t) => t && !isSplit(t.root) && pristine.has(t.focusedPaneId) && set.panes[t.focusedPaneId]?.kind === "door");
        if (tab) return set.activeTabId === tab.id ? state : putSet(state, key, { ...set, activeTabId: tab.id });
      }
      if (action.kind !== "door") {
        const open = action.data !== undefined ? matchingPane(set, { kind: action.kind, data: action.data } as PaneInit) : panesOfKind(set, action.kind).find(({ pane }) => isSurfacePane(pane, key));
        if (open) {
          const { tab, pane } = open;
          if (set.activeTabId === tab.id && tab.focusedPaneId === pane.id) return state;
          return putSet(state, key, {
            ...set,
            activeTabId: tab.id,
            tabs: { ...set.tabs, [tab.id]: { ...tab, focusedPaneId: pane.id } },
          });
        }
      }
      const paneId = action.paneId ?? newId("pane");
      const data = action.data ?? defaultData(action.kind, paneId, key);
      if (data === undefined) return state;
      const { set: next } = addTab(set, { kind: action.kind, data } as PaneInit, { tabId: action.tabId, paneId });
      return putSet(state, key, next);
    }

    case "openInActive": {
      const key = state.activeKey;
      const set = setOf(state, key) ?? emptyTabSet();
      const open = matchingPane(set, action.pane);
      if (open) {
        const { tab, pane } = open;
        // Durable origin lookup can bind an already-open, unlinked room.
        // A room already linked to newer work keeps that association.
        const linked = pane.kind === "chat" && pane.data.source === "companion" && !pane.data.sessionId && action.pane.kind === "chat" && action.pane.data.source === "companion" && action.pane.data.sessionId
          ? { ...set, panes: { ...set.panes, [pane.id]: { ...pane, data: { ...pane.data, sessionId: action.pane.data.sessionId } } } } : set;
        if (action.activate === false || (set.activeTabId === tab.id && tab.focusedPaneId === pane.id)) return linked === set ? state : putSet(state, key, linked);
        return putSet(state, key, { ...linked, activeTabId: tab.id, tabs: { ...linked.tabs, [tab.id]: { ...tab, focusedPaneId: pane.id } } });
      }
      const sid = action.pane.kind === "plan" ? action.pane.data.sessionId : null;
      const beside = sid ? agentTabIndex(set, sid) : -1;
      const front = set.activeTabId ? set.order.indexOf(set.activeTabId) : -1;
      const at = beside >= 0 ? beside : front >= 0 ? front + 1 : undefined;
      const { set: next } = addTab(set, action.pane, { tabId: action.tabId, paneId: action.paneId }, at, action.activate ?? true);
      return putSet(state, key, next);
    }

    case "dropSessionPanes": {
      const gone = new Set(action.sessionIds);
      if (gone.size === 0) return state;
      let next = state;
      for (const k of Object.keys(state.sets) as SessionKey[]) {
        const set = next.sets[k];
        const own = sessionIdOf(k);
        if (!set) continue;
        const dropped = dropPanesWhere(set, (pane) => {
          const sid = sessionOfPane(pane);
          return !!sid && gone.has(sid) && sid !== own;
        });
        if (dropped !== set) next = putSet(next, k, dropped);
      }
      return next === state ? state : next;
    }

    case "followAgent": {
      // D29 put a session's Agent tab in whatever set was on screen; the
      // restore's follow (`fillDefaults`) only ever looked in the session's
      // own set, so a restored agent's permission went to a terminal no
      // pane watched — no card, the pane spinning on the dead one.
      let next = state;
      for (const k of Object.keys(state.sets) as SessionKey[]) {
        let set = next.sets[k];
        if (!set) continue;
        const stale = panesOfKind(set, "chat").filter(({ pane }) => pane.data.source === "agent" && pane.data.sessionId === action.sessionId && pane.data.terminalId !== action.terminalId);
        if (stale.length === 0) continue;
        const shown = panesOfKind(set, "chat").some(({ pane }) => pane.data.source === "agent" && pane.data.terminalId === action.terminalId);
        for (const { pane } of stale) {
          if (pane.data.source !== "agent") continue;
          set = shown || pane !== stale[0].pane
            ? dropPane(set, pane.id)
            : { ...set, panes: { ...set.panes, [pane.id]: { ...pane, data: { ...pane.data, terminalId: action.terminalId } } } };
        }
        set = markAgentFilled(set, action.terminalId);
        next = putSet(next, k, set);
      }
      return next === state ? state : next;
    }

    case "revealTerminal": {
      // Shown where it is owned; an explicit other key is an adoption (the
      // tile leaves its old wall), so a PTY is never on two walls.
      const key = action.key ?? state.owners[action.ptyId] ?? state.activeKey;
      let next = takeTerminal(state, key, action.ptyId, { tabId: action.tabId, paneId: action.paneId });
      if (next.activeKey !== key) next = { ...next, activeKey: key, mru: mruFront(next.mru, key) };
      return next;
    }

    case "setWall": {
      const key = (Object.keys(state.sets) as SessionKey[]).find((k) => state.sets[k]?.panes[action.paneId]);
      const set = key ? state.sets[key] : undefined;
      const pane = set?.panes[action.paneId];
      if (!key || !set || !pane || pane.kind !== "terminals") return state;
      const data = normalizeWall(action.data);
      if (sameWall(pane.data, data)) return state;
      if (data.tiles.length === 0) return putSet(state, key, dropPane(set, pane.id, false));
      const added = data.tiles.filter((id) => !pane.data.tiles.includes(id));
      let next: WorkbenchState = state;
      if (added.length) {
        // One attachment per PTY: a tile new here leaves every other wall,
        // this set's included (the pane itself never held it).
        const gone = (id: string) => added.includes(id);
        let sets = state.sets;
        for (const k of Object.keys(state.sets) as SessionKey[]) {
          const other = state.sets[k];
          if (!other) continue;
          const stripped = stripSetTiles(other, gone);
          if (stripped !== other) sets = { ...sets, [k]: stripped };
        }
        const owners = { ...state.owners };
        for (const id of added) owners[id] = key;
        next = { ...state, sets, owners, stowed: state.stowed.filter((p) => !gone(p)) };
      }
      const current = next.sets[key] ?? set;
      const holder = current.panes[pane.id];
      if (!holder || holder.kind !== "terminals") return next;
      return putSet(next, key, { ...current, panes: { ...current.panes, [pane.id]: { ...holder, data } } });
    }

    case "closeWall": {
      const key = keyOf(state, action.key);
      const set = setOf(state, key);
      const pane = set?.panes[action.paneId];
      if (!set || !pane || pane.kind !== "terminals") return state;
      const tiles = pane.data.tiles;
      // Kept running, the wall is remembered for ⌘⇧T like any closed tab:
      // reopening it puts back the terminals still kept (`reopenClosed`).
      // Terminated, it is not: a wall is its terminals.
      const next: WorkbenchState = action.keep
        ? { ...state, stowed: [...state.stowed, ...tiles.filter((id) => !state.stowed.includes(id))] }
        : {
            ...state,
            owners: Object.fromEntries(Object.entries(state.owners).filter(([id]) => !tiles.includes(id))),
            stowed: state.stowed.filter((id) => !tiles.includes(id)),
          };
      return putSet(next, key, dropPane(set, pane.id, action.keep));
    }

    case "adoptTerminal":
      // Ownership moves without navigating: the tile shows on the new
      // owner's wall and leaves every other.
      return takeTerminal(state, action.key, action.ptyId, { tabId: action.tabId, paneId: action.paneId });

    case "prune": {
      const live = new Set(action.liveSessions);
      const ptys = new Set(action.livePtys);
      const dead = (id: string) => !ptys.has(id);
      const keep = (key: SessionKey, set: TabSet): boolean => {
        const sid = sessionIdOf(key);
        if (sid) return live.has(sid);
        if (launchIdOf(key)) {
          // A launch is its agent terminal; without a live one it is stale.
          // Its Agent tab closed is still a launch: the plan arrives in it.
          return panesOfKind(set, "chat").some(({ pane }) => pane.data.source === "agent" && ptys.has(pane.data.terminalId)) || (isBare(set) && Object.entries(state.owners).some(([pty, owner]) => owner === key && ptys.has(pty)));
        }
        return true;
      };
      const sets: WorkbenchState["sets"] = {};
      let changed = false;
      for (const k of Object.keys(state.sets) as SessionKey[]) {
        const set = state.sets[k];
        if (!set) continue;
        if (!keep(k, set)) {
          changed = true;
          continue;
        }
        let stripped = stripSetTiles(set, dead);
        if (action.knownSessions) {
          // A Plan pane opened here for a session that no longer exists.
          const known = new Set(action.knownSessions);
          const own = sessionIdOf(k);
          stripped = dropPanesWhere(stripped, (pane) => pane.kind === "plan" && pane.data.sessionId !== own && !known.has(pane.data.sessionId));
        }
        if (stripped !== set) changed = true;
        sets[k] = stripped;
      }
      if (!sets.home) {
        sets.home = emptyTabSet();
        changed = true;
      }
      const owners: Record<string, SessionKey> = {};
      for (const [pty, owner] of Object.entries(state.owners)) {
        if (dead(pty)) {
          changed = true;
          continue;
        }
        // A live terminal whose set went is an orphan, and orphans go Home.
        const next = sets[owner] ? owner : HOME_KEY;
        if (next !== owner) changed = true;
        owners[pty] = next;
      }
      const stowed = state.stowed.filter((p) => !dead(p));
      if (stowed.length !== state.stowed.length) changed = true;
      const mru = state.mru.filter((k) => sets[k]);
      if (mru.length !== state.mru.length) changed = true;
      if (!mru.includes(HOME_KEY)) mru.push(HOME_KEY);
      const activeKey = sets[state.activeKey] ? state.activeKey : HOME_KEY;
      if (activeKey !== state.activeKey) changed = true;
      if (!changed) return state;
      return { ...state, sets, owners, stowed, mru, activeKey };
    }
  }
}
