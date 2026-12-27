// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
import { describe, expect, it } from "vitest";
import {
  chatHome,
  chatsElsewhere,
  contextLine,
  dockDescriptor,
  eventTakesFocus,
  letGo,
  normalize,
  reduceChatWorld,
  resolveConversation,
  type ChatEvent,
  type ChatTab,
  type ChatWorld,
} from "./scope";

// Conformance: conversation scope. Each title starts with the rule it pins
// (invariants.ts), and every gesture runs through the one reducer.

const tab = (id: string): ChatTab => ({ id: `t-${id}`, browseId: id, title: `${id}.test`, url: `https://${id}.test` });
let minted = 0;
const mint = () => `new-${++minted}`;
/** Two tabs, the second in view, and a chat that began in neither. */
const world = (over: Partial<ChatWorld> = {}): ChatWorld => ({
  workspace: "regular",
  tabs: [tab("one"), tab("two")],
  activeId: "t-two",
  discussionId: "t-two",
  current: { regular: "chat" },
  kept: {},
  ...over,
});
const run = (w: ChatWorld, ...events: ChatEvent[]) => events.reduce((acc, e) => reduceChatWorld(acc, e, mint), w);
const at = (w: ChatWorld) => resolveConversation(w)!;
const thread = (w: ChatWorld) => resolveConversation(w)?.browseId;
const select = (id: string): ChatEvent => ({ type: "user-select-tab", tabId: `t-${id}` });
const open = (browseId: string): ChatEvent => ({ type: "open-chat", browseId });
const agentOpens = (id: string): ChatEvent => ({ type: "agent-open-tab", tab: tab(id) });
const keep: ChatEvent = { type: "toggle-kept" };
const fresh: ChatEvent = { type: "new-chat" };

describe("one chat follows the user", () => {
  it("BC-2 every tab switch, new tab and agent focus moves the page, never the conversation", () => {
    let w = world();
    for (const [event, label, number] of [
      [select("one"), "browser-t-one", 1],
      [{ type: "user-open-tab", tab: tab("three") }, "browser-t-three", 3],
      [{ type: "agent-focus-tab", tabId: "t-two" }, "browser-t-two", 2],
    ] as [ChatEvent, string, number][]) {
      w = run(w, event);
      expect(at(w)).toMatchObject({ kind: "current", browseId: "chat", scope: "following-tabs", targetLabel: label, targetNumber: number });
    }
  });
  it("BC-2 the header always says which page it is about", () => {
    expect(contextLine(at(world()))).toEqual(["On tab 2 — two.test"]);
    expect(contextLine(at(run(world(), select("one"))))).toEqual(["On tab 1 — one.test"]);
    expect(contextLine(at(run(world(), keep)))).toEqual(["On tab 2 — two.test"]);
  });
  it("BC-9 a workspace no chat has followed yet starts on the chat of the tab in view", () => {
    // The first launch after the update: whatever linked mode held is not read.
    expect(thread(normalize(world({ current: {} }), mint))).toBe("two");
    // Unless that chat is already another's.
    expect(thread(normalize(world({ current: { m1: "two" } }), mint))).toMatch(/^new-/);
    expect(resolveConversation(world({ current: {} }))).toBeNull();
  });
});

describe("the ways out", () => {
  it("BC-3 a kept chat stays with its tab and a new one follows", () => {
    let w = run(world(), keep);
    expect(at(w)).toMatchObject({ kind: "kept", browseId: "chat", scope: "pinned-page" });
    w = run(w, select("one"));
    const next = thread(w);
    expect(next).toMatch(/^new-/);
    w = run(w, select("two"));
    expect(thread(w)).toBe("chat");
    // Its tab closed, the entry stays: reopened, the tab has its chat again.
    w = run(w, { type: "close-tab", tabId: "t-two" });
    expect(thread(w)).toBe(next);
    expect(thread(run(w, { type: "user-open-tab", tab: tab("two") }))).toBe("chat");
  });
  it("BC-3 letting it go makes it the one that follows", () => {
    const w = run(world(), keep, keep, select("one"));
    expect(at(w)).toMatchObject({ kind: "current", browseId: "chat" });
    expect(w.kept).toEqual({});
  });
  it("BC-3 a new chat takes the place of the one on screen, and only that one", () => {
    expect(at(run(world(), fresh))).toMatchObject({ kind: "current", browseId: expect.stringMatching(/^new-/) });
    // On a kept tab it is the tab's; the chat that follows elsewhere stays.
    let w = run(world({ kept: { two: "own" } }), fresh);
    expect(at(w)).toMatchObject({ kind: "kept", browseId: expect.stringMatching(/^new-/) });
    w = run(w, select("one"));
    expect(thread(w)).toBe("chat");
  });
  it("BC-42 a chat from the list goes on here; one kept on an open tab is shown there", () => {
    let w = run(world(), open("old"));
    expect(at(w)).toMatchObject({ kind: "current", browseId: "old", targetLabel: "browser-t-two" });
    w = run(world({ kept: { one: "own" } }), open("own"));
    expect(at(w)).toMatchObject({ kind: "kept", browseId: "own", targetLabel: "browser-t-one" });
    // One kept on a closed tab is let go of there: never in two places.
    w = run(world({ kept: { closed: "old" } }), open("old"));
    expect([thread(w), w.kept]).toEqual(["old", {}]);
    // On a kept tab, the pick is that tab's; the current chat un-keeps it.
    w = run(world({ kept: { two: "own" } }), open("old"));
    expect(at(w)).toMatchObject({ kind: "kept", browseId: "old" });
    expect(at(run(w, open("chat")))).toMatchObject({ kind: "current", browseId: "chat" });
  });
  it("BC-42 a chat another workspace is on is left to it", () => {
    const w = world({ current: { regular: "chat", m1: "theirs" } });
    expect(chatsElsewhere(w)).toEqual(["theirs"]);
    expect(run(w, open("theirs"))).toEqual(w);
  });
});

describe("a page the agent opens", () => {
  it("BC-5 comes forward under the conversation", () => {
    const w = run(world(), agentOpens("three"));
    expect(at(w)).toMatchObject({ browseId: "chat", targetLabel: "browser-t-three", targetNumber: 3, anchoredFrom: null });
    expect(contextLine(at(w))).toEqual(["On tab 3 — three.test"]);
  });
  it("BC-5 never takes a kept chat off screen, which says where it is kept; a click does", () => {
    let w = run(world(), keep, agentOpens("three"));
    expect(at(w)).toMatchObject({ kind: "kept", browseId: "chat", targetLabel: "browser-t-three", anchoredFrom: "two.test" });
    expect(contextLine(at(w))).toEqual(["On tab 3 — three.test", "Kept on two.test"]);
    // Let go of there, it follows from there.
    expect(at(run(w, keep))).toMatchObject({ kind: "current", browseId: "chat", targetLabel: "browser-t-three" });
    w = run(w, select("three"));
    expect(at(w)).toMatchObject({ kind: "current", browseId: expect.stringMatching(/^new-/) });
  });
  it("BC-5 opening an address that is already open brings its tab forward, never a second copy", () => {
    const w = run(world(), agentOpens("one"));
    expect(w.tabs.map((t) => t.id)).toEqual(["t-one", "t-two"]);
    expect(at(w).targetLabel).toBe("browser-t-one");
    expect(run(w, { type: "user-open-tab", tab: tab("one") }).tabs).toHaveLength(2);
  });
  it("BC-5 an agent /focus is a full switch, like a click", () => {
    const w = run(world(), keep, agentOpens("three"), { type: "agent-focus-tab", tabId: "t-one" });
    expect(at(w)).toMatchObject({ kind: "current", targetLabel: "browser-t-one", anchoredFrom: null });
  });
  it("BC-5 closing the anchored tab re-anchors to the page on screen", () => {
    const w = run(world(), keep, agentOpens("three"), { type: "close-tab", tabId: "t-two" });
    expect(at(w)).toMatchObject({ kind: "current", targetLabel: "browser-t-three" });
  });
  it("BC-5 a cited source opens beside the conversation; an open one is selected", () => {
    let w = run(world(), keep, { type: "open-source", tab: tab("src"), existing: false });
    expect(at(w)).toMatchObject({ browseId: "chat", targetLabel: "browser-t-src" });
    w = run(w, { type: "open-source", tab: tab("one"), existing: true });
    expect(at(w)).toMatchObject({ kind: "current", targetLabel: "browser-t-one" });
  });
});

describe("explicit destinations", () => {
  it("BC-7 BC-45 knows the workspace a chat is on, and which chats an event let go of", () => {
    const w = world({ current: { regular: "chat", m1: "missions" }, kept: { one: "own" } });
    expect([chatHome(w, "missions"), chatHome(w, "chat"), chatHome(w, "own")]).toEqual(["m1", undefined, undefined]);
    const after = (...events: ChatEvent[]) => letGo(w, run(w, ...events));
    expect(after(open("listed"))).toEqual(["chat"]);
    expect(after(select("one"), open("listed"))).toEqual(["own"]);
    expect(after(select("one"), keep)).toEqual(["chat"]);
    // Going to one that is kept, or keeping the one on screen, lets go of none.
    expect(after(open("own"))).toEqual([]);
    expect(after(select("two"), keep)).toEqual([]);
  });
  it("BC-6 plan Search and Agent Websearch start a new chat, which then follows; View result returns to it", () => {
    let w = run(world(), { type: "plan-search-opened", tab: tab("search") });
    expect(at(w)).toMatchObject({ kind: "current", browseId: "search", targetLabel: "browser-t-search" });
    w = run(w, select("one"));
    expect(thread(w)).toBe("search");
    // A quiet reopen brings only the page.
    w = run(w, open("chat"), select("search"));
    expect(at(w)).toMatchObject({ browseId: "chat", targetLabel: "browser-t-search" });
    w = run(w, select("one"), { type: "open-conversation", browseId: "search" });
    expect(at(w)).toMatchObject({ browseId: "search", targetLabel: "browser-t-search" });
  });
  it("BC-7 a conversation link returns to that exact chat, its tab open or not", () => {
    let w = run(world(), { type: "open-conversation", browseId: "one" });
    expect(at(w)).toMatchObject({ browseId: "one", targetLabel: "browser-t-one" });
    w = run(w, { type: "open-conversation", browseId: "closed-tab" });
    expect(at(w)).toMatchObject({ browseId: "closed-tab", targetLabel: "browser-t-one" });
    w = run(world({ kept: { one: "own" } }), { type: "open-conversation", browseId: "own" });
    expect(at(w)).toMatchObject({ kind: "kept", browseId: "own", targetLabel: "browser-t-one" });
  });
});

describe("workspaces", () => {
  const mosaic: ChatEvent = { type: "workspace-swapped", workspace: "mosaic:grid", tabs: [tab("cell")], activeId: "t-cell" };
  it("BC-4 a mission started from regular takes the current chat with its tabs; regular starts fresh", () => {
    let w = run(world(), { type: "mission-started-from-regular", missionId: "m1" });
    expect([w.workspace, thread(w)]).toEqual(["m1", "chat"]);
    w = run(w, { type: "workspace-swapped", workspace: "regular", tabs: [tab("one")], activeId: "t-one" });
    expect(thread(w)).toMatch(/^new-/);
  });
  it("BC-4 one current chat per workspace, mosaics included", () => {
    let w = run(world(), mosaic);
    expect(thread(w)).toBe("cell");
    w = run(w, { type: "workspace-swapped", workspace: "regular", tabs: [tab("one")], activeId: "t-one" });
    expect(thread(w)).toBe("chat");
  });
  it("BC-4 a deleted mission's or mosaic's current chat is forgotten once its list has loaded", () => {
    const w = world({ current: { regular: "chat", m1: "s1", gone: "s2", "mosaic:grid": "s3", "mosaic:old": "s4" } });
    // Unknown yet: nothing goes, and the slice is the same object.
    expect(run(w, { type: "workspaces-listed", missions: null, mosaics: null }).current).toBe(w.current);
    const listed = run(w, { type: "workspaces-listed", missions: ["m1"], mosaics: ["mosaic:grid"] });
    expect(listed.current).toEqual({ regular: "chat", m1: "s1", "mosaic:grid": "s3" });
    // The workspace on screen keeps its own, listed or not.
    const here = run({ ...w, workspace: "gone" }, { type: "workspaces-listed", missions: [], mosaics: null });
    expect(Object.keys(here.current).sort()).toEqual(["gone", "mosaic:grid", "mosaic:old", "regular"]);
  });
  it("BC-8 a workspace swap lands on its current chat, or the one kept on the tab in view", () => {
    expect(at(run(world({ kept: { cell: "own" } }), mosaic))).toMatchObject({ kind: "kept", browseId: "own" });
    expect(at(run(world({ current: { regular: "chat", "mosaic:grid": "theirs" } }), mosaic))).toMatchObject({ kind: "current", browseId: "theirs" });
  });
});

describe("identity and the dock", () => {
  it("BC-1 numbers are positional; a kept chat rides the durable browseId through a reorder", () => {
    let w = run(world(), select("one"), keep);
    expect(at(w)).toMatchObject({ browseId: "chat", targetNumber: 1 });
    w = run(w, { type: "reorder-tabs", order: ["t-two", "t-one"] });
    expect(at(w)).toMatchObject({ kind: "kept", browseId: "chat", targetNumber: 2, targetLabel: "browser-t-one" });
    // An order that names one tab twice would drop the other; it is ignored.
    expect(run(w, { type: "reorder-tabs", order: ["t-one", "t-one"] }).tabs).toEqual(w.tabs);
  });
  it("BC-10 the dock advertises the resolved chat and the page it is about", () => {
    expect(dockDescriptor(world())).toEqual({ browseId: "chat", title: "two.test" });
    expect(dockDescriptor(run(world({ kept: { one: "own" } }), select("one")))).toEqual({ browseId: "own", title: "one.test" });
  });
  it("BC-15 an inspected element anchors the chat to its tab", () => {
    expect(at(run(world(), { type: "inspect", tabId: "t-one" }))).toMatchObject({ browseId: "chat", targetLabel: "browser-t-one" });
  });
  it("BC-33 only a gesture aimed at the composer may take focus", () => {
    const events: ChatEvent[] = [select("one"), keep, fresh, open("old"), agentOpens("x"), { type: "agent-focus-tab", tabId: "t-one" }, { type: "workspace-swapped", workspace: "regular", tabs: [], activeId: "" }];
    expect(events.filter(eventTakesFocus)).toEqual([]);
    expect(eventTakesFocus({ type: "inspect", tabId: "t-one" })).toBe(true);
  });
});
