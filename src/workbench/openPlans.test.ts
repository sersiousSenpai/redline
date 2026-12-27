// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
import { describe, expect, it } from "vitest";

import { emptyWorkbench, type PaneInit } from "./model";
import { openPlans, planIsOpen, terminalIsOpen } from "./openPlans";
import { reduce } from "./reducer";

const plan = (sessionId: string): PaneInit => ({ kind: "plan", data: { sessionId, version: null } });
const agent = (terminalId: string): PaneInit => ({ kind: "chat", data: { source: "agent", terminalId, sessionId: null } });
const base = () => reduce(emptyWorkbench(), { type: "openTab", pane: plan("A"), tabId: "a" });

describe("which plans are open", () => {
  it("any tab of a set the reviewer uses, on screen or behind", () => {
    const s = reduce(base(), { type: "openTab", pane: plan("B"), tabId: "b" });
    expect([...openPlans(s)].sort()).toEqual(["A", "B"]);
    expect(planIsOpen(reduce(s, { type: "closeTab", tabId: "a" }), "A")).toBe(false);
  });

  it("not the one waiting in its own set, filled quietly as it arrived, until they go there", () => {
    const filled = reduce(base(), { type: "ensureDefaults", key: "plan:C" });
    expect(planIsOpen(filled, "C")).toBe(false);
    expect(planIsOpen(reduce(filled, { type: "selectSession", key: "plan:C" }), "C")).toBe(true);
  });

  it("a launch nobody is watching arrives without a Plan tab beside its Agent tab", () => {
    let s = reduce(base(), { type: "openTab", key: "launch:L", pane: agent("t1"), activate: false });
    s = reduce(s, { type: "openTab", pane: agent("t1"), activate: false });
    const seen = reduce(s, { type: "rekeySession", from: "launch:L", to: "plan:N" });
    expect(planIsOpen(seen, "N")).toBe(true);
    const quiet = reduce(s, { type: "rekeySession", from: "launch:L", to: "plan:N", quiet: true });
    expect(planIsOpen(quiet, "N")).toBe(false);
    expect(quiet.activeKey).toBe(s.activeKey);
    // Its Agent tab still learns whose it is.
    expect(Object.values(quiet.sets.home!.panes).find((p) => p.kind === "chat")!.data).toMatchObject({ sessionId: "N" });
  });

  it("a chat whose plan arrives while nobody is in it gets the link and no tab", () => {
    const s = reduce(base(), { type: "openTab", pane: { kind: "chat", data: { source: "companion", companionId: "c" } } as PaneInit });
    expect(planIsOpen(reduce(s, { type: "linkConversation", companionId: "c", sessionId: "N" }), "N")).toBe(true);
    const quiet = reduce(s, { type: "linkConversation", companionId: "c", sessionId: "N", quiet: true });
    expect(planIsOpen(quiet, "N")).toBe(false);
    expect(Object.values(quiet.sets.home!.panes).find((p) => p.kind === "chat")!.data).toMatchObject({ sessionId: "N" });
  });
});

describe("which terminals the reviewer has up", () => {
  it("a tile of a wall, or an Agent tab", () => {
    let s = reduce(base(), { type: "openTab", pane: { kind: "terminals", data: { tiles: ["t1"] } } as PaneInit });
    s = reduce(s, { type: "openTab", pane: agent("t2"), tabId: "ag" });
    expect(["t1", "t2", "t3"].map((id) => terminalIsOpen(s, id))).toEqual([true, true, false]);
    expect(terminalIsOpen(reduce(s, { type: "closeTab", tabId: "ag" }), "t2")).toBe(false);
  });
});
