// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
import { describe, expect, it } from "vitest";

import { HOME_KEY, PANE_KINDS, emptyWorkbench, planKey, type PaneInit } from "./model";
import {
  RAIL_MAX_W,
  RAIL_MIN_W,
  clampRailWidth,
  parseRailMemory,
  parseRailOpen,
  railOpenIn,
  railTabFor,
  railTabsFor,
  rememberRailTab,
  tabKindOf,
} from "./rail";
import { reduce } from "./reducer";

describe("the rail's tabs per pane kind", () => {
  it("follows the frame's table, default first", () => {
    expect(railTabsFor("plan")).toEqual(["discussion", "talk", "files", "changes"]);
    expect(railTabsFor("drafter")).toEqual(["discussion", "talk", "files"]);
    expect(railTabsFor("browser")).toEqual(["talk", "files", "changes"]);
    expect(railTabsFor("review")).toEqual(["discussion", "changes", "files", "talk"]);
    for (const kind of ["chat", "terminals", "file", "door"] as const) expect(railTabsFor(kind)).toEqual(["files", "changes", "talk"]);
    expect(railTabsFor(null)).toEqual(["files", "changes", "talk"]);
  });
  it("every kind can reach Talk: voice is never buried", () => {
    for (const kind of PANE_KINDS) expect(railTabsFor(kind)).toContain("talk");
  });
});

describe("the remembered tab", () => {
  it("is the default until one is picked, then that one per kind", () => {
    expect(railTabFor("plan", {})).toBe("discussion");
    const memory = rememberRailTab({}, "plan", "files");
    expect(railTabFor("plan", memory)).toBe("files");
    // Another kind keeps its own.
    expect(railTabFor("browser", memory)).toBe("talk");
  });
  it("ignores a remembered tab the kind no longer offers", () => {
    expect(railTabFor("drafter", { drafter: "changes" })).toBe("discussion");
  });
  it("is identity when nothing changes, and never stores a tab a kind lacks", () => {
    const memory = rememberRailTab({}, "plan", "files");
    expect(rememberRailTab(memory, "plan", "files")).toBe(memory);
    expect(rememberRailTab(memory, "browser", "discussion")).toBe(memory);
    // No kind (nothing focused) is the door's row.
    expect(rememberRailTab({}, null, "changes")).toEqual({ door: "changes" });
  });
  it("parses what was stored as untrusted", () => {
    expect(parseRailMemory(null)).toEqual({});
    expect(parseRailMemory("plan")).toEqual({});
    expect(parseRailMemory(["files"])).toEqual({});
    expect(parseRailMemory({ plan: "files", browser: "discussion", nope: "files", file: 3, review: "talk" })).toEqual({ plan: "files", review: "talk" });
  });
});

describe("open or closed, per kind of tab", () => {
  const plan: PaneInit = { kind: "plan", data: { sessionId: "s1", version: null } };
  const chat: PaneInit = { kind: "chat", data: { source: "companion", companionId: "c" } };
  const agent: PaneInit = { kind: "chat", data: { source: "agent", terminalId: "t", sessionId: "s1" } };
  const browser: PaneInit = { kind: "browser", data: { workspace: "regular" } };
  const tab = (first: PaneInit, beside?: PaneInit) => {
    const s = reduce(emptyWorkbench(), { type: "openTab", key: HOME_KEY, pane: first, paneId: "a" });
    return beside ? reduce(s, { type: "splitPane", paneId: "a", direction: "row", pane: beside, newPaneId: "b" }) : s;
  };

  it("chats start closed; everything else starts as the one setting was", () => {
    for (const kind of PANE_KINDS) {
      expect(railOpenIn(kind, {}, true)).toBe(kind !== "chat");
      expect(railOpenIn(kind, {}, false)).toBe(false);
    }
  });
  it("each kind keeps its own from then on", () => {
    const open = { chat: true, browser: false };
    expect(railOpenIn("chat", open, false)).toBe(true);
    expect(railOpenIn("browser", open, true)).toBe(false);
    expect(railOpenIn("plan", open, true)).toBe(true);
  });
  it("moving between two tiles never changes the kind", () => {
    for (const [first, beside, kind] of [[chat, browser, "chat"], [browser, chat, "chat"], [chat, plan, "plan"], [plan, browser, "plan"]] as const) {
      const s = tab(first, beside);
      for (const paneId of ["a", "b"]) expect(tabKindOf(reduce(s, { type: "focusPane", paneId }))).toBe(kind);
    }
  });
  it("an agent a chat or a draft launched leaves the tab theirs until its plan arrives", () => {
    const draft: PaneInit = { kind: "drafter", data: { draftId: "d" } };
    for (const [first, kind] of [[chat, "chat"], [draft, "drafter"]] as const) {
      const launched = reduce(tab(first), { type: "attachWorkView", sourcePaneId: "a", pane: agent, activate: false, focusTab: true });
      expect(tabKindOf(launched)).toBe(kind);
      const pane = { ...plan };
      expect(tabKindOf(reduce(launched, { type: "attachWorkView", sourcePaneId: "a", pane, activate: true }))).toBe("plan");
    }
  });
  it("a plan's agent is one of the plan's views, and a tab with nothing is the door's", () => {
    expect(tabKindOf(tab(agent))).toBe("plan");
    expect(tabKindOf(tab(chat))).toBe("chat");
    expect(tabKindOf(tab({ kind: "memory", data: {} }))).toBe("memory");
    expect(tabKindOf(emptyWorkbench())).toBe("door");
    expect(tabKindOf(reduce(emptyWorkbench(), { type: "selectSession", key: planKey("s1") }))).toBe("plan");
  });
  it("parses what was stored as untrusted", () => {
    expect(parseRailOpen(null)).toEqual({});
    expect(parseRailOpen([true])).toEqual({});
    expect(parseRailOpen({ plan: true, chat: "yes", nope: true, browser: false })).toEqual({ plan: true, browser: false });
  });
});

describe("the rail's width", () => {
  it("clamps to 280–600 and survives garbage", () => {
    expect(clampRailWidth(240)).toBe(RAIL_MIN_W);
    expect(clampRailWidth(900)).toBe(RAIL_MAX_W);
    expect(clampRailWidth(360.4)).toBe(360);
    expect(clampRailWidth(Number.NaN)).toBe(RAIL_MIN_W);
  });
});
