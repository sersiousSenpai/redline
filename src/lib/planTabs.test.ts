// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: async () => null }));
import { emptyWorkbench, type PaneInit } from "../workbench/model";
import { reduce } from "../workbench/reducer";
import { byRedline, createWorkbenchStore, type WorkbenchStore } from "../workbench/store";
import { HAND_MS, watchPlanTabs, whoDidIt } from "./planTabs";

const plan = (sessionId: string): PaneInit => ({ kind: "plan", data: { sessionId, version: null } });
let store: WorkbenchStore;
let rows: [string, string, string, string][];
let closed: [string, string][];
let off: () => void;
beforeEach(() => {
  rows = [];
  closed = [];
  store = createWorkbenchStore(emptyWorkbench(), reduce);
  off = watchPlanTabs(store, { closed: (id, by) => void closed.push([id, by]) }, (id, opened, by, detail) => void rows.push([id, opened ? "opened" : "closed", by, detail]));
});
afterEach(() => off());

describe("the journal of plan tabs", () => {
  it("records each open and close once, and who did it", () => {
    byRedline("its plan arrived", () => store.dispatch({ type: "openTab", pane: plan("A"), tabId: "a" }));
    store.dispatch({ type: "openTab", pane: { kind: "memory", data: {} } });
    store.dispatch({ type: "closeTab", tabId: "a" });
    store.dispatch({ type: "reopenClosed" });
    byRedline("it was archived", () => store.dispatch({ type: "dropSessionPanes", sessionIds: ["A"] }));
    expect(rows).toEqual([
      ["A", "opened", "redline", "openTab: its plan arrived"],
      ["A", "closed", "you", "closeTab"],
      ["A", "opened", "you", "reopenClosed"],
      ["A", "closed", "redline", "dropSessionPanes: it was archived"],
    ]);
    // Only what the reviewer closed is theirs to clean up after.
    expect(closed).toEqual([["A", "you"], ["A", "redline"]]);
  });

  it("a plan that opens with nobody's hand near it is the row to look for", () => {
    store.dispatch({ type: "openTab", pane: plan("A") });
    expect(rows).toEqual([["A", "opened", "redline", "openTab: unexplained"]]);
  });

  it("a click or a key just before is the reviewer; long before is not; Redline's own word wins", () => {
    expect(whoDidIt(null, "openInActive", 200)).toEqual({ by: "you", detail: "openInActive" });
    expect(whoDidIt(null, "openInActive", HAND_MS + 1).by).toBe("redline");
    expect(whoDidIt("its plan arrived", "openInActive", 10).by).toBe("redline");
  });
});
