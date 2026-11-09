// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { activeTabOf, emptyWorkbench, isSplit, paneIdsOf, shownPaneIds, type PaneInit } from "./model";
import { parseWorkbench } from "./persist";
import { reduce } from "./reducer";
import { selectTabCompanion, tabLead, tileOf } from "./view";
const chat: PaneInit = { kind: "chat", data: { source: "companion", companionId: "room" } };
const agent = (sessionId: string | null, terminalId = "pty"): PaneInit => ({ kind: "chat", data: { source: "agent", terminalId, sessionId } });
const plan = (sessionId: string): PaneInit => ({ kind: "plan", data: { sessionId, version: null } });
const origin = (pane: PaneInit = chat) => reduce(emptyWorkbench(), { type: "openTab", pane, paneId: "home", tabId: "work" });
const attached = () => reduce(origin(), { type: "attachWorkView", sourcePaneId: "home", pane: agent("s"), paneId: "agent" });
const assembled = () => reduce(attached(), { type: "openInActive", pane: plan("s"), paneId: "plan", activate: false });

describe("work views inside general splits", () => {
  it("retains the originating chat and tab when a plan lands quietly", () => {
    const s = assembled();
    const set = s.sets.home!;
    expect(set.order).toEqual(["work"]);
    expect(set.tabs.work.home).toBe("home");
    expect(shownPaneIds(set.tabs.work)).toEqual(["home"]);
    expect(new Set(paneIdsOf(set.tabs.work.root))).toEqual(new Set(["home", "agent", "plan"]));
    expect(tabLead(set, set.tabs.work)?.id).toBe("plan");
    expect(selectTabCompanion(s)).toBe("room");
  });
  it("opens durable companion/agent bindings without taking the selected plan away", () => {
    let s = origin();
    s = reduce(s, { type: "openInActive", pane: plan("s"), paneId: "plan" });
    s = reduce(s, { type: "openInActive", pane: agent("s"), paneId: "agent", activate: false });
    s = reduce(s, { type: "openInActive", pane: { kind: "chat", data: { source: "companion", companionId: "room", sessionId: "s" } }, activate: false });
    expect(s.sets.home!.order).toEqual(["work"]);
    expect(shownPaneIds(s.sets.home!.tabs.work)).toEqual(["plan"]);
    expect(s.sets.home!.tabs.work.home).toBe("home");
    expect(selectTabCompanion(s)).toBe("room");
  });
  it("extends Chat → Draft → Agent → Plan with Chat as home, and parks only the older session on relaunch", () => {
    let s = reduce(origin(), { type: "attachWorkView", sourcePaneId: "home", pane: { kind: "drafter", data: { draftId: "draft" } }, paneId: "draft", activate: true });
    s = reduce(s, { type: "attachWorkView", sourcePaneId: "draft", pane: agent("s"), paneId: "agent", activate: true });
    s = reduce(s, { type: "openInActive", pane: plan("s"), paneId: "plan" });
    expect(s.sets.home!.order).toEqual(["work"]);
    expect(new Set(paneIdsOf(s.sets.home!.tabs.work.root))).toEqual(new Set(["home", "draft", "agent", "plan"]));
    expect(s.sets.home!.tabs.work.home).toBe("home");
    expect(shownPaneIds(s.sets.home!.tabs.work)).toEqual(["plan"]);
    s = reduce(s, { type: "collapseView" });
    expect(shownPaneIds(s.sets.home!.tabs.work)).toEqual(["home"]);
    s = reduce(s, { type: "attachWorkView", sourcePaneId: "draft", pane: agent("second", "pty2"), paneId: "agent2", activate: true });
    expect(s.sets.home!.order).toHaveLength(2);
    expect(new Set(paneIdsOf(s.sets.home!.tabs.work.root))).toEqual(new Set(["home", "draft", "agent2"]));
    expect(s.sets.home!.tabs.work.home).toBe("home");
    expect(s.sets.home!.panes.home.data).toMatchObject({ sessionId: "second" });
    const older = s.sets.home!.order.find(id => id !== "work")!;
    expect(new Set(paneIdsOf(s.sets.home!.tabs[older].root))).toEqual(new Set(["agent", "plan"]));
  });
  it("draft launch activates the Agent and retains the draft as history", () => {
    const s = reduce(origin({ kind: "drafter", data: { draftId: "draft" } }), { type: "attachWorkView", sourcePaneId: "home", pane: agent(null), paneId: "agent", activate: true });
    expect(s.sets.home!.panes.home).toMatchObject({ kind: "drafter", data: { draftId: "draft" } });
    expect(shownPaneIds(s.sets.home!.tabs.work)).toEqual(["agent"]);
    expect(shownPaneIds(reduce(s, { type: "collapseView" }).sets.home!.tabs.work)).toEqual(["home"]);
  });
  it("expands and collapses while keeping the tab and controlled Agent view", () => {
    let s = reduce(assembled(), { type: "expandView", paneId: "plan" });
    expect(shownPaneIds(s.sets.home!.tabs.work)).toEqual(["plan"]);
    s = reduce(s, { type: "setAgentView", paneId: "agent", view: "cli" });
    s = reduce(s, { type: "expandView", paneId: "agent" });
    expect(s.sets.home!.panes.agent.data).toMatchObject({ view: "cli" });
    s = reduce(s, { type: "collapseView" });
    expect(shownPaneIds(s.sets.home!.tabs.work)).toEqual(["home"]);
    expect(s.sets.home!.order).toEqual(["work"]);
  });
  it("parks earlier work on second launch without losing artifacts or regrouping it", () => {
    let s = reduce(assembled(), { type: "attachWorkView", sourcePaneId: "home", pane: agent("second", "pty2"), paneId: "agent2" });
    s = reduce(s, { type: "openInActive", pane: plan("second"), paneId: "plan2", activate: false });
    expect(s.sets.home!.order).toHaveLength(2);
    expect(new Set(paneIdsOf(s.sets.home!.tabs.work.root))).toEqual(new Set(["home", "agent2", "plan2"]));
    const older = s.sets.home!.order.find(id => id !== "work")!;
    expect(new Set(paneIdsOf(s.sets.home!.tabs[older].root))).toEqual(new Set(["agent", "plan"]));
    s = parseWorkbench(JSON.parse(JSON.stringify(s)))!;
    expect(s.sets.home!.order).toHaveLength(2);
  });
  it("rekeys an attached launch in a background set without navigating or stealing typing focus", () => {
    let s = origin();
    s = reduce(s, { type: "ensureDefaults", key: "launch:l", defaults: { agentTerminalId: "pty" } });
    s = reduce(s, { type: "attachWorkView", sourcePaneId: "home", pane: agent(null), paneId: "agent" });
    s = reduce(s, { type: "rekeySession", from: "launch:l", to: "plan:s", activate: false });
    expect(s.activeKey).toBe("home");
    expect(s.sets.home!.order).toEqual(["work"]);
    expect(shownPaneIds(s.sets.home!.tabs.work)).toEqual(["home"]);
    expect(paneIdsOf(s.sets.home!.tabs.work.root).some(id => s.sets.home!.panes[id].kind === "plan")).toBe(true);
    // Repeat with another set on screen; the home tab is still assembled.
    let away = reduce(origin(), { type: "ensureDefaults", key: "launch:l", defaults: { agentTerminalId: "pty" } });
    away = reduce(away, { type: "attachWorkView", sourcePaneId: "home", pane: agent(null), paneId: "agent" });
    away = reduce(away, { type: "selectSession", key: "plan:other" });
    away = reduce(away, { type: "rekeySession", from: "launch:l", to: "plan:s" });
    expect(away.activeKey).toBe("plan:other");
    expect(shownPaneIds(away.sets.home!.tabs.work)).toEqual(["home"]);
    expect(paneIdsOf(away.sets.home!.tabs.work.root)).toHaveLength(3);
  });
  it("merges any two work tabs at a pane edge, preserving both independent view groups", () => {
    let s = reduce(assembled(), { type: "expandView", paneId: "plan" });
    s = reduce(s, { type: "openTab", pane: agent("other", "pty2"), tabId: "other", paneId: "agent2" });
    s = reduce(s, { type: "openInActive", pane: plan("other"), paneId: "plan2" });
    s = reduce(s, { type: "mergeTab", tabId: "other", paneId: "plan", edge: "right" });
    expect(shownPaneIds(activeTabOf(s.sets.home!)!)).toEqual(["plan", "plan2"]);
    s = reduce(s, { type: "collapseView", paneId: "plan2" });
    expect(shownPaneIds(activeTabOf(s.sets.home!)!)).toEqual(["plan", "agent2"]);
    expect(selectTabCompanion(s)).toBeNull();
    s = reduce(s, { type: "expandView", paneId: "home" });
    expect(shownPaneIds(activeTabOf(s.sets.home!)!)).toEqual(["home", "agent2"]);
    expect(selectTabCompanion(s)).toBe("room");
  });
  it("splits beside work, instead of nesting new work inside a hidden face", () => {
    let s = reduce(assembled(), { type: "expandView", paneId: "plan" });
    s = reduce(s, { type: "splitPane", paneId: "plan", direction: "row", pane: plan("other"), newPaneId: "plan2" });
    expect(shownPaneIds(s.sets.home!.tabs.work)).toEqual(["plan", "plan2"]);
    s = reduce(s, { type: "collapseView", paneId: "plan" });
    expect(shownPaneIds(s.sets.home!.tabs.work)).toEqual(["home", "plan2"]);
  });
  it("roundtrips and reopens home, selected face, manual zoom and CLI mode", () => {
    let s = reduce(assembled(), { type: "setAgentView", paneId: "agent", view: "cli" });
    s = reduce(s, { type: "expandView", paneId: "agent" });
    s = reduce(s, { type: "zoomPane" });
    s = reduce(s, { type: "closeTab", tabId: "work" });
    s = parseWorkbench(JSON.parse(JSON.stringify(s)))!;
    s = reduce(s, { type: "reopenClosed" });
    const tab = activeTabOf(s.sets.home!)!;
    expect(tab.home).toBe("home");
    expect(tab.zoomed).toBe("agent");
    expect(shownPaneIds(tab)).toEqual(["agent"]);
    expect(s.sets.home!.panes.agent.data).toMatchObject({ view: "cli" });
  });
  it("prunes a selected plan and rehomes a deleted conversation without blanking the tab", () => {
    let s = reduce(assembled(), { type: "expandView", paneId: "plan" });
    s = reduce(s, { type: "prune", liveSessions: [], livePtys: ["pty"], knownSessions: [] });
    expect(shownPaneIds(s.sets.home!.tabs.work)).toHaveLength(1);
    expect(s.sets.home!.panes.plan).toBeUndefined();
    s = reduce(s, { type: "closePane", paneId: "home" });
    expect(s.sets.home!.tabs.work.home).toBe("agent");
    expect(shownPaneIds(s.sets.home!.tabs.work)).toEqual(["agent"]);
  });
  it("validates saved references, and excludes Agent/Plan from replaceable surface tiles", () => {
    let s = assembled();
    const root = s.sets.home!.tabs.work.root;
    if (!isSplit(root)) throw Error("group expected");
    root.selected = "missing";
    s.sets.home!.tabs.work.home = "missing";
    s = parseWorkbench(JSON.parse(JSON.stringify(s)))!;
    expect(s.sets.home!.tabs.work.home).toBe("home");
    expect(shownPaneIds(s.sets.home!.tabs.work)).not.toContain("missing");
    s = reduce(emptyWorkbench(), { type: "openTab", pane: agent("s"), paneId: "a" });
    s = reduce(s, { type: "openInActive", pane: plan("s"), paneId: "p" });
    s = reduce(s, { type: "sessionView", session: "a" });
    expect(tileOf(s)).toBeNull();
  });
});
