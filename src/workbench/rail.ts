// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
//
// The right rail (W4): one column beside the stage whose tabs follow the
// active pane's kind. A plan has its discussion, its conversation, the
// project's files and its changes; a browser has its page conversations
// first; a terminal or a file has the files and changes it is about. The
// first tab of a kind is its default, and the rail remembers the last tab
// the user picked per kind — so walking from a plan to a browser and back
// lands on the tab each was left on.
//
// Pure: the tab table, the remembered-tab rule, open or closed per kind of
// tab, the width clamp and the parse of what was stored. `RightRail.tsx`
// draws it; App owns the state.

import { activeTabOf, isPaneKind, paneIdsOf, planKey, type PaneKind, type WorkbenchState } from "./model";

export type RailTab = "discussion" | "talk" | "files" | "changes";

export const RAIL_TABS: readonly RailTab[] = ["discussion", "talk", "files", "changes"];

export function isRailTab(value: unknown): value is RailTab {
  return typeof value === "string" && (RAIL_TABS as readonly string[]).includes(value);
}

/** The rail's tabs for the active pane's kind, default first. A kind with no
 *  discussion of its own (a chat, a terminal wall, a file, the door, the
 *  global surfaces) leads with the files it sits among. */
export function railTabsFor(kind: PaneKind | null): readonly RailTab[] {
  switch (kind) {
    case "plan":
      return ["discussion", "talk", "files", "changes"];
    case "drafter":
      return ["discussion", "talk", "files"];
    case "browser":
      return ["talk", "files", "changes"];
    case "review":
      return ["discussion", "changes", "files", "talk"];
    default:
      return ["files", "changes", "talk"];
  }
}

/** The last tab picked per pane kind. */
export type RailMemory = Partial<Record<PaneKind, RailTab>>;

/** The tab the rail shows for `kind`: the one last picked there when the kind
 *  still offers it, else the kind's default. */
export function railTabFor(kind: PaneKind | null, memory: RailMemory): RailTab {
  const tabs = railTabsFor(kind);
  const remembered = kind ? memory[kind] : undefined;
  return remembered && tabs.includes(remembered) ? remembered : tabs[0];
}

/** Remember `tab` for `kind`. Identity when nothing changes, so a re-pick of
 *  the shown tab writes nothing. */
export function rememberRailTab(memory: RailMemory, kind: PaneKind | null, tab: RailTab): RailMemory {
  const key = kind ?? "door";
  if (!railTabsFor(key).includes(tab) || memory[key] === tab) return memory;
  return { ...memory, [key]: tab };
}

/** Stored memory is untrusted: anything that is not a known kind mapped to a
 *  tab that kind offers is dropped. */
export function parseRailMemory(value: unknown): RailMemory {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: RailMemory = {};
  for (const [kind, tab] of Object.entries(value as Record<string, unknown>)) {
    if (isPaneKind(kind) && isRailTab(tab) && railTabsFor(kind).includes(tab)) out[kind] = tab;
  }
  return out;
}

export const RAIL_MEMORY_KEY = "redline.rail.tabs";

/** What kind of tab a mixed one is: the first of these it holds. */
const TAB_KINDS: readonly (PaneKind | "agent")[] = ["plan", "drafter", "chat", "agent", "review", "browser", "file", "terminals"];

/** The kind of the tab on screen, by all it holds and never by which tile has
 *  the focus, so moving between two tiles can't open or close the rail. A
 *  plan's agent is one of the plan's own views; one that a chat or a draft
 *  launched is behind it in the same tab, which stays theirs until the plan
 *  itself arrives. */
export function tabKindOf(state: WorkbenchState): PaneKind {
  const set = state.sets[state.activeKey];
  const tab = set && activeTabOf(set);
  if (!set || !tab) return "door";
  const kinds = paneIdsOf(tab.root).map((id) => {
    const pane = set.panes[id];
    return pane?.kind === "chat" && pane.data.source === "agent" ? "agent" : pane?.kind;
  });
  const kind = TAB_KINDS.find((k) => kinds.includes(k)) ?? kinds[0] ?? "door";
  return kind === "agent" ? "plan" : kind;
}

/** What the tab in front goes by when the rail is held open on it: its own
 *  id, then the key of every plan in it. */
export function frontKeys(state: WorkbenchState): string[] {
  const set = state.sets[state.activeKey];
  const tab = set && activeTabOf(set);
  if (!set || !tab) return [];
  return [tab.id, ...paneIdsOf(tab.root).flatMap((id) => {
    const pane = set.panes[id];
    return pane?.kind === "plan" ? [planKey(pane.data.sessionId)] : [];
  })];
}

/** Whether the rail was left open, per kind of tab. */
export type RailOpen = Partial<Record<PaneKind, boolean>>;

/** Open or closed for a kind of tab: as it was left there, else closed in a
 *  chat and `before` everywhere else (the one setting they used to share). */
export function railOpenIn(kind: PaneKind, open: RailOpen, before: boolean): boolean {
  return open[kind] ?? (kind !== "chat" && before);
}

/** Stored openings are untrusted: known kinds mapped to a yes or a no. */
export function parseRailOpen(value: unknown): RailOpen {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).filter(([kind, open]) => isPaneKind(kind) && typeof open === "boolean"));
}

export const RAIL_OPEN_KEY = "redline.rail.open";

/** The rail's width bounds (the frame's `railWidth`, 280–600 px). */
export const RAIL_MIN_W = 280;
export const RAIL_MAX_W = 600;
/** The sidebar's hard stop (D38, the frame's `sidebarWidth`, 200 px up). A
 *  drag past it snaps the sidebar shut; a window too narrow for it folds
 *  the sidebar to its icon pose. */
export const SIDEBAR_MIN_W = 200;
/** The collapsed rail: an edge strip of the tabs' icons, so every tab — the
 *  mic included — stays one click away. */
export const RAIL_EDGE_W = 40;
/** The collapsed sidebar's icon pose: the Places and each session as a
 *  status dot (D18). */
export const SIDEBAR_EDGE_W = 44;

/** A stored or dragged width inside the rail's bounds. Garbage reads as the
 *  floor rather than throwing the layout. */
export function clampRailWidth(width: number): number {
  if (!Number.isFinite(width)) return RAIL_MIN_W;
  return Math.max(RAIL_MIN_W, Math.min(RAIL_MAX_W, Math.round(width)));
}

/** A stored sidebar width at or above its hard stop. Garbage reads as the
 *  stop. */
export function clampSidebarWidth(width: number): number {
  if (!Number.isFinite(width)) return SIDEBAR_MIN_W;
  return Math.max(SIDEBAR_MIN_W, Math.round(width));
}

/** What the tab strip calls each tab. */
export const RAIL_TAB_LABEL: Record<RailTab, string> = {
  discussion: "Discussion",
  talk: "Talk",
  files: "Files",
  changes: "Changes",
};
