// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
//
// What the active tab shows, read straight off the workbench state: the
// selected session, the focused pane, every kind on screen, and the tab's
// surface in the manifest's vocabulary (`config/workspace.ts`'s `Surface`,
// which the landing, the nudge, the arrival rule and the conversation dock
// speak). Pure selectors, on the boot path beside `store.ts`; each one hands
// back the same value for an unchanged state, so `useWorkbench` re-renders
// nothing on a notification that did not move it.

import type { Surface } from "../config/workspace";
import {
  DEFAULT_DOOR_DRAFT_KEY,
  activeSessionOf,
  isSplit,
  activeTabOf,
  isDocumentKind,
  paneIdsOf,
  sessionIdOf,
  shownPaneIds,
  type AnyPane,
  type DocumentKind,
  type PaneKind,
  type SessionKey,
  type Tab,
  type TabSet,
  type WorkbenchState,
} from "./model";

export interface StageView {
  /** The selected plan session: the focused pane's (a Plan tab, a session's
   *  Agent tab), else the active set's own; null on Home's door and during a
   *  launch (D29). */
  activeId: string | null;
  /** The focused file pane's path, else the tab's first file, else null. */
  activeFile: string | null;
  /** The focused pane's kind, or null for an empty set. */
  focusedKind: PaneKind | null;
  /** Every kind the active tab shows, in reading order, once each. */
  visibleKinds: readonly PaneKind[];
  /** The tab's surface: its first pane that is not a document face, a
   *  terminal wall or an agent chat, else "document". It does NOT follow
   *  focus: clicking the plan half of a plan + browser tab must not hide
   *  the webview. */
  surface: Surface;
  /** A document face (door, plan, file) is on screen. Beside a surface,
   *  that is the one split the app makes: the tile. */
  hasDocument: boolean;
}

/** The active set's active tab and its panes, in reading order. */
export function activePanes(state: WorkbenchState): { key: SessionKey; set: TabSet | null; tab: Tab | null; panes: AnyPane[] } {
  const set = state.sets[state.activeKey] ?? null;
  const tab = set ? activeTabOf(set) : null;
  const panes = tab && set ? paneIdsOf(tab.root).map((id) => set.panes[id]).filter((p): p is AnyPane => Boolean(p)) : [];
  return { key: state.activeKey, set, tab, panes };
}

/** The active tab's focused pane, or null. */
export function focusedPane(state: WorkbenchState): AnyPane | null {
  const { set, tab } = activePanes(state);
  return tab && set ? (set.panes[tab.focusedPaneId] ?? null) : null;
}

/** The first pane of `kind` in the active set, active tab first, with its
 *  tab. */
export function findPane(state: WorkbenchState, kind: PaneKind): { tabId: string; pane: AnyPane } | null {
  const set = state.sets[state.activeKey];
  if (!set) return null;
  const order = set.activeTabId ? [set.activeTabId, ...set.order.filter((id) => id !== set.activeTabId)] : set.order;
  for (const tabId of order) {
    const tab = set.tabs[tabId];
    if (!tab) continue;
    for (const id of paneIdsOf(tab.root)) {
      const pane = set.panes[id];
      if (pane && pane.kind === kind) return { tabId, pane };
    }
  }
  return null;
}

/** The surface a pane is, or null for the plate's faces, a terminal wall
 *  and a session's own agent chat (none of them a surface the manifest
 *  names). A companion room is the chat surface. */
export function surfaceOfPane(pane: AnyPane): Surface | null {
  if (isDocumentKind(pane.kind) || pane.kind === "terminals") return null;
  if (pane.kind === "chat") return pane.data.source === "companion" ? "chat" : null;
  return pane.kind;
}

/** The pane kind `selectSurface(surface)` means in `key`: "document" is the
 *  session's plan, or the door when there is no session. `session` is the
 *  session on screen (D29: a plan opened as a tab in Home is one), which
 *  defaults to the set's own. */
export function kindForSurface(surface: Surface, key: SessionKey, session: string | null = sessionIdOf(key)): PaneKind {
  if (surface === "document") return session ? "plan" : "door";
  return surface;
}

/** The panes the active tab shows: its zoomed pane alone while one is
 *  zoomed (the others stay mounted, hidden), else all of them. */
export function shownPanes(state: WorkbenchState): AnyPane[] {
  const { set, tab, panes } = activePanes(state);
  if (!tab || !set) return panes;
  return shownPaneIds(tab).map((id) => set.panes[id]).filter((p): p is AnyPane => Boolean(p));
}

export function stageView(state: WorkbenchState): StageView {
  const { set, tab } = activePanes(state);
  const panes = shownPanes(state);
  const focused = tab && set ? (set.panes[tab.focusedPaneId] ?? null) : null;
  let surface: Surface = "document";
  for (const pane of panes) {
    const s = surfaceOfPane(pane);
    if (s) {
      surface = s;
      break;
    }
  }
  const files = panes.filter((p): p is Extract<AnyPane, { kind: "file" }> => p.kind === "file");
  const focusedFile = focused && focused.kind === "file" ? focused : files[0];
  const visibleKinds: PaneKind[] = [];
  for (const p of panes) if (!visibleKinds.includes(p.kind)) visibleKinds.push(p.kind);
  return {
    // Never the collab joined key (`joined:<sid>:<threadStart>`): a joined
    // room has no session key here, and App keeps it beside this.
    // D29: the focused pane's session, so a plan opened as a tab in the
    // current set is the selected session while it is in front.
    activeId: activeSessionOf(state),
    activeFile: focusedFile?.data.path ?? null,
    focusedKind: focused?.kind ?? null,
    visibleKinds,
    surface,
    hasDocument: panes.some((p) => isDocumentKind(p.kind)),
  };
}

let viewState: WorkbenchState | null = null;
let viewValue: StageView | null = null;
/** Terminal focus, drawer geometry and background work do not change the
 * stage view. Keep its identity so they do not re-render the whole app. */
export function selectStageView(state: WorkbenchState): StageView {
  if (state !== viewState) {
    viewState = state;
    const next = stageView(state);
    if (!viewValue || viewValue.activeId !== next.activeId || viewValue.activeFile !== next.activeFile
      || viewValue.focusedKind !== next.focusedKind || viewValue.surface !== next.surface
      || viewValue.hasDocument !== next.hasDocument || viewValue.visibleKinds.length !== next.visibleKinds.length
      || viewValue.visibleKinds.some((kind, i) => kind !== next.visibleKinds[i])) viewValue = next;
  }
  return viewValue!;
}

/** Which document face the plate wears: the focused file or door, else the
 *  selected session's plan, else the door. A plan beside a browser is the
 *  plan; a door tab inside a session is the door. */
export function plateFace(view: Pick<StageView, "focusedKind">, activeId: string | null): DocumentKind {
  if (view.focusedKind === "file") return "file";
  if (view.focusedKind === "door") return "door";
  return activeId ? "plan" : "door";
}

/** The Front Door island lands on the focused door pane: a door alone, a
 *  door beside a plan, under a wall, beside a browser, nested at any depth.
 *  The tab's surface is no gate (a door focused beside a browser was left
 *  as an empty plate, W5 walk): the island is a fixed layer measured to the
 *  focused plate (`data-rl-door-plate`), and the browser hides while the
 *  door is open (App's `browserOverlayActive`). */
export function doorLands(view: Pick<StageView, "focusedKind">): boolean {
  return view.focusedKind === "door";
}

/** The maximized terminal drawer has the whole stage: no pane is on screen,
 *  so the door has no plate to land on. */
export const selectDrawerCovers = (state: WorkbenchState): boolean => !!state.drawer?.open && state.drawer.maximized;

/** The geometry the browser's native webview re-reads its rect on: the
 *  set, the tab, its layout tree — every split's path and weights, so the
 *  webview follows each divider — and the zoom. */
export function selectLayoutKey(state: WorkbenchState): string {
  const { key, tab } = activePanes(state);
  return tab ? `${key}|${tab.id}|${JSON.stringify(tab.root)}|${tab.zoomed ?? ""}` : key;
}

/** The companion chat the active tab shows, if any: the room is a pane,
 *  and the one ChatRoom body follows it. */
export function selectVisibleCompanion(state: WorkbenchState): string | null {
  for (const pane of shownPanes(state)) if (pane.kind === "chat" && pane.data.source === "companion") return pane.data.companionId;
  return null;
}

/** The focused door pane's draft key, or `fallback` (the Front Door's
 *  shared sentence) when the focused pane is not a door. */
export function focusedDoorDraftKey(state: WorkbenchState, fallback: string): string {
  const pane = focusedPane(state);
  return pane?.kind === "door" ? pane.data.draftKey : fallback;
}

/** The repo the focused door tab was set to, null while its chip is
 *  untouched; undefined where no door tab of its own has the focus (Home's
 *  door keeps its pick with its sentence). */
export function selectFocusedDoorProject(state: WorkbenchState): { path: string | null } | null | undefined {
  const pane = focusedPane(state);
  return pane?.kind === "door" && pane.data.draftKey !== DEFAULT_DOOR_DRAFT_KEY ? (pane.data.project ?? null) : undefined;
}

/** The destination the focused door pane remembers, among the ones its
 *  composer launches into. */
export function selectFocusedDoorDestination(state: WorkbenchState): "plan" | "chat" | "build" | "drafter" | "websearch" | "browser" | null {
  const pane = focusedPane(state);
  const d = pane?.kind === "door" ? pane.data.destination : undefined;
  return d === "plan" || d === "chat" || d === "build" || d === "drafter" || d === "websearch" || d === "browser" ? d : null;
}

/** Stable work identity: the plan title survives collapsing to its conversation. */
export function tabLead(set: TabSet, tab: Tab): AnyPane | undefined {
  const ids = paneIdsOf(tab.root);
  if (tab.home || (isSplit(tab.root) && tab.root.session)) {
    return ids.map(id => set.panes[id]).find(p => p?.kind === "plan") ?? set.panes[tab.home ?? ""] ?? set.panes[tab.focusedPaneId];
  }
  return set.panes[tab.focusedPaneId] ?? set.panes[ids[0]];
}

/** The focused piece of work's companion, including its collapsed home.
 * In a general split, never borrow a conversation from another work group. */
export function selectTabCompanion(state: WorkbenchState): string | null {
  const { set, tab } = activePanes(state);
  if (!set || !tab) return null;
  let node = tab.root;
  while (isSplit(node) && !node.session) {
    const child = node.children.find(c => paneIdsOf(c).includes(tab.focusedPaneId));
    if (!child) return null;
    node = child;
  }
  for (const id of paneIdsOf(node)) {
    const pane = set.panes[id];
    if (pane?.kind === "chat" && pane.data.source === "companion") return pane.data.companionId;
  }
  return null;
}

/** The active tab is the tile: a document face beside one surface. */
export function tileOf(state: WorkbenchState): { doc: AnyPane; other: AnyPane } | null {
  const panes = shownPanes(state);
  if (panes.length !== 2) return null;
  const doc = panes.find((p) => isDocumentKind(p.kind));
  const other = panes.find((p) => p !== doc);
  if (other?.kind === "chat" && other.data.source === "agent") return null;
  return doc && other ? { doc, other } : null;
}
