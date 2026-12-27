// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { activePanes } from "./view";
import { HOME_KEY, emptyWorkbench, type PaneInit } from "./model";
import { RAIL_OPEN_KEY } from "./rail";
import { reduce, type WorkbenchAction } from "./reducer";
import { createWorkbenchStore, type WorkbenchStore } from "./store";
import { useRailOpen } from "./useRailOpen";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const chat = (companionId: string): PaneInit => ({ kind: "chat", data: { source: "companion", companionId } });
const agent: PaneInit = { kind: "chat", data: { source: "agent", terminalId: "t", sessionId: null } };
const plan = (sessionId: string): PaneInit => ({ kind: "plan", data: { sessionId, version: null } });

let host: HTMLDivElement;
let root: Root;
let store: WorkbenchStore;
let rail: ReturnType<typeof useRailOpen>;
const Probe = () => ((rail = useRailOpen(store)), null);
const run = (...actions: WorkbenchAction[]) => act(async () => actions.forEach((a) => store.dispatch(a)));
const saved = () => JSON.parse(localStorage.getItem(RAIL_OPEN_KEY) ?? "{}") as Record<string, boolean>;
/** The one setting the kinds used to share, and what has been saved since. */
const mount = async (open: boolean, since: Record<string, boolean> = {}) => {
  localStorage.setItem("redline.commentPane.collapsed", JSON.stringify(!open));
  localStorage.setItem(RAIL_OPEN_KEY, JSON.stringify(since));
  await act(async () => root.render(<Probe />));
};

beforeEach(() => {
  localStorage.clear();
  store = createWorkbenchStore(emptyWorkbench(), reduce);
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(async () => act(async () => root.unmount()));

/** A chat in Home launches a plan, as `launchPlan` attaches it: its Agent
 *  view goes into the chat's own tab, behind the chat. */
const launched = () =>
  run({ type: "openTab", key: HOME_KEY, pane: chat("c"), paneId: "room", tabId: "work" }, { type: "attachWorkView", key: HOME_KEY, sourcePaneId: "room", pane: agent, paneId: "agent", activate: false, focusTab: true });
/** Its plan arrives, as App brings it in (`linkConversation`, then the plan
 *  to the front of the workspace the chat is in). */
const arrived = async (sessionId = "s1") => {
  await run({ type: "linkConversation", companionId: "c", sessionId }, { type: "openInActive", pane: plan(sessionId) });
  await act(async () => rail.holdPlan(sessionId));
};

describe("a chat that launches a plan", () => {
  it("stays a chat's tab until the plan arrives, so nothing opens and folding it is the chat's", async () => {
    await mount(true);
    await launched();
    expect(rail.kind).toBe("chat");
    expect(rail.collapsed).toBe(true);
    await act(async () => rail.setCollapsed(false));
    await act(async () => rail.setCollapsed(true));
    expect(saved()).toEqual({ chat: false });
  });

  it("then keeps the chat in view beside it, in the workspace it was in, saving nothing for plans", async () => {
    await mount(false);
    await launched();
    await arrived();
    expect(store.getState().activeKey).toBe(HOME_KEY);
    expect(activePanes(store.getState()).tab?.id).toBe("work");
    expect(rail.collapsed).toBe(false);
    expect(saved()).toEqual({});
    // Another plan is as you keep plans; back on this one it is still there.
    await run({ type: "openTab", key: HOME_KEY, pane: plan("s2"), tabId: "other" });
    expect(rail.collapsed).toBe(true);
    await run({ type: "selectTab", tabId: "work" });
    expect(rail.collapsed).toBe(false);
    // Picking one of its tabs there says nothing about plans either.
    await act(async () => rail.setCollapsed(false));
    expect(saved()).toEqual({});
    // Folded, it stays folded, and plans keep their own setting.
    await act(async () => rail.setCollapsed(true));
    expect(rail.collapsed).toBe(true);
    expect(saved()).toEqual({});
    await run({ type: "selectTab", tabId: "other" }, { type: "selectTab", tabId: "work" });
    expect(rail.collapsed).toBe(true);
  });

  it("outlives folding the panel somewhere else, and a second chat's plan", async () => {
    await mount(false);
    await launched();
    await arrived();
    await run({ type: "openTab", key: HOME_KEY, pane: plan("s2"), tabId: "other" });
    await act(async () => rail.holdPlan("s2"));
    expect(rail.collapsed).toBe(false);
    await act(async () => rail.setCollapsed(true));
    await run({ type: "selectTab", tabId: "work" });
    expect(rail.collapsed).toBe(false);
  });

  it("folds where plans are kept open too, as that choice", async () => {
    await mount(true);
    await launched();
    await arrived();
    await act(async () => rail.setCollapsed(true));
    expect(rail.collapsed).toBe(true);
    expect(saved()).toEqual({ plan: false });
  });
});

describe("a file or a diff opened from the panel", () => {
  const fromPanel = async (...actions: WorkbenchAction[]) => {
    await run(...actions);
    await act(async () => rail.holdTab());
  };
  const openA: WorkbenchAction = { type: "openFile", path: "/w/a.ts", mode: "preview" };

  it("keeps the panel open on the tab it lands in, and only there", async () => {
    await mount(false, { chat: true });
    await run({ type: "openTab", key: HOME_KEY, pane: chat("c"), tabId: "room" });
    expect(rail.collapsed).toBe(false);
    await fromPanel(openA);
    expect([rail.kind, rail.collapsed]).toEqual(["file", false]);
    // The next one takes the preview's place, in the same tab.
    await fromPanel({ type: "openFile", path: "/w/b.ts", mode: "preview" });
    expect(rail.collapsed).toBe(false);
    // One opened from anywhere else is as you keep files.
    await run({ type: "openFile", path: "/w/c.ts", mode: "tab" });
    expect(rail.collapsed).toBe(true);
    expect(saved()).toEqual({ chat: true });
  });

  it("folding it there folds that tab, and saves nothing for files", async () => {
    await mount(false, { chat: true });
    await run({ type: "openTab", key: HOME_KEY, pane: chat("c"), tabId: "room" });
    await fromPanel({ type: "openSurface", kind: "review", data: { repo: "/w", source: "uncommitted" } });
    expect(rail.collapsed).toBe(false);
    await act(async () => rail.setCollapsed(true));
    expect(rail.collapsed).toBe(true);
    expect(saved()).toEqual({ chat: true });
    await run({ type: "selectTab", tabId: "room" });
    expect(rail.collapsed).toBe(false);
  });

  it("where files are kept open, it is that setting and nothing held", async () => {
    await mount(true, { chat: true });
    await run({ type: "openTab", key: HOME_KEY, pane: chat("c"), tabId: "room" });
    await fromPanel(openA);
    await run({ type: "openFile", path: "/w/c.ts", mode: "tab" });
    await act(async () => rail.setCollapsed(true));
    expect(saved()).toEqual({ chat: true, file: false });
    await run(openA);
    expect(rail.collapsed).toBe(true);
  });
});
