// SPDX-License-Identifier: Apache-2.0
import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { emptyWorkbench, paneIdsOf, shownPaneIds, type PaneInit } from "./model";
import { reduce } from "./reducer";
import { captureWorkLaunchOrigin, launchedWorkAction, mintedDraftAction, stillAtLaunch } from "./workLaunch";
const draft = (draftId: string): PaneInit => ({ kind: "drafter", data: { draftId } });
const agent: PaneInit = { kind: "chat", data: { source: "agent", terminalId: "pty", sessionId: null } };
const base = () => reduce(emptyWorkbench(), { type: "openTab", pane: draft("A"), paneId: "a", tabId: "ta" });
it("attaches to the captured source without navigating when another tab was selected during spawn", () => {
  let s = base(); const origin = captureWorkLaunchOrigin(s, { draftId: "A" });
  s = reduce(s, { type: "openTab", pane: draft("B"), paneId: "b", tabId: "tb" });
  s = reduce(s, launchedWorkAction(s, origin, agent)!);
  expect(s.sets.home!.activeTabId).toBe("tb");
  expect(s.sets.home!.panes.b.data).toEqual({ draftId: "B" });
  expect(paneIdsOf(s.sets.home!.tabs.ta.root)).toHaveLength(2);
  expect(shownPaneIds(s.sets.home!.tabs.ta)).toEqual(["a"]);
});
it("preserves foreground launch and keeps a switch to another workspace in front", () => {
  let s = base(); const origin = captureWorkLaunchOrigin(s, { draftId: "A" });
  const front = reduce(s, launchedWorkAction(s, origin, agent)!);
  expect(shownPaneIds(front.sets.home!.tabs.ta)).not.toEqual(["a"]);
  s = reduce(s, { type: "selectSession", key: "plan:other" });
  s = reduce(s, launchedWorkAction(s, origin, agent)!);
  expect(s.activeKey).toBe("plan:other");
  expect(paneIdsOf(s.sets.home!.tabs.ta.root)).toHaveLength(2);
});
it("does not mutate a pane that now holds a different draft, or fall back to an unrelated focused draft", () => {
  let s = base(); const origin = captureWorkLaunchOrigin(s, { draftId: "A" });
  s = reduce(s, { type: "replacePane", paneId: "a", pane: draft("B") });
  const action = launchedWorkAction(s, origin, agent)!;
  expect(action.type).toBe("openTab");
  s = reduce(s, action);
  expect(s.sets.home!.panes.a.data).toEqual({ draftId: "B" });
  expect(captureWorkLaunchOrigin(base(), { draftId: "another" }).source).toBeUndefined();
});
it("captures before any await and carries the same origin through setup retry", () => {
  const app = readFileSync("src/App.tsx", "utf8");
  const launch = app.slice(app.indexOf("  const launchPlan = async"), app.indexOf('  // "Run" on a Localhost card'));
  expect(launch.indexOf("captureWorkLaunchOrigin(wb.getState(), req)")).toBeLessThan(launch.indexOf("await "));
  expect(launch).toContain("launchPlan({ ...req, choice }, workOrigin)");
  expect(launch).not.toContain("activePanes(wb.getState())");
});

it("minting a draft after navigation updates only its origin, with no global selection request", () => {
  let s = base(); const origin = captureWorkLaunchOrigin(s, { draftId: "A" });
  s = reduce(s, { type: "openTab", pane: draft("B"), paneId: "b", tabId: "tb" });
  const result = mintedDraftAction(s, origin, "NEW", false);
  expect(result.foreground).toBe(false);
  s = reduce(s, result.action!);
  expect(s.sets.home!.activeTabId).toBe("tb");
  expect(s.sets.home!.panes.a.data).toEqual({ draftId: "NEW" });
  expect(s.sets.home!.panes.b.data).toEqual({ draftId: "B" });
  const attached = mintedDraftAction(s, { ...origin, source: s.sets.home!.panes.a }, "CHILD", true);
  s = reduce(s, attached.action!);
  expect(attached.foreground).toBe(false);
  expect(s.sets.home!.activeTabId).toBe("tb");
  expect(paneIdsOf(s.sets.home!.tabs.ta.root)).toHaveLength(2);
});
it("a replaced source during mint cannot become a different draft", () => {
  let s = base(); const origin = captureWorkLaunchOrigin(s, { draftId: "A" });
  s = reduce(s, { type: "replacePane", paneId: "a", pane: draft("B") });
  const completion = mintedDraftAction(s, origin, "NEW", false);
  expect(completion.foreground).toBe(false);
  s = reduce(s, completion.action!);
  expect(s.sets.home!.panes.a.data).toEqual({ draftId: "B" });
  expect(s.sets.home!.activeTabId).toBe("ta");
});
it("still at launch: the tab it was launched from, or its agent on screen, and nowhere else", () => {
  let s = base(); const origin = captureWorkLaunchOrigin(s, { draftId: "A" });
  expect(stillAtLaunch(s, { origin })).toBe(true);
  s = reduce(s, launchedWorkAction(s, origin, agent)!);
  expect(stillAtLaunch(s, { origin, terminalId: "pty" })).toBe(true);
  // Another tab, then another workspace.
  const other = reduce(s, { type: "openTab", pane: draft("B"), paneId: "b", tabId: "tb" });
  expect(stillAtLaunch(other, { origin, terminalId: "pty" })).toBe(false);
  expect(stillAtLaunch(reduce(s, { type: "selectSession", key: "plan:other" }), { origin, terminalId: "pty" })).toBe(false);
  // Its own Agent tab, wherever that is; its launch's set.
  expect(stillAtLaunch(reduce(other, { type: "openTab", pane: agent }), { terminalId: "pty" })).toBe(true);
  expect(stillAtLaunch(reduce(s, { type: "selectSession", key: "launch:L" }), { launchId: "L" })).toBe(true);
});
it("a plan typed in a terminal is theirs to see only while that terminal is on screen", () => {
  const wall = reduce(base(), { type: "openTab", pane: { kind: "terminals", data: { tiles: ["typed"] } } as PaneInit, tabId: "w" });
  expect(stillAtLaunch(wall, { terminalId: "typed" })).toBe(true);
  expect(stillAtLaunch(wall, { terminalId: "elsewhere" })).toBe(false);
  expect(stillAtLaunch(wall, {})).toBe(false);
  expect(stillAtLaunch(reduce(wall, { type: "selectTab", tabId: "ta" }), { terminalId: "typed" })).toBe(false);
});
