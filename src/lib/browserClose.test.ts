// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";

import { emptyWorkbench, type WorkbenchState } from "../workbench/model";
import { reduce } from "../workbench/reducer";
import { browserPanes, pagesLeaving } from "./browserClose";

const open = (state: WorkbenchState, key: string, paneId: string) =>
  reduce(state, { type: "openTab", key: key as "home", tabId: `tab-${paneId}`, paneId, pane: { kind: "browser", data: { workspace: "regular" } } });
const tabs = [{ id: "a" }, { id: "b", owner: "plan:s1" }, { id: "c", owner: "launch:x" }, { id: "d", owner: "plan:s2" }];
const ids = (pages: readonly { id: string }[] | null) => pages?.map((page) => page.id) ?? null;

describe("what a Browser tab takes with it", () => {
  const home = open(emptyWorkbench(), "home", "p1"), both = open(home, "plan:s1", "p2");

  it("lists the browser's panes by set, whatever else is open", () => {
    expect(browserPanes(emptyWorkbench())).toBe("");
    const plus = reduce(both, { type: "openTab", key: "home", pane: { kind: "servers", data: {} } } as never);
    expect(browserPanes(plus)).toBe("home\tp1\nplan:s1\tp2");
  });

  it("the last one takes every page, once", () => {
    expect(ids(pagesLeaving(tabs, browserPanes(home), ""))).toEqual(["a", "b", "c", "d"]);
    // Closed before the pages were back: they go as soon as they are.
    expect(ids(pagesLeaving(tabs, null, ""))).toEqual(["a", "b", "c", "d"]);
    expect(pagesLeaving(tabs, "", "")).toBeNull();
  });

  it("while another is open, only what no longer belongs in one", () => {
    const close = (key: string, paneId: string) => browserPanes(reduce(both, { type: "closeTab", key: key as "home", tabId: `tab-${paneId}` }));
    expect(ids(pagesLeaving(tabs, browserPanes(both), close("plan:s1", "p2")))).toEqual(["b"]);
    // Session s1's is what is left: only its page has a strip to be in.
    expect(ids(pagesLeaving(tabs, browserPanes(both), close("home", "p1")))).toEqual(["a", "c", "d"]);
  });

  it("nothing leaves when one opens, moves to another set, or a set keeps another", () => {
    expect(pagesLeaving(tabs, browserPanes(home), browserPanes(both))).toBeNull();
    expect(pagesLeaving(tabs, null, browserPanes(both))).toBeNull();
    expect(pagesLeaving(tabs, "launch:x\tp3\nhome\tp1", "home\tp1\nplan:s9\tp3")).toBeNull();
    expect(pagesLeaving(tabs, "home\tp1\nhome\tp4", "home\tp4")).toBeNull();
  });
});
