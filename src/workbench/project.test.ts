// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
import { describe, expect, it } from "vitest";

import { emptyTabSet, emptyWorkbench, type AnyPane, type SessionKey, type TabSet, type WorkbenchState } from "./model";
import { activeProject, knownProjectOf, projectOfPage, projectOfPane, repoName, type ProjectSources } from "./project";

const ATLAS = "/w/atlas";
const TRAY = "/w/tray";
const DIN = "/w/din";

const sources = (over: Partial<ProjectSources> = {}): ProjectSources => ({
  session: (id) => ({ s1: ATLAS, s2: TRAY })[id],
  launch: (id) => ({ l1: DIN })[id],
  terminal: (id) => ({ t1: ATLAS, t2: TRAY })[id],
  chat: (id) => ({ c1: TRAY, c2: null })[id],
  draft: (id) => ({ d1: DIN, d2: null })[id],
  page: null,
  review: null,
  home: null,
  known: [ATLAS, TRAY, DIN],
  ...over,
});

const pane = (id: string, kind: AnyPane["kind"], data: unknown = {}): AnyPane => ({ id, kind, data }) as unknown as AnyPane;
const PLAN = pane("plan", "plan", { sessionId: "s1", version: null });
const CHAT = pane("chat", "chat", { source: "companion", companionId: "c1" });
const NO_REPO_CHAT = pane("bare", "chat", { source: "companion", companionId: "c2" });
const BROWSER = pane("web", "browser", { workspace: "regular" });
const MEMORY = pane("mem", "memory");
const DOOR = pane("door", "door", { draftKey: "k" });

/** One tab per list of panes; the first pane of each is focused. */
function shown(tabs: AnyPane[][], front: number, opts: { key?: SessionKey; focus?: string; recent?: number[] } = {}): WorkbenchState {
  const key = opts.key ?? "home";
  const set: TabSet = {
    ...emptyTabSet(),
    order: tabs.map((_, i) => `tab${i}`),
    activeTabId: `tab${front}`,
    recent: opts.recent?.map((i) => `tab${i}`),
    tabs: Object.fromEntries(tabs.map((panes, i) => [`tab${i}`, {
      id: `tab${i}`,
      root: panes.length === 1 ? { pane: panes[0].id } : { split: true as const, direction: "row" as const, children: panes.map((p) => ({ pane: p.id })), weights: panes.map(() => 1 / panes.length) },
      focusedPaneId: i === front && opts.focus ? opts.focus : panes[0].id,
    }])),
    panes: Object.fromEntries(tabs.flat().map((p) => [p.id, p])),
  };
  return { ...emptyWorkbench(), activeKey: key, sets: { home: emptyTabSet(), [key]: set } };
}

describe("projectOfPane: every kind of tab answers for itself", () => {
  it("a plan and its agent are in the session's repo", () => {
    expect(projectOfPane(PLAN, sources())).toBe(ATLAS);
    expect(projectOfPane(pane("a", "chat", { source: "agent", terminalId: "t2", sessionId: "s1" }), sources())).toBe(ATLAS);
  });

  it("an agent whose plan has not arrived is where its terminal is", () => {
    expect(projectOfPane(pane("a", "chat", { source: "agent", terminalId: "t2", sessionId: null }), sources())).toBe(TRAY);
  });

  it("a chat has the repo saved on it, or none", () => {
    expect(projectOfPane(CHAT, sources())).toBe(TRAY);
    expect(projectOfPane(NO_REPO_CHAT, sources())).toBeNull();
  });

  it("a draft and a review have what they name on screen", () => {
    expect(projectOfPane(pane("d", "drafter", { draftId: "d1" }), sources())).toBe(DIN);
    expect(projectOfPane(pane("d", "drafter", { draftId: "d2" }), sources())).toBeNull();
    // The Review pane's own picker wins over what the tab was opened with.
    expect(projectOfPane(pane("r", "review", { repo: ATLAS, source: "uncommitted" }), sources({ review: TRAY }))).toBe(TRAY);
    expect(projectOfPane(pane("r", "review", { repo: ATLAS, source: "uncommitted" }), sources())).toBeNull();
  });

  it("Home is in the repo its chip names", () => {
    expect(projectOfPane(DOOR, sources({ home: DIN }))).toBe(DIN);
    expect(projectOfPane(DOOR, sources())).toBeNull();
  });

  it("a ⌘T door is in its own chip's repo, whatever Home's says", () => {
    const door = (project: { path: string | null }) => pane("door2", "door", { draftKey: "k2", project });
    expect(projectOfPane(door({ path: TRAY }), sources({ home: DIN }))).toBe(TRAY);
    expect(projectOfPane(door({ path: null }), sources({ home: DIN }))).toBeNull();
  });

  it("a wall is where its focused terminal is; one in the home folder is nowhere", () => {
    const wall = (focus: number) => pane("w", "terminals", { tiles: ["t1", "t2", "t9"], focus, zoomed: null, pinned: [] });
    expect(projectOfPane(wall(0), sources())).toBe(ATLAS);
    expect(projectOfPane(wall(1), sources())).toBe(TRAY);
    expect(projectOfPane(wall(2), sources())).toBeUndefined();
  });

  it("a file is in the known repo that holds it", () => {
    expect(projectOfPane(pane("f", "file", { path: "/w/tray/src/a.ts" }), sources())).toBe(TRAY);
    expect(projectOfPane(pane("f", "file", { path: "/etc/hosts" }), sources())).toBeUndefined();
  });

  it("a file is in its plan's or chat's repo, not in a folder seen inside it", () => {
    const file = (path: string, over: Partial<ProjectSources>) => projectOfPane(pane("f", "file", { path }), sources(over));
    expect(file("/w/tray/src/ui/a.ts", { folders: ["/w/tray/src", "/w/tray/src/ui"] })).toBe(TRAY);
    expect(file("/w/lab/src/a.ts", { folders: ["/w/lab"] })).toBe("/w/lab");
    expect(file("/w/lab/src/a.ts", {})).toBeUndefined();
  });

  it("Memory and Localhost keep none", () => {
    expect(projectOfPane(MEMORY, sources())).toBeUndefined();
    expect(projectOfPane(pane("s", "servers"), sources())).toBeUndefined();
  });
});

describe("projectOfPage: a page chat's own repo comes first", () => {
  it("the saved repo wins over the session that opened the page", () => {
    expect(projectOfPage({ saved: { path: TRAY }, owner: "plan:s1" }, sources())).toBe(TRAY);
    expect(projectOfPane(BROWSER, sources({ page: { saved: { path: TRAY }, owner: "plan:s1" } }))).toBe(TRAY);
  });

  it("a page chat set to No repo stays there, whoever opened the page", () => {
    expect(projectOfPage({ saved: { path: null }, owner: "plan:s1" }, sources())).toBeNull();
  });

  it("nothing saved: the plan or the launch that opened it", () => {
    expect(projectOfPage({ owner: "plan:s1" }, sources())).toBe(ATLAS);
    expect(projectOfPage({ saved: null, owner: "launch:l1" }, sources())).toBe(DIN);
  });

  it("a page nobody owns has none", () => {
    expect(projectOfPage({ owner: null }, sources())).toBeUndefined();
    expect(projectOfPage(null, sources())).toBeUndefined();
  });
});

describe("activeProject: the tab in front, never the one before it", () => {
  it("a chat keeps its repo after a plan about another one", () => {
    const tabs = [[PLAN], [CHAT], [NO_REPO_CHAT], [BROWSER], [MEMORY]];
    expect(activeProject(shown(tabs, 0), sources())).toBe(ATLAS);
    expect(activeProject(shown(tabs, 1, { recent: [0] }), sources())).toBe(TRAY);
    expect(activeProject(shown(tabs, 2, { recent: [0] }), sources())).toBeNull();
    // A page and Memory opened after the plan borrow nothing from it.
    expect(activeProject(shown(tabs, 3, { recent: [0] }), sources())).toBeNull();
    expect(activeProject(shown(tabs, 4, { recent: [0] }), sources())).toBeNull();
  });

  it("two tiles: the focused one answers, and one that keeps none asks its neighbour", () => {
    expect(activeProject(shown([[PLAN, CHAT]], 0, { focus: "plan" }), sources())).toBe(ATLAS);
    expect(activeProject(shown([[PLAN, CHAT]], 0, { focus: "chat" }), sources())).toBe(TRAY);
    expect(activeProject(shown([[PLAN, BROWSER]], 0, { focus: "web" }), sources())).toBe(ATLAS);
    // "No repo" is an answer: it borrows from nobody.
    expect(activeProject(shown([[PLAN, NO_REPO_CHAT]], 0, { focus: "bare" }), sources())).toBeNull();
  });

  it("a tab in a session's own workspace is that session's when it keeps none", () => {
    expect(activeProject(shown([[MEMORY]], 0, { key: "plan:s2" }), sources())).toBe(TRAY);
    expect(activeProject(shown([[BROWSER]], 0, { key: "launch:l1" }), sources())).toBe(DIN);
  });

  it("an empty set has none", () => {
    expect(activeProject(emptyWorkbench(), sources())).toBeNull();
  });
});

describe("knownProjectOf and repoName", () => {
  it("the deepest known repo, on whole folder names", () => {
    expect(knownProjectOf("/w/atlas/web/a.ts", ["/w", ATLAS, "/w/atlas/web/"])).toBe("/w/atlas/web");
    expect(knownProjectOf("/w/atlas-old/a.ts", [ATLAS])).toBeUndefined();
    expect(knownProjectOf(ATLAS, [ATLAS])).toBe(ATLAS);
  });

  it("a repo is called by its folder", () => {
    expect(repoName("/w/atlas/")).toBe("atlas");
    expect(repoName("/")).toBe("/");
  });
});
