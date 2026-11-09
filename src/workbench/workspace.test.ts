// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { MAX_WALL_TILES, activeTabOf, emptyWorkbench, isSplit, paneIdsOf, shownPaneIds } from "./model";
import { reduce } from "./reducer";
import { drawerWalls, selectedDrawerWall } from "./drawer";
import { parseWorkbench, readWorkbench, migrateToWorkbenchOnce, WORKBENCH_KEY } from "./persist";

const plan = (sessionId: string) => ({ kind: "plan" as const, data: { sessionId, version: null } });
const agent = { kind: "chat" as const, data: { source: "agent" as const, terminalId: "pty", sessionId: "s" } };
const base = () => reduce(emptyWorkbench(), { type: "openTab", pane: plan("s"), paneId: "p", tabId: "t" });

describe("a session, one outer tab", () => {
  it("joins Plan and Conversation, selects either face, and shows both on request", () => {
    let s = reduce(base(), { type: "openInActive", pane: agent, paneId: "a", tabId: "conversation" });
    expect(s.sets.home!.order).toEqual(["conversation"]);
    expect(shownPaneIds(activeTabOf(s.sets.home!)!)).toEqual(["a"]);
    s = reduce(s, { type: "sessionView", session: "a", paneId: "p" });
    expect(shownPaneIds(activeTabOf(s.sets.home!)!)).toEqual(["p"]);
    s = reduce(s, { type: "sessionView", session: "a" });
    expect(shownPaneIds(activeTabOf(s.sets.home!)!)).toEqual(["p", "a"]);
    expect(parseWorkbench(JSON.parse(JSON.stringify(s)))?.sets.home?.tabs.conversation.root).toEqual(s.sets.home!.tabs.conversation.root);
  });
  it("respects explicit extraction through later navigation and reload", () => {
    let s = reduce(base(), { type: "openInActive", pane: agent, paneId: "a", tabId: "conversation" });
    s = reduce(s, { type: "movePaneToTab", paneId: "a", tabId: "detached" });
    s = reduce(s, { type: "openInActive", pane: plan("s") });
    expect(s.sets.home!.order).toHaveLength(2);
    const restored = parseWorkbench(JSON.parse(JSON.stringify(s)))!;
    expect(restored.sets.home!.order).toHaveLength(2);
    expect(restored.sets.home!.tabs.detached.sessionDetached).toBe(true);
  });
  it("keeps the originating chat with its plan and building conversation", () => {
    let s = reduce(base(), { type: "openInActive", pane: agent, paneId: "a" });
    s = reduce(s, { type: "openTab", pane: { kind: "chat", data: { source: "companion", companionId: "c" } }, paneId: "c", tabId: "original" });
    s = reduce(s, { type: "linkConversation", companionId: "c", sessionId: "s" });
    expect(s.sets.home!.order).toEqual(["original"]);
    expect(new Set(paneIdsOf(s.sets.home!.tabs.original.root))).toEqual(new Set(["p", "a", "c"]));
    expect(shownPaneIds(s.sets.home!.tabs.original)).toEqual(["c"]);
  });
});
describe("drawer and tiling preserve process identity", () => {
  it("keeps the drawer maximized and its saved height while adding terminals, including a new wall", () => {
    let s = reduce(base(), { type: "revealTerminal", ptyId: "first" });
    s = reduce(s, { type: "drawer", maximized: true, height: 430 });
    for (let i = 0; i <= MAX_WALL_TILES; i++) {
      s = reduce(s, { type: "revealTerminal", ptyId: `shell-${i}` });
      expect(s.drawer).toMatchObject({ open: true, maximized: true, height: 430 });
      expect(selectedDrawerWall(s)?.data.tiles).toContain(`shell-${i}`);
      expect(s.sets.home!.activeTabId).toBe("t");
    }
    expect(drawerWalls(s)).toHaveLength(2);
    s = reduce(s, { type: "revealTerminal", ptyId: "first" });
    expect(s.drawer).toMatchObject({ maximized: true, height: 430 });
  });
  it("reveals a drawer without replacing the focused plan, then extracts and docks the same PTY", () => {
    let s = reduce(base(), { type: "revealTerminal", ptyId: "pty" });
    expect(s.sets.home!.activeTabId).toBe("t");
    const wall = selectedDrawerWall(s)!;
    expect(wall.data.tiles).toEqual(["pty"]);
    s = reduce(s, { type: "dockPane", paneId: wall.id, docked: false });
    expect(drawerWalls(s)).toHaveLength(0);
    s = reduce(s, { type: "placePane", paneId: wall.id, targetId: "p", edge: "bottom" });
    expect(paneIdsOf(s.sets.home!.tabs.t.root)).toEqual(["p", wall.id]);
    expect(s.owners.pty).toBe("home");
    s = reduce(s, { type: "dockPane", paneId: wall.id, docked: true });
    expect(selectedDrawerWall(s)?.data.tiles).toEqual(["pty"]);
    expect(paneIdsOf(s.sets.home!.tabs.t.root)).toEqual(["p"]);
  });
  it("moves and swaps tiles across workspaces without duplicating panes", () => {
    let s = reduce(base(), { type: "openTab", key: "plan:other", pane: plan("other"), paneId: "q", tabId: "u" });
    s = reduce(s, { type: "placePane", paneId: "q", targetId: "p", edge: "right" });
    expect(paneIdsOf(s.sets.home!.tabs.t.root)).toEqual(["p", "q"]);
    expect(s.sets["plan:other"]!.panes.q).toBeUndefined();
    s = reduce(s, { type: "placePane", paneId: "q", targetId: "p", edge: "center" });
    expect(paneIdsOf(s.sets.home!.tabs.t.root)).toEqual(["q", "p"]);
    expect(s.sets.home!.panes.q.data).toEqual({ sessionId: "other", version: null });
  });
  it("promotes only a known user terminal and demotes it without closing the PTY", () => {
    expect(reduce(base(), { type: "promoteTerminal", terminalId: "headless-helper" })).toEqual(base());
    let s = reduce(base(), { type: "revealTerminal", ptyId: "pty" });
    s = reduce(s, { type: "promoteTerminal", terminalId: "pty" });
    const chat = Object.values(s.sets.home!.panes).find(p => p.kind === "chat")!;
    expect(chat).toBeDefined();
    expect(reduce(s, { type: "promoteTerminal", terminalId: "pty" })).toBe(s);
    s = reduce(s, { type: "demoteAgent", paneId: chat.id });
    expect(s.owners.pty).toBe("home");
    expect(selectedDrawerWall(s)?.data.tiles).toContain("pty");
  });
  it("extracts one terminal, preserving the others in the drawer", () => {
    let s = reduce(base(), { type: "revealTerminal", ptyId: "one" });
    s = reduce(s, { type: "revealTerminal", ptyId: "two" });
    s = reduce(s, { type: "extractTerminal", terminalId: "two", title: "Dev server" });
    expect(drawerWalls(s)[0].pane.data.tiles).toEqual(["one"]);
    const front = activeTabOf(s.sets.home!)!;
    expect(s.sets.home!.panes[front.focusedPaneId]).toMatchObject({ titleOverride: "Dev server", data: { tiles: ["two"] } });
  });
});
it("migrates the old record without overwriting it or flattening arranged splits", () => {
  let legacy = base();
  legacy = reduce(legacy, { type: "splitPane", paneId: "p", direction: "column", pane: plan("other"), newPaneId: "q" });
  const data = new Map([["redline.workbench.v1", JSON.stringify(legacy)]]);
  const storage = { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value); } };
  expect(migrateToWorkbenchOnce(storage)).toBeNull();
  const next = readWorkbench(storage);
  expect(isSplit(next.sets.home!.tabs.t.root)).toBe(true);
  expect(next.sets.home!.tabs.t.root).toEqual(legacy.sets.home!.tabs.t.root);
  expect(data.has(WORKBENCH_KEY)).toBe(false);
  expect(data.get("redline.workbench.v1")).toBe(JSON.stringify(legacy));
});

it("restores the legacy active terminal tab as an open drawer", () => {
  const legacy = base();
  legacy.sets.home!.panes.wall = { id: "wall", kind: "terminals", data: { tiles: ["pty"], focus: 0, zoomed: null, pinned: [] } };
  legacy.sets.home!.tabs.terminals = { id: "terminals", root: { pane: "wall" }, focusedPaneId: "wall" };
  legacy.sets.home!.order.push("terminals");
  legacy.sets.home!.activeTabId = "terminals";
  const next = readWorkbench({ getItem: key => key === "redline.workbench.v1" ? JSON.stringify(legacy) : null });
  expect(next.drawer).toMatchObject({ open: true, paneId: "wall" });
  expect(selectedDrawerWall(next)?.data.tiles).toEqual(["pty"]);
  expect(next.sets.home!.activeTabId).toBe("t");
});

it("opens a terminal for a tiled plan without replacing the current workspace", () => {
  const next = reduce(base(), { type: "revealTerminal", key: "plan:s", ptyId: "shell" });
  expect(next.activeKey).toBe("home");
  expect(next.sets.home!.activeTabId).toBe("t");
  expect(next.owners.shell).toBe("plan:s");
  expect(selectedDrawerWall(next)?.data.tiles).toEqual(["shell"]);
});
