import { act, StrictMode, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ mission: {} as Record<string, unknown>, chatRenders: [] as string[], invoke: vi.fn(), load: vi.fn(), save: vi.fn(), revision: vi.fn(), raceLabel: "", windowFullscreen: false, setFullscreen: vi.fn(), resized: null as (() => void) | null, listeners: new Map<string, (event: { payload: unknown }) => void>(), views: new Map<string, { label: string; log: string[]; visible: boolean; position?: { x: number; y: number }; size?: { width: number; height: number } }>(), createGates: new Map<string, Promise<void>>(), showGates: new Map<string, Promise<void>>() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async (name, fn) => { mocks.listeners.set(name, fn); return () => { mocks.listeners.delete(name); }; }) }));
vi.mock("../lib/browserWorkspace", () => ({ loadBrowserWorkspace: mocks.load, saveBrowserWorkspace: mocks.save, noteWorkspaceRevision: mocks.revision }));
vi.mock("@tauri-apps/api/window", () => ({ Window: { getCurrent: () => ({ onResized: async (callback: () => void) => { mocks.resized = callback; return () => { mocks.resized = null; }; }, isFullscreen: async () => mocks.windowFullscreen, setFullscreen: mocks.setFullscreen }) } }));
vi.mock("@tauri-apps/api/webview", () => ({ Webview: class {
  static getCurrent() { return { setFocus: () => mocks.invoke("focus_main_webview") }; }
  log: string[] = [];
  visible = false;
  position?: { x: number; y: number };
  size?: { width: number; height: number };
  constructor(_window: unknown, public label: string) { mocks.views.set(label, this); if (mocks.raceLabel === label) { mocks.raceLabel = ""; throw new Error("Native manager already created this label"); } }
  static async getByLabel(label: string) { return mocks.views.get(label) ?? null; }
  static async getAll() { return [...mocks.views.values()]; }
  async once(name: string, fn: () => void) { if (name === "tauri://created") void (mocks.createGates.get(this.label) ?? Promise.resolve()).then(fn); }
  async setPosition(position: { x: number; y: number }) { this.position = position; this.log.push("position"); }
  async setSize(size: { width: number; height: number }) { this.size = size; this.log.push("size"); }
  async setFocus() { this.log.push("focus"); }
  async show() { this.log.push("show"); await mocks.showGates.get(this.label); this.visible = true; this.log.push("shown"); }
  async hide() { this.log.push("hide"); this.visible = false; }
} }));
vi.mock("../hooks/useMission", () => ({ useMission: () => ({ activeMissionId: null, activeMission: null, missions: [], missionsLoaded: true, findings: [], error: null, closeMission: () => {}, ...mocks.mission }) }));
// Memoized, as the real one is, so a render here is a change of props.
vi.mock("./BrowserChat", async () => ({ BrowserChat: (await import("react")).memo((props: { conversation: { kind: string; browseId: string; targetLabel: string }; onNewChat?: () => void; onOpenChat?: (browseId: string) => void; onToggleKept?: () => void; repo?: { path: string | null }; onRepo?: (path: string | null) => void; onRepoSettled?: (browseId: string, path: string | null) => void; onOpenLink?: (url: string) => void; onAddToMission?: (body: string, targetBrowseId?: string | null) => unknown; seed?: { text: string; source: { kind: string } }; pageActions?: ReadonlyMap<string, { kind: string; tab: number | null }>; onPickElement?: () => void; taskList?: { onOpen: () => void }; mission?: { title: string; onSynthesize: () => void } | null }) => {
  mocks.chatRenders.push(`${props.conversation.kind}:${props.conversation.browseId}`);
  const action = props.pageActions?.get(props.conversation.targetLabel);
  return <div data-conversation={props.conversation.browseId} data-label={props.conversation.targetLabel} data-seed={props.seed?.text} data-seed-source={props.seed?.source.kind}
    data-page-action={action ? `${action.kind}:${action.tab}` : undefined} data-mission={props.mission?.title} data-can-pick={props.onPickElement ? "yes" : "no"} data-repo={props.repo ? props.repo.path ?? "No repo" : "reading"}><button onClick={props.onNewChat}>New chat</button><button onClick={props.onToggleKept}>Keep</button>
    <button onClick={() => props.onOpenChat?.(document.body.dataset.chat!)}>Open chat</button><button onClick={() => props.onRepo?.(document.body.dataset.repo || null)}>Pick repo</button><button onClick={() => props.onRepoSettled?.(props.conversation.browseId, props.repo!.path)}>First message</button>
    <button onClick={() => props.onOpenLink?.(document.body.dataset.link!)}>Reply link</button><button onClick={() => void props.onAddToMission?.("A finding")}>Pin reply</button>
    <button onClick={() => void props.onAddToMission?.("An older finding", document.body.dataset.pinTarget)}>Pin older reply</button>
    <button onClick={props.taskList?.onOpen}>Open task list</button><button onClick={props.mission?.onSynthesize}>Synthesize</button></div>;
}) }));
import { BrowserPane } from "./BrowserPane";
import { readSharedDraft, writeSharedDraft } from "../hooks/useSharedDraft";
import { Webview as MockWebview } from "@tauri-apps/api/webview";
import { __resetResizeSession, beginResizeSession, endResizeSession } from "../lib/resizeSession";
import { PANE_PRESS_EVENT, RELEASE_EVENT } from "../lib/pressRelease";
import { createWorkbenchStore } from "../workbench/store";
import { emptyWorkbench } from "../workbench/model";
import { reduce } from "../workbench/reducer";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, dock: HTMLDivElement, root: Root;
const pendingGates: (() => void)[] = [];
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  pendingGates.push(resolve);
  return { promise, resolve };
}
const tabs = ["one", "two"].map((browseId) => ({ id: `t-${browseId}`, browseId, title: browseId, url: `https://${browseId}.test` }));
const settle = async () => { await act(async () => { await new Promise((resolve) => setTimeout(resolve, 160)); }); };
const event = async (name: string, payload: unknown) => { await act(async () => { mocks.listeners.get(name)?.({ payload }); }); await settle(); };
beforeEach(() => {
  localStorage.clear(); mocks.listeners.clear(); mocks.views.clear(); mocks.createGates.clear(); mocks.showGates.clear(); mocks.raceLabel = ""; mocks.mission = {}; mocks.chatRenders = [];
  mocks.windowFullscreen = false; mocks.resized = null;
  mocks.setFullscreen.mockReset().mockImplementation(async (value: boolean) => { mocks.windowFullscreen = value; mocks.resized?.(); });
  mocks.invoke.mockReset(); mocks.load.mockReset(); mocks.save.mockReset(); mocks.revision.mockReset();
  mocks.invoke.mockImplementation(async (command, args) => {
    // Tabs are built natively now; the mocked view stands in for the result.
    if (command === "browser_create_tab") { if (mocks.views.has(args.label)) return null; const view = new (MockWebview as unknown as new (window: unknown, label: string) => { label: string })(null, args.label); await (mocks.createGates.get(view.label) ?? Promise.resolve()); return null; }
    if (command === "browser_close") { const view = mocks.views.get(args.label); if (view) { view.visible = false; view.log.push("close"); mocks.views.delete(args.label); } }
    if (command === "browser_eval_result") return JSON.stringify({ ready: "complete", children: 2 });
    if (["shots_list", "mission_list"].includes(command)) return [];
    if (command === "browser_home_feed") return { recent: [], frequent: [], tasks: [], missions: [] };
    return command === "get_browse_thread" ? [] : null;
  });
  mocks.load.mockResolvedValue({ tabs, revision: 1, layout: { preset: "compare", tiles: ["one", "two"], horizontal: .5, vertical: .5, focused: "two", maximized: null } });
  mocks.save.mockResolvedValue(undefined);
  localStorage.setItem("redline.browser.tabs", JSON.stringify(tabs));
  localStorage.setItem("redline.browser.activeId", "t-one");
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ x: 10, y: 80, left: 10, top: 80, right: 1210, bottom: 880, width: 1200, height: 800, toJSON: () => ({}) });
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockImplementation(function (this: HTMLElement) { return [this.getBoundingClientRect()] as unknown as DOMRectList; });
  vi.stubGlobal("ResizeObserver", class { constructor(private callback: () => void) {} observe() { this.callback(); } disconnect() {} });
  host = document.createElement("div"); dock = document.createElement("div"); document.body.append(host, dock); root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount()); host.remove(); dock.remove();
  pendingGates.splice(0).forEach((resolve) => resolve());
  await new Promise((resolve) => setTimeout(resolve, 170));
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});
async function mount(props: Partial<ComponentProps<typeof BrowserPane>> = {}) {
  await act(async () => root.render(<BrowserPane onClose={() => {}} dockSlot={dock} dockPill="page" {...props}/>));
  await settle();
}
const CURRENT_KEY = "redline.browser.currentChats";
/** What regular browsing's current chat was when the app last closed. */
const onChat = (id: string) => localStorage.setItem(CURRENT_KEY, JSON.stringify({ regular: id }));
const repo = () => dock.querySelector("[data-repo]")!.getAttribute("data-repo");
const conversation = () => dock.querySelector("[data-conversation]")!.getAttribute("data-conversation");
const currentChat = () => JSON.parse(localStorage.getItem(CURRENT_KEY)!).regular as string;
const clickTab = (id: string) => act(async () => host.querySelector<HTMLElement>(`[data-tab-id="t-${id}"]`)!.click());
const clickDock = (label: string) => act(async () => [...dock.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === label)!.click());

// Only the button: ⌘T is the workbench's door tab now (a native menu item),
// so no page posts a "new-tab" shortcut any more.
it("opens the new-tab home without a native webview via the button", async () => {
  await mount();
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="New tab"]')!.click());
  await settle();
  const tab = host.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')!;
  expect(tab.querySelector(".rb-tab-title")!.textContent).toBe("New tab");
  expect(mocks.views.has(`browser-${tab.dataset.tabId}`)).toBe(false);
  // The new tab's omnibox takes the caret, so ⌥⏎ Agent search is a key away.
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Address, or something to find");
});

it("ignores an older URL poll after a page event provides a newer URL and title", async () => {
  const intervals = vi.spyOn(window, "setInterval");
  await mount();
  const tick = intervals.mock.calls.find(([, delay]) => delay === 5000)![0] as () => Promise<void>;
  let finish!: (url: string) => void;
  const original = mocks.invoke.getMockImplementation()!;
  mocks.invoke.mockImplementation((command, args) => command === "browser_url"
    ? new Promise<string>((resolve) => { finish = resolve; }) : original(command, args));
  let pending!: Promise<void>;
  act(() => { pending = tick(); });
  await event("browser-page-event", { label: "browser-t-two", kind: "state", url: "https://two.test/latest", title: "Latest page" });
  await act(async () => { finish("https://two.test/"); await pending; });
  expect(host.querySelector('[data-tab-id="t-two"] .rb-tab-title')?.textContent).toBe("Latest page");
  expect(host.querySelector<HTMLInputElement>('[aria-label="Address or search"]')!.value).toBe("https://two.test/latest");
});

it("keeps a closed dock closed across remounts", async () => {
  const onOpenDockPill = vi.fn();
  await mount({ dockPill: null, onOpenDockPill });
  await act(async () => root.render(null));
  await mount({ dockPill: null, onOpenDockPill });
  expect(onOpenDockPill).not.toHaveBeenCalled();
});

it("gives native Edit commands back to the address input and reselects on Cmd+L", async () => {
  await mount();
  const input = host.querySelector<HTMLInputElement>('[aria-label="Address or search"]')!;
  await act(async () => input.focus());
  expect(mocks.invoke).toHaveBeenCalledWith("focus_main_webview");
  expect(input.selectionEnd).toBe(input.value.length);
  input.setSelectionRange(3, 3); mocks.invoke.mockClear();
  await act(async () => input.dispatchEvent(new KeyboardEvent("keydown", { key: "l", metaKey: true, bubbles: true, cancelable: true })));
  await settle();
  expect(mocks.invoke).toHaveBeenCalledWith("focus_main_webview");
  expect([input.selectionStart, input.selectionEnd]).toEqual([0, input.value.length]);
});

it.each([0, 1])("commits an adjacent drag from slot %i to the previewed slot", async (from) => {
  await mount();
  const nodes = [...host.querySelectorAll<HTMLElement>("[data-tab-id]")], strip = nodes[0].parentElement!;
  nodes.forEach((node, index) => {
    node.getBoundingClientRect = () => ({ top: index * 100, bottom: (index + 1) * 100, height: 100, left: 0, right: 30, width: 30 }) as DOMRect;
    node.setPointerCapture = vi.fn(); node.releasePointerCapture = vi.fn(); node.hasPointerCapture = () => true;
  });
  strip.getBoundingClientRect = () => ({ left: 0, right: 30, width: 30, top: 0, bottom: 200, height: 200 }) as DOMRect;
  const pointer = (type: string, x: number) => Object.assign(new MouseEvent(type, { clientX: 12, clientY: x, button: 0, bubbles: true, cancelable: true }), { pointerId: 1 });
  const start = from * 100 + 50, end = start + (from === 0 ? 58 : -58);
  await act(async () => nodes[from].dispatchEvent(pointer("pointerdown", start)));
  await act(async () => window.dispatchEvent(pointer("pointermove", end)));
  expect([...host.querySelectorAll<HTMLElement>("[data-tab-id]")].map(node => node.dataset.tabId)).toEqual(["t-one", "t-two"]);
  await act(async () => window.dispatchEvent(pointer("pointerup", end)));
  expect([...host.querySelectorAll<HTMLElement>("[data-tab-id]")].map(node => node.dataset.tabId)).toEqual(["t-two", "t-one"]);
});

it("restores saved focus and sizes newly created native tiles before their first show", async () => {
  await mount();
  expect((host.querySelector('[aria-label="Address or search"]') as HTMLInputElement).value).toBe("https://two.test");
  for (const label of ["browser-t-one", "browser-t-two"]) {
    const log = mocks.views.get(label)!.log;
    expect(log).toContain("show");
    expect(log.indexOf("position")).toBeLessThan(log.indexOf("show"));
    expect(log.indexOf("size")).toBeLessThan(log.indexOf("show"));
  }
  expect(mocks.invoke).toHaveBeenCalledWith("browser_protect_tabs", { labels: ["browser-t-one", "browser-t-two"] });
});

it("adopts a page created concurrently by the native manager instead of retrying duplicate IDs", async () => {
  mocks.raceLabel = "browser-t-two";
  await mount();
  expect(mocks.views.get("browser-t-two")?.log).toContain("show");
  expect(mocks.invoke).toHaveBeenCalledWith("browser_create_tab", expect.objectContaining({ label: "browser-t-two", selectionActions: true, zoom: 1, website: "default" }));
});

it("adopts background mission tabs without stealing focus and ignores foreign workspace events", async () => {
  await mount();
  await event("browser-workspace-tab-added", { workspaceId: "other-mission", revision: 9, tab: { browseId: "foreign", url: "https://foreign.test" } });
  expect(host.querySelector('[data-tab-id="t-foreign"]')).toBeNull();
  await event("browser-workspace-tab-added", { workspaceId: "regular", revision: 2, tab: { browseId: "three", id: "legacy-id", url: "https://three.test" } });
  expect(host.querySelector('[data-tab-id="t-three"]')).not.toBeNull();
  expect((host.querySelector('[aria-label="Address or search"]') as HTMLInputElement).value).toBe("https://two.test");
  expect(mocks.revision).toHaveBeenCalledWith("regular", 2);
  await event("browser-page-event", { label: "browser-t-foreign", kind: "shortcut", value: "next-page" });
  expect((host.querySelector('[aria-label="Address or search"]') as HTMLInputElement).value).toBe("https://two.test");
  await event("browser-page-event", { label: "browser-t-two", kind: "shortcut", value: "next-page" });
  expect((host.querySelector('[aria-label="Address or search"]') as HTMLInputElement).value).toBe("https://three.test");
});

describe("one chat follows the user from tab to tab", () => {
  it("keeps one chat on screen from tab to tab, and moves the page under it", async () => {
    onChat("following"); await mount();
    for (const id of ["one", "two"]) {
      await clickTab(id);
      expect(conversation()).toBe("following");
      expect(dock.querySelector("[data-label]")!.getAttribute("data-label")).toBe(`browser-t-${id}`);
    }
    await event("browse-open-tab", { url: "https://three.test" });
    expect(host.querySelector<HTMLInputElement>('[aria-label="Address or search"]')!.value).toBe("https://three.test");
    expect(conversation()).toBe("following");
  });

  it("starts, after the update, on the chat of the tab in view and not on the old linked one", async () => {
    localStorage.setItem("redline.browser.linkedMode", "true");
    localStorage.setItem("redline.browser.followByWorkspace", JSON.stringify({ regular: "linked" }));
    await mount();
    expect(conversation()).toBe("two");
    await clickTab("one"); expect(conversation()).toBe("two");
    for (const key of ["linkedMode", "followByWorkspace"]) expect(localStorage.getItem(`redline.browser.${key}`)).toBeNull();
  });

  it("keeps a chat on its tab, and a new one follows", async () => {
    await mount();
    await clickDock("Keep");
    expect(conversation()).toBe("two");
    await clickTab("one");
    const following = conversation()!;
    expect(following).toBe(currentChat());
    expect(following).not.toBe("two");
    await clickTab("two"); expect(conversation()).toBe("two");
    // It survives a relaunch, and let go of, it is the one that follows.
    await act(async () => root.render(null)); await mount();
    expect(conversation()).toBe("two");
    await clickDock("Keep");
    await clickTab("one"); expect(conversation()).toBe("two");
  });

  it("shows a new chat from its first render, and the Chats list brings the old one back", async () => {
    await mount();
    mocks.chatRenders = [];
    await clickDock("New chat");
    const fresh = currentChat();
    expect(conversation()).toBe(fresh);
    expect(new Set(mocks.chatRenders)).toEqual(new Set([`current:${fresh}`]));
    document.body.dataset.chat = "two";
    await clickDock("Open chat"); expect(conversation()).toBe("two");
    // One kept on another tab brings its tab forward.
    await clickTab("one"); await clickDock("Keep"); await clickTab("two");
    expect(conversation()).not.toBe("two");
    await clickDock("Open chat"); expect(conversation()).toBe("two");
    expect(host.querySelector('[role="tab"][aria-selected="true"]')!.getAttribute("data-tab-id")).toBe("t-one");
    delete document.body.dataset.chat;
  });

  it("returns to the exact chat a conversation link names, its tab open or not", async () => {
    const open = (conversationId: string) => act(async () => { window.dispatchEvent(new CustomEvent("redline-open-conversation", { detail: { conversationKind: "browse", conversationId } })); });
    onChat("following"); await mount();
    await open("one"); expect(conversation()).toBe("one");
    expect(host.querySelector('[role="tab"][aria-selected="true"]')!.getAttribute("data-tab-id")).toBe("t-one");
    await open("following"); expect(conversation()).toBe("following");
    await open("closed"); expect(conversation()).toBe("closed");
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it("advertises the chat and the page it is about to the dock while another panel is showing", async () => {
    onChat("following");
    const onDockState = vi.fn();
    await mount({ dockPill: "cart", onDockState });
    expect(onDockState).toHaveBeenLastCalledWith(expect.objectContaining({ browseId: "following", title: "two" }));
  });

  it("forgets the current chat of a mission that no longer exists, and keeps a mosaic's until their list says", async () => {
    mocks.mission = { missions: [{ missionId: "m-live", title: "Live" }] };
    localStorage.setItem(CURRENT_KEY, JSON.stringify({ regular: "following", "m-live": "a", "m-gone": "b", "mosaic:grid": "c" }));
    await mount();
    expect(conversation()).toBe("following");
    expect(JSON.parse(localStorage.getItem(CURRENT_KEY)!)).toEqual({ regular: "following", "m-live": "a", "mosaic:grid": "c" });
  });

  it("opens a link from a reply beside the conversation, and selects a page that is already open", async () => {
    await mount();
    document.body.dataset.link = "https://three.test/";
    await clickDock("Reply link");
    expect(host.querySelector<HTMLInputElement>('[aria-label="Address or search"]')!.value).toBe("https://three.test/");
    expect(conversation()).toBe("two");
    expect(dock.querySelector("[data-label]")!.getAttribute("data-label")).not.toBe("browser-t-two");
    document.body.dataset.link = "https://one.test";
    await clickDock("Reply link");
    expect(conversation()).toBe("two");
    expect(dock.querySelector("[data-label]")!.getAttribute("data-label")).toBe("browser-t-one");
    expect(host.querySelectorAll('[role="tab"]')).toHaveLength(3);
    delete document.body.dataset.link;
  });

  it("pins a reply to the page it was about, not the tab the conversation is anchored to", async () => {
    const addFinding = vi.fn(async () => true);
    mocks.mission = { activeMission: { missionId: "m1", title: "Rate limits" }, addFinding };
    await mount();
    await event("browse-open-tab", { url: "https://three.test/" });
    expect(conversation()).toBe("two");
    await clickDock("Pin reply");
    const opened = dock.querySelector("[data-label]")!.getAttribute("data-label")!.replace("browser-t-", "");
    expect(addFinding).toHaveBeenCalledWith({ body: "A finding", browseId: opened, sourceUrl: "https://three.test/", sourceTitle: "three.test" });
  });

  it("pins an older reply to the page its turn targeted, not the tab on screen now", async () => {
    const addFinding = vi.fn(async () => true);
    mocks.mission = { activeMission: { missionId: "m1", title: "Rate limits" }, addFinding };
    await mount();
    await clickTab("two");
    expect(dock.querySelector("[data-label]")!.getAttribute("data-label")).toBe("browser-t-two");
    // The reply was written about tab one, before the switch.
    document.body.dataset.pinTarget = "one";
    await clickDock("Pin older reply");
    expect(addFinding).toHaveBeenLastCalledWith({ body: "An older finding", browseId: "one", sourceUrl: "https://one.test", sourceTitle: "one" });
    // A tab since closed is still the page it was about, by its thread key.
    document.body.dataset.pinTarget = "gone";
    await clickDock("Pin older reply");
    expect(addFinding).toHaveBeenLastCalledWith({ body: "An older finding", browseId: "gone", sourceUrl: null, sourceTitle: null });
    delete document.body.dataset.pinTarget;
  });
});

describe("a chat another workspace is on", () => {
  const inMission = async () => {
    localStorage.setItem(CURRENT_KEY, JSON.stringify({ regular: "plans", m1: "missions" }));
    const m1 = { missionId: "m1", title: "Rate limits", goal: "Compare token buckets" };
    mocks.mission = { activeMissionId: "m1", activeMission: m1, missions: [m1], resumeMission: () => {}, setMissionTabs: async () => {}, getMissionTabs: async () => [], closeMission: () => { mocks.mission = { missions: [m1] }; } };
    const base = mocks.load.getMockImplementation()!;
    mocks.load.mockImplementation(async (id: string) => id === "m1" ? { ...await base(id), tabs: [{ id: "t-goal", browseId: "goal", title: "goal", url: "https://goal.test" }] } : base(id));
    await mount();
    expect(conversation()).toBe("missions");
  };
  const tabIds = () => [...host.querySelectorAll<HTMLElement>("[data-tab-id]")].map((tab) => tab.dataset.tabId);

  it("View result goes to it there, never to the mission's own", async () => {
    await inMission();
    const onOpenRequestConsumed = vi.fn();
    await mount({ onOpenRequestConsumed, openRequest: { url: "https://result.test", nonce: 1, focusBrowseId: "plans" } });
    await settle();
    expect(conversation()).toBe("plans");
    // The mission is saved as it was, and the page opened where the chat is.
    expect(mocks.save).toHaveBeenCalledWith("m1", expect.objectContaining({ tabs: [expect.objectContaining({ browseId: "goal" })] }));
    expect(tabIds()).toHaveLength(3);
    expect(tabIds()).not.toContain("t-goal");
    expect(onOpenRequestConsumed).toHaveBeenCalledTimes(1);
    expect(JSON.parse(localStorage.getItem(CURRENT_KEY)!)).toEqual({ regular: "plans", m1: "missions" });
  });

  it("a conversation link does too", async () => {
    await inMission();
    await act(async () => { window.dispatchEvent(new CustomEvent("redline-open-conversation", { detail: { conversationKind: "browse", conversationId: "plans" } })); });
    await settle();
    expect(conversation()).toBe("plans");
    expect(tabIds()).toEqual(["t-one", "t-two"]);
  });

  it("says so and stays put when that workspace cannot open", async () => {
    await inMission();
    mocks.load.mockRejectedValue("disk gone");
    const onOpenRequestConsumed = vi.fn();
    await mount({ onOpenRequestConsumed, openRequest: { url: "https://result.test", nonce: 1, focusBrowseId: "plans" } });
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("disk gone");
    expect(tabIds()).toEqual(["t-goal"]);
    expect(onOpenRequestConsumed).toHaveBeenCalledWith(null);
  });
});

describe("what was typed into a chat nothing was said in", () => {
  const draft = (id: string, part = "Draft") => readSharedDraft(`rl.chat${part}.browse.${id}`);
  const type = (id: string, text: string, part = "Draft") => writeSharedDraft(`rl.chat${part}.browse.${id}`, text);
  const chip = (body: string) => ({ kind: "quote", label: body, body });

  it("goes to the chat that takes its place, whichever way it does", async () => {
    // Let go of a kept chat, and it is the one that follows.
    onChat("typed-1"); localStorage.setItem("redline.browser.keptChats", JSON.stringify({ two: "kept-1" }));
    await mount();
    expect(conversation()).toBe("kept-1");
    type("typed-1", "half a thought"); type("typed-1", JSON.stringify([chip("> a")]), "Chips");
    await clickDock("Keep"); await settle();
    expect(conversation()).toBe("kept-1");
    expect([draft("kept-1"), draft("typed-1")]).toEqual(["half a thought", ""]);
    expect(JSON.parse(draft("kept-1", "Chips"))).toEqual([chip("> a")]);
    // A plan's Search starts a new one.
    await mount({ openRequest: { url: "https://search.test/?q=b", nonce: 1, chat: { text: "Find b" } } });
    const searched = conversation()!;
    expect([draft(searched), draft("kept-1")]).toEqual(["half a thought", ""]);
    // One from the Chats list, with words of its own: both are kept.
    type("listed-1", "mine"); type("listed-1", JSON.stringify([chip("> b")]), "Chips");
    document.body.dataset.chat = "listed-1";
    await clickDock("Open chat"); await settle();
    delete document.body.dataset.chat;
    expect(draft("listed-1")).toBe("mine\n\nhalf a thought");
    expect(JSON.parse(draft("listed-1", "Chips"))).toEqual([chip("> b"), chip("> a")]);
  });

  it("takes its files into that chat's folder, which is all its agent may read", async () => {
    const base = mocks.invoke.getMockImplementation()!;
    mocks.invoke.mockImplementation(async (command: string, args: { text: string }) => command === "adopt_attachments" ? args.text.replace(/browse-typed-2/g, "browse-listed-2") : base(command, args));
    onChat("typed-2"); await mount();
    type("typed-2", "Look\n\nContext:\n- /data/attachments/browse-typed-2/notes.md");
    type("typed-2", JSON.stringify([{ kind: "image", label: "a.png", path: "/data/attachments/browse-typed-2/a.png", body: "x" }]), "Chips");
    document.body.dataset.chat = "listed-2";
    await clickDock("Open chat"); await settle();
    delete document.body.dataset.chat;
    expect(mocks.invoke).toHaveBeenCalledWith("adopt_attachments", expect.objectContaining({ owner: "browse-listed-2" }));
    expect(draft("listed-2")).toContain("/browse-listed-2/notes.md");
    expect(JSON.parse(draft("listed-2", "Chips"))[0].path).toBe("/data/attachments/browse-listed-2/a.png");
  });

  it("stays with one something was said in, and with one still on a tab", async () => {
    const base = mocks.invoke.getMockImplementation()!;
    mocks.invoke.mockImplementation(async (command: string, args: { browseId: string }) => command === "get_browse_thread" && args.browseId === "said-3" ? [{ id: "u1" }] : base(command, args));
    onChat("said-3"); await mount();
    type("said-3", "a follow-up");
    await clickDock("New chat"); await settle();
    const fresh = conversation()!;
    expect([draft("said-3"), draft(fresh)]).toEqual(["a follow-up", ""]);
    // Kept, it is on its tab: nothing took its place.
    type(fresh, "stays"); await clickDock("Keep"); await clickTab("one"); await settle();
    expect([draft(fresh), draft(conversation()!)]).toEqual(["stays", ""]);
  });
});

describe("each page chat keeps its repo", () => {
  /** `browse_thread_project` for the chats that keep one. */
  const saved = (repos: Record<string, { path: string | null }>) => {
    const base = mocks.invoke.getMockImplementation()!;
    mocks.invoke.mockImplementation(async (command: string, args: { browseId: string }) => command === "browse_thread_project" ? repos[args.browseId] ?? null : base(command, args));
  };
  const sets = () => mocks.invoke.mock.calls.filter(([command]) => command === "browse_thread_set_project").map(([, args]) => args);

  it("stays in its own repo on every tab, whatever session opened them, and says so to the app", async () => {
    onChat("following"); saved({ following: { path: "/w/atlas" } });
    const onPageContext = vi.fn();
    await mount({ projectDir: "/w/tray", onPageContext });
    for (const id of ["one", "two"]) { await clickTab(id); expect(repo()).toBe("/w/atlas"); }
    expect(onPageContext).toHaveBeenLastCalledWith(expect.objectContaining({ url: "https://two.test", saved: { path: "/w/atlas" } }));
    // Its own "No repo" is an answer too, not a gap for the tab to fill.
    document.body.dataset.repo = "";
    await clickDock("Pick repo");
    expect(repo()).toBe("No repo");
    expect(onPageContext).toHaveBeenLastCalledWith(expect.objectContaining({ saved: { path: null } }));
    expect(sets()).toEqual([{ browseId: "following", projectPath: null }]);
  });

  it("is in the tab's repo until its first message settles it", async () => {
    await mount({ projectDir: "/w/tray" });
    expect(repo()).toBe("/w/tray");
    await mount({ projectDir: "/w/atlas" });
    expect(repo()).toBe("/w/atlas");
    await clickDock("First message");
    await mount({ projectDir: "/w/tray" });
    expect(repo()).toBe("/w/atlas");
    // A new chat stays in it.
    await clickDock("New chat");
    expect(repo()).toBe("/w/atlas");
    expect(sets()).toEqual([{ browseId: currentChat(), projectPath: "/w/atlas" }]);
    // So does the one that follows once this one is kept.
    await clickDock("Keep"); await clickTab("one");
    expect(conversation()).toBe(currentChat());
    expect(repo()).toBe("/w/atlas");
  });

  it("takes the repo picked in the Files panel, where it has none", async () => {
    onChat("following"); saved({ following: { path: null } });
    await mount();
    await act(async () => { window.dispatchEvent(new CustomEvent("redline-page-repo", { detail: "/w/atlas" })); });
    expect(repo()).toBe("/w/atlas");
    expect(sets()).toEqual([{ browseId: "following", projectPath: "/w/atlas" }]);
  });

  it("puts the old repo back and says why when a move is refused", async () => {
    saved({ two: { path: "/w/atlas" } });
    const base = mocks.invoke.getMockImplementation()!;
    mocks.invoke.mockImplementation(async (command: string, args: unknown) => command === "browse_thread_set_project" ? Promise.reject("Wait for this reply to finish before changing the repo") : base(command, args));
    await mount();
    document.body.dataset.repo = "/w/tray";
    await clickDock("Pick repo"); await settle();
    delete document.body.dataset.repo;
    expect(repo()).toBe("/w/atlas");
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Wait for this reply to finish");
  });

  it("asks in its tab's repo when the one it was launched for is gone, and its question is never another chat's", async () => {
    const base = mocks.invoke.getMockImplementation()!;
    mocks.invoke.mockImplementation(async (command: string, args: unknown) => command === "browse_thread_set_project" ? Promise.reject("That folder isn't there any more: /w/gone. Pick another repo.") : base(command, args));
    await mount({ openRequest: { url: "https://search.test/?q=a", nonce: 4, chat: { text: "Find a" }, repo: "/w/gone" } });
    const launched = conversation()!;
    // The chip is back, and the question with it: a chat whose repo is being
    // read sends nothing.
    expect(repo()).toBe("No repo");
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("/w/gone");
    const seed = () => dock.querySelector("[data-conversation]")!.getAttribute("data-seed");
    expect(seed()).toBe("Find a");
    document.body.dataset.chat = "other";
    await clickDock("Open chat");
    expect(conversation()).toBe("other"); expect(seed()).toBeNull();
    document.body.dataset.chat = launched;
    await clickDock("Open chat");
    expect(conversation()).toBe(launched); expect(seed()).toBe("Find a");
    delete document.body.dataset.chat;
  });

  it("is in the repo it was launched for, in a new chat when the current one is in another", async () => {
    onChat("following"); saved({ following: { path: "/w/tray" } });
    await mount({ openRequest: { url: "https://docs.test", nonce: 1, repo: "/w/atlas" } });
    const launched = conversation()!;
    expect(launched).not.toBe("following");
    expect(repo()).toBe("/w/atlas");
    // Asked for again, it goes on.
    await mount({ openRequest: { url: "https://docs.test/more", nonce: 2, repo: "/w/atlas" } });
    expect(conversation()).toBe(launched);
    await clickTab("one"); expect(repo()).toBe("/w/atlas");
    // A search carries its repo to its own new chat, "No repo" included.
    await mount({ openRequest: { url: "https://search.test/?q=a", nonce: 3, chat: { text: "Find a" }, repo: null } });
    expect(conversation()).not.toBe(launched);
    expect(repo()).toBe("No repo");
  });
});

it("re-renders the memoized page chat only when what it is handed changes", async () => {
  mocks.mission = { activeMission: { missionId: "m1", title: "Rate limits", goal: "Compare token buckets" }, findings: [] };
  await mount();
  const target = dock.querySelector("[data-label]")!.getAttribute("data-label")!;
  const other = target === "browser-t-one" ? "browser-t-two" : "browser-t-one";
  mocks.chatRenders = [];
  // Another tab's title moves the pane, not the chat.
  await event("browser-page-event", { label: other, kind: "state", url: "https://elsewhere.test/", title: "Elsewhere" });
  expect(host.querySelector(`[data-tab-id="${other.replace("browser-", "")}"] .rb-tab-title`)?.textContent).toBe("Elsewhere");
  expect(mocks.chatRenders).toEqual([]);
  // The page the chat follows is the chat's business.
  await event("browser-page-event", { label: target, kind: "state", url: "https://retitled.test/", title: "Retitled" });
  expect(mocks.chatRenders.length).toBeGreaterThan(0);
});

describe("the agent acting on a page", () => {
  it("dots the tab and names the action in the chat while it runs, and clears the dot when the turn ends", async () => {
    await mount();
    const label = dock.querySelector("[data-label]")!.getAttribute("data-label")!;
    const tab = () => host.querySelector(`[data-tab-id="${label.replace("browser-", "")}"]`)!;
    await event("browser-action", { label, kind: "click", tab: 1, status: "running", turns: ["one"] });
    expect(tab().hasAttribute("data-agent-acting")).toBe(true);
    expect(tab().getAttribute("aria-label")).toContain("the agent is acting on this page");
    expect(dock.querySelector("[data-page-action]")?.getAttribute("data-page-action")).toBe("click:1");
    // Done: the chat's live line moves on, the dot stays until the turn ends.
    await event("browser-action", { label, kind: "click", tab: 1, status: "completed", turns: ["one"] });
    expect(dock.querySelector("[data-page-action]")).toBeNull();
    expect(tab().hasAttribute("data-agent-acting")).toBe(true);
    await event("browse-done", { browseId: "one" });
    expect(tab().hasAttribute("data-agent-acting")).toBe(false);
  });

  it("hands the page chat the Task list, the mission's goal card and the element picker", async () => {
    mocks.mission = { activeMission: { missionId: "m1", title: "Rate limits", goal: "Compare token buckets" }, findings: [] };
    const openDockPill = vi.fn();
    await mount({ onOpenDockPill: openDockPill });
    expect(dock.querySelector("[data-mission]")?.getAttribute("data-mission")).toBe("Rate limits");
    expect(dock.querySelector("[data-can-pick]")?.getAttribute("data-can-pick")).toBe("yes");
    await clickDock("Open task list");
    expect(openDockPill).toHaveBeenLastCalledWith("cart");
    // Synthesize is the mission's own turn: it opens the Mission panel.
    await clickDock("Synthesize");
    expect(openDockPill).toHaveBeenLastCalledWith("mission");
  });
});

describe("plan Search", () => {
  const url = "https://search.test/?q=token+bucket";
  const search = (nonce: number) => ({ url, nonce, chat: { text: "Research token buckets", autoSend: true } });
  const tabCount = () => host.querySelectorAll('[role="tab"]').length;
  it("opens a fresh tab with a new chat every time, which then follows", async () => {
    const onOpenRequestConsumed = vi.fn();
    await mount({ onOpenRequestConsumed });
    const before = conversation();
    await mount({ onOpenRequestConsumed, openRequest: search(1) });
    const first = onOpenRequestConsumed.mock.lastCall![0] as string;
    expect(first).not.toBe(before);
    expect(tabCount()).toBe(3);
    // The research turn is seeded into the new chat — the one the research
    // comment links to.
    expect(conversation()).toBe(first);
    expect(dock.querySelector(`[data-conversation="${first}"]`)!.getAttribute("data-seed")).toBe("Research token buckets");
    expect(dock.querySelector(`[data-conversation="${first}"]`)!.getAttribute("data-seed-source")).toBe("plan-search");
    await mount({ onOpenRequestConsumed, openRequest: search(2) });
    const second = onOpenRequestConsumed.mock.lastCall![0] as string;
    expect(second).not.toBe(first);
    expect(tabCount()).toBe(4);
    expect(conversation()).toBe(second);
    // "View result" brings the first search's chat back.
    await mount({ onOpenRequestConsumed, openRequest: { url, nonce: 3, focusBrowseId: first } });
    expect(conversation()).toBe(first);
    expect(tabCount()).toBe(4);
    // The Front Door's quiet reopen brings only the page.
    await mount({ onOpenRequestConsumed, openRequest: { url, nonce: 4, focusBrowseId: second, quiet: true } });
    expect(conversation()).toBe(first);
    expect(dock.querySelector("[data-label]")!.getAttribute("data-label")).toBe(`browser-t-${second}`);
    // One whose tab has closed still opens, on a fresh tab of its page.
    await mount({ onOpenRequestConsumed, openRequest: { url: "https://closed.test", nonce: 5, focusBrowseId: "closed" } });
    expect(conversation()).toBe("closed");
  });
  it("waits for the restored pages when the search is what first opens the browser", async () => {
    // The pane mounts with the request, and the saved workspace swaps in
    // after it — the search's tab must land in that set, not before it.
    onChat("following");
    const onOpenRequestConsumed = vi.fn();
    await mount({ onOpenRequestConsumed, openRequest: search(1) });
    const browseId = onOpenRequestConsumed.mock.lastCall![0] as string;
    expect([...host.querySelectorAll('[role="tab"]')].map((tab) => tab.getAttribute("aria-label"))).toEqual(["one", "two", "search.test"]);
    expect(host.querySelector<HTMLInputElement>('[aria-label="Address or search"]')!.value).toBe(url);
    expect(conversation()).toBe(browseId);
    expect(dock.querySelector("[data-seed]")!.getAttribute("data-seed")).toBe("Research token buckets");
    expect(onOpenRequestConsumed).toHaveBeenCalledOnce();
  });
  it("still opens when last session's mission can't be restored because the list failed", async () => {
    // A mission was active last session and mission_list failed: the restore
    // falls back to regular browsing instead of holding the request for a Retry.
    const closeMission = vi.fn();
    mocks.mission = { activeMissionId: "m-last", activeMission: null, missionsLoaded: false, error: "Could not load research missions: database is locked", closeMission };
    const onOpenRequestConsumed = vi.fn();
    await mount({ onOpenRequestConsumed, openRequest: search(1) });
    expect(onOpenRequestConsumed).toHaveBeenCalledOnce();
    expect(closeMission).toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Could not load research missions");
    expect(conversation()).toBe(onOpenRequestConsumed.mock.lastCall![0]);
  });
});

it("forgets the retired per-tab chat key", async () => {
  localStorage.setItem("redline.browser.ownChatTabs", JSON.stringify({ regular: ["t-one"] }));
  await mount();
  expect(localStorage.getItem("redline.browser.ownChatTabs")).toBeNull();
});

it("shows the same native bounds again after an overlay hides both tiles", async () => {
  await mount();
  const views = [...mocks.views.values()];
  const firstShowCounts = views.map((view) => view.log.filter((entry) => entry === "show").length);
  await mount({ visible: false });
  expect(views.every((view) => !view.visible && view.log[view.log.length - 1] === "hide")).toBe(true);
  await mount({ visible: true });
  views.forEach((view, index) => {
    expect(view.visible).toBe(true);
    expect(view.log.filter((entry) => entry === "show").length).toBe(firstShowCounts[index] + 1);
    expect(view.log.slice(-4)).toEqual(["position", "size", "show", "shown"]);
  });
});

describe("video fullscreen", () => {
  const enter = () => event("browser-page-event", { label: "browser-t-two", kind: "state", url: "https://two.test", fullscreen: true });
  const escape = () => act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
  const screen = async () => { await act(async () => { (host.querySelector('[aria-label="Video fullscreen controls"] button') as HTMLButtonElement).click(); }); await settle(); };
  it("keeps the dock mounted, preserves a hidden session, and exits from the host header", async () => {
    await mount(); const chat = dock.querySelector("[data-conversation]");
    await enter(); expect(host.querySelector('[aria-label="Address or search"]')).toBeNull();
    expect(dock.querySelector("[data-conversation]")).toBe(chat);
    await mount({ visible: false }); await mount({ visible: true });
    expect(host.querySelector('[aria-label="Video fullscreen controls"]')).not.toBeNull();
    const composer = document.createElement("textarea"); dock.appendChild(composer);
    await act(async () => composer.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
    expect(host.querySelector('[aria-label="Video fullscreen controls"]')).not.toBeNull(); composer.remove();
    await escape(); await settle();
    expect(host.querySelector('[aria-label="Address or search"]')).not.toBeNull();
    expect(mocks.invoke).toHaveBeenCalledWith("browser_eval", { label: "browser-t-two", script: "window.__redline_fs_exit&&window.__redline_fs_exit()" });
    expect([...mocks.views.values()].every((view) => view.visible)).toBe(true);
  });
  it("covers the native window in stage two, demotes on window exit, and restores an owned window on Escape", async () => {
    await mount(); await enter(); await screen();
    expect(mocks.setFullscreen).toHaveBeenCalledWith(true);
    const view = mocks.views.get("browser-t-two")!;
    expect(view.position).toMatchObject({ x: 0, y: 0 });
    expect(view.size).toMatchObject({ width: innerWidth, height: innerHeight });
    expect(view.log).toContain("focus");
    await act(async () => { mocks.windowFullscreen = false; mocks.resized?.(); }); await settle();
    expect(host.querySelector('[aria-label="Video fullscreen controls"]')).not.toBeNull();
    await screen(); await escape(); await settle();
    expect(mocks.setFullscreen).toHaveBeenLastCalledWith(false);
    expect(host.querySelector('[aria-label="Address or search"]')).not.toBeNull();
  });
  it("leaves preexisting window fullscreen alone and exits on navigation or a surface switch", async () => {
    mocks.windowFullscreen = true;
    await mount(); await enter(); await screen(); await escape(); await settle();
    expect(mocks.setFullscreen).not.toHaveBeenCalled();
    await enter(); await event("browser-page-event", { label: "browser-t-two", kind: "state", url: "https://two.test/next", fullscreen: false });
    expect(host.querySelector('[aria-label="Address or search"]')).not.toBeNull();
    await event("browser-page-event", { label: "browser-t-two", kind: "state", url: "https://two.test/next", fullscreen: true });
    await mount({ surfaceActive: false }); await mount({ surfaceActive: true });
    expect(host.querySelector('[aria-label="Address or search"]')).not.toBeNull();
  });
});

it("ignores native and app keyboard shortcuts while another surface is active", async () => {
  await mount({ surfaceActive: false });
  const address = host.querySelector('[aria-label="Address or search"]') as HTMLInputElement;
  for (const value of ["next-page", "next-tab", "toggle-focus", "location"]) {
    await event("browser-page-event", { label: "browser-t-two", kind: "shortcut", value });
  }
  await event("browser-page-event", { label: "browser-t-one", kind: "focus" });
  await event("browser-page-event", { label: "browser-t-one", kind: "interaction" });
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "l", metaKey: true, bubbles: true }));
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "f", metaKey: true, shiftKey: true, bubbles: true }));
  });
  expect(address.value).toBe("https://two.test");
  expect(document.activeElement).not.toBe(address);
  expect(host.querySelectorAll('[role="tab"]')).toHaveLength(2);
  expect(host.textContent).not.toContain("Exit focus");
  expect([...mocks.views.values()].every((view) => !view.visible && !view.log.includes("show"))).toBe(true);
});

it("hands a page's ⌘⌥← / ⌘⌥→ to the workbench and closes the page in front on App's ⌘W relay", async () => {
  const cycled = vi.fn();
  window.addEventListener("redline:workbench-tab-cycle", cycled);
  try {
    await mount();
    // The workbench's tabs, not the browser's pages: the address stays put.
    await event("browser-page-event", { label: "browser-t-two", kind: "shortcut", value: "next-tab" });
    await event("browser-page-event", { label: "browser-t-two", kind: "shortcut", value: "previous-tab" });
    expect(cycled.mock.calls.map(([e]) => (e as CustomEvent).detail)).toEqual([1, -1]);
    expect((host.querySelector('[aria-label="Address or search"]') as HTMLInputElement).value).toBe("https://two.test");
    expect(host.querySelectorAll('[role="tab"]')).toHaveLength(2);
    // ⌘W is a native menu item App owns; it relays to the browser pane in
    // front as this window event, which closes the active page.
    await act(async () => { window.dispatchEvent(new Event("redline:browser-close-page")); });
    await settle();
    expect(host.querySelectorAll('[role="tab"]')).toHaveLength(1);
  } finally {
    window.removeEventListener("redline:workbench-tab-cycle", cycled);
  }
});

it("ignores App's ⌘W relay while another surface is in front", async () => {
  await mount({ surfaceActive: false });
  await act(async () => { window.dispatchEvent(new Event("redline:browser-close-page")); });
  await settle();
  expect(host.querySelectorAll('[role="tab"]')).toHaveLength(2);
});

it("tells the island about a press inside the visible page, never a scroll or a hidden page", async () => {
  const pressed = vi.fn();
  window.addEventListener("redline:page-press", pressed);
  try {
    await mount();
    await event("browser-page-event", { label: "browser-t-two", kind: "interaction", value: "wheel" });
    await event("browser-page-event", { label: "browser-t-two", kind: "interaction", value: "keydown" });
    expect(pressed).not.toHaveBeenCalled();
    await event("browser-page-event", { label: "browser-t-two", kind: "interaction", value: "pointerdown" });
    expect(pressed).toHaveBeenCalledOnce();
    await mount({ visible: false });
    await event("browser-page-event", { label: "browser-t-two", kind: "interaction", value: "pointerdown" });
    expect(pressed).toHaveBeenCalledOnce();
  } finally { window.removeEventListener("redline:page-press", pressed); }
});

// LAST2 walk: a click in a browser page did not focus its pane.
it("a press inside the visible page is raised as a pane press from the page's slot, bubbling to its pane", async () => {
  const pressed = vi.fn();
  document.addEventListener(PANE_PRESS_EVENT, pressed);
  try {
    await mount();
    await event("browser-page-event", { label: "browser-t-two", kind: "interaction", value: "wheel" });
    expect(pressed).not.toHaveBeenCalled();
    await event("browser-page-event", { label: "browser-t-two", kind: "interaction", value: "pointerdown" });
    expect(pressed).toHaveBeenCalledOnce();
    expect(host.contains(pressed.mock.calls[0][0].target as Node)).toBe(true);
  } finally { document.removeEventListener(PANE_PRESS_EVENT, pressed); }
});

// LAST2 walk: a drag let go over a page waited for an extra click.
it("a release the page heard is raised as the end of whatever press is in flight, and selects nothing", async () => {
  const released = vi.fn();
  window.addEventListener(RELEASE_EVENT, released);
  try {
    await mount();
    await event("browser-page-event", { label: "browser-t-two", kind: "interaction", value: "pointerup" });
    expect(released).toHaveBeenCalledOnce();
  } finally { window.removeEventListener(RELEASE_EVENT, released); }
});

it("finishes hiding a pending native show after the pane unmounts", async () => {
  const shown = deferred();
  mocks.showGates.set("browser-t-two", shown.promise);
  await mount();
  const view = mocks.views.get("browser-t-two")!;
  expect(view.log[view.log.length - 1]).toBe("show");
  await act(async () => root.render(null));
  await act(async () => { shown.resolve(); });
  await settle();
  expect(view.log.indexOf("shown")).toBeLessThan(view.log.lastIndexOf("hide"));
  expect(view.visible).toBe(false);
});

it("keeps native pages hidden when their creation callbacks arrive after unmount", async () => {
  const created = deferred();
  mocks.createGates.set("browser-t-one", created.promise);
  mocks.createGates.set("browser-t-two", created.promise);
  await mount();
  const views = [...mocks.views.values()];
  expect(views).toHaveLength(2);
  await act(async () => root.render(null));
  await act(async () => { created.resolve(); });
  await settle();
  views.forEach((view) => {
    expect(view.log).toContain("hide");
    expect(view.log).not.toContain("show");
    expect(view.visible).toBe(false);
  });
});

it("flushes pending layout state when the pane closes", async () => {
  await mount();
  await event("browser-page-event", { label: "browser-t-two", kind: "shortcut", value: "next-page" });
  await act(async () => root.render(null));
  expect(mocks.save).toHaveBeenLastCalledWith("regular", expect.objectContaining({ layout: expect.objectContaining({ focused: "one" }) }));
});

it("an inspector click immediately opens chat with the element attached", async () => {
  const onOpenDockPill = vi.fn();
  await mount({ onOpenDockPill });
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Page menu"]')!.click());
  await act(async () => [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === "Select an element to discuss")!.click());
  expect(host.textContent).toContain("Click an element · Esc to cancel");
  await event("browser-page-event", { label: "browser-t-two", kind: "inspect", value: { tag: "h1", accessibleName: "Heading" } });
  expect(onOpenDockPill).toHaveBeenLastCalledWith("page");
  expect(dock.querySelector("[data-seed]")?.getAttribute("data-seed")).toContain('"accessibleName": "Heading"');
  // A picked element waits for the user's question, with the caret placed.
  expect(dock.querySelector("[data-seed]")?.getAttribute("data-seed-source")).toBe("element");
  expect(host.textContent).not.toContain("Attach to chat");
});

it("reveals page chat before an element or text action seeds its composer", async () => {
  localStorage.setItem("redline.browser.selectedDiscussion", JSON.stringify({ regular: true }));
  onChat("following"); await mount();
  await event("browser-page-event", { label: "browser-t-two", kind: "selection", value: { id: 1, action: "ask", text: "Selected evidence", url: "https://two.test", title: "two" } });
  expect(dock.querySelector("[data-selected-discussion]")).toBeNull();
  const chat = dock.querySelector<HTMLElement>("[data-conversation]")!;
  expect(chat.parentElement!.style.display).not.toBe("none");
  expect(chat.getAttribute("data-conversation")).toBe("following");
});

describe("mosaics", () => {
  const cells = Array.from({ length: 9 }, (_, i) => ({ browseId: `news${i + 1}`, url: `https://news${i + 1}.test/`, label: `P${i + 1}` }));
  const mosaicBody = { name: "Stock News", grid: { rows: 3, cols: 3 }, cells, tabs: cells.map((cell) => ({ id: `t-${cell.browseId}`, browseId: cell.browseId, url: `${cell.url}yesterday` })), layout: { preset: "grid", grid: { rows: 3, cols: 3 }, tiles: cells.map((cell) => cell.browseId), maximized: "news2" }, revision: 3 };
  const mosaicLabels = cells.map((cell) => `browser-t-${cell.browseId}`);
  const liveMosaicViews = () => [...mocks.views.keys()].filter((label) => mosaicLabels.includes(label));
  beforeEach(() => {
    const regular = mocks.load.getMockImplementation();
    mocks.load.mockImplementation(async (id: string) => id === "mosaic:news" ? mosaicBody : regular?.(id));
    const base = mocks.invoke.getMockImplementation()!;
    mocks.invoke.mockImplementation(async (command: string, args: { label: string }) => command === "browser_workspace_list"
      ? [{ id: "mosaic:news", name: "Stock News", grid: { rows: 3, cols: 3 }, tabCount: 9, updatedAt: Date.now() }]
      : base(command, args));
  });
  async function openFromMenu() {
    await act(async () => (host.querySelector('[aria-label="Page menu"]') as HTMLButtonElement).click());
    await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((item) => item.textContent === "Mosaics…")!.click());
    await settle();
    await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((button) => button.textContent?.startsWith("Stock News"))!.click());
  }
  const stageSections = () => [...host.querySelectorAll("section")].map((section) => section.getAttribute("aria-label"));
  const followed = () => JSON.parse(localStorage.getItem(CURRENT_KEY)!) as Record<string, string>;
  async function openManager() {
    await act(async () => (host.querySelector('[aria-label="Page menu"]') as HTMLButtonElement).click());
    await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((item) => item.textContent === "Mosaics…")!.click());
    await settle();
  }

  it("forgets a deleted mosaic's current chat once the manager reads their list", async () => {
    localStorage.setItem(CURRENT_KEY, JSON.stringify({ regular: "kept", "mosaic:news": "news-chat", "mosaic:gone": "gone-chat" }));
    await mount();
    expect(followed()["mosaic:gone"]).toBe("gone-chat");
    await openManager();
    expect(followed()).toEqual({ regular: "kept", "mosaic:news": "news-chat" });
  });

  it("keeps every mosaic's current chat when their list fails to load", async () => {
    localStorage.setItem(CURRENT_KEY, JSON.stringify({ regular: "kept", "mosaic:news": "news-chat" }));
    const base = mocks.invoke.getMockImplementation()!;
    mocks.invoke.mockImplementation(async (command: string, args: { label: string }) => command === "browser_workspace_list" ? Promise.reject(new Error("offline")) : base(command, args));
    await mount();
    await openManager();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("could not be loaded");
    expect(followed()["mosaic:news"]).toBe("news-chat");
  });

  it("keeps a mosaic saved after its list loaded when the pane next renders", async () => {
    // What the pane saves is what it loads back.
    const saved = new Map<string, unknown>();
    mocks.save.mockImplementation(async (id: string, body: unknown) => { saved.set(id, body); });
    const regular = mocks.load.getMockImplementation()!;
    mocks.load.mockImplementation(async (id: string) => saved.get(id) ?? regular(id));
    await mount();
    await openManager();
    await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((button) => button.textContent === "Save these pages as a mosaic")!.click());
    const name = document.querySelector<HTMLInputElement>('[role="dialog"] input')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(name, "Morning");
      name.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((button) => button.textContent === "Save mosaic")!.click());
    for (let i = 0; i < 4; i++) await settle();
    const id = [...saved.keys()].find((key) => key.startsWith("mosaic:"))!;
    expect(followed()[id]).toBeTruthy();
    // Back to regular browsing; the list the manager read before the save
    // does not speak for the mosaic made since.
    await act(async () => (host.querySelector('[aria-label="Close Morning"]') as HTMLButtonElement).click());
    for (let i = 0; i < 2; i++) await settle();
    mocks.mission = { missions: [{ missionId: "m-new", title: "New" }] };
    await mount();
    expect(followed()[id]).toBeTruthy();
  });

  it("opens a saved 3×3 as nine live, sized tiles created in staggered batches, and closing restores the regular pages", async () => {
    await mount();
    const created = deferred();
    mosaicLabels.forEach((label) => mocks.createGates.set(label, created.promise));
    await openFromMenu();
    await settle();
    expect(mocks.save).toHaveBeenCalledWith("regular", expect.objectContaining({ tabs: expect.arrayContaining([expect.objectContaining({ browseId: "one" })]) }));
    expect(liveMosaicViews()).toHaveLength(3);
    await act(async () => { created.resolve(); });
    for (let i = 0; i < 4; i++) await settle();
    expect(liveMosaicViews()).toHaveLength(9);
    for (const label of mosaicLabels) {
      const log = mocks.views.get(label)!.log;
      expect(log).toContain("show");
      expect(log.indexOf("size")).toBeLessThan(log.indexOf("show"));
    }
    // Opening resets to the definition: all nine tiles, none maximized, at their saved titles.
    expect(stageSections()).toEqual(cells.map((cell, i) => `Page ${i + 1}: ${cell.label}`));
    expect(host.querySelector("[data-grid]")?.getAttribute("data-grid")).toBe("3x3");
    expect(mocks.invoke).toHaveBeenCalledWith("browser_protect_tabs", { labels: mosaicLabels });
    // A mosaic persists only to its own row — never the regular bucket, never as a mission.
    await event("browser-page-event", { label: "browser-t-news4", kind: "focus" });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 600)); });
    expect(JSON.parse(localStorage.getItem("redline.browser.tabs")!).map((tab: { browseId: string }) => tab.browseId)).toEqual(["one", "two"]);
    expect(localStorage.getItem("redline.browser.activeId")).not.toBe("t-news4");
    expect(mocks.save).toHaveBeenLastCalledWith("mosaic:news", expect.objectContaining({ layout: expect.objectContaining({ grid: { rows: 3, cols: 3 }, focused: "news4" }) }));

    await act(async () => (host.querySelector('[aria-label="Close Stock News"]') as HTMLButtonElement).click());
    await settle();
    expect(mocks.save).toHaveBeenCalledWith("mosaic:news", expect.objectContaining({ tabs: expect.any(Array) }));
    expect([...host.querySelectorAll('[role="tab"]')].map((tab) => tab.getAttribute("aria-label"))).toEqual(["one", "two"]);
    expect(host.querySelector('[aria-label="Close Stock News"]')).toBeNull();
    expect(JSON.parse(localStorage.getItem("redline.browser.tabs")!).map((tab: { browseId: string }) => tab.browseId)).toEqual(["one", "two"]);
  });

  it("maximizes a tile from its header and restores the grid on Escape", async () => {
    await mount();
    await openFromMenu();
    for (let i = 0; i < 4; i++) await settle();
    const header = host.querySelector('[aria-label="Page 5: P5"] > div') as HTMLElement;
    await act(async () => header.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
    expect(stageSections()).toEqual(["Page 1: P5"]);
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(stageSections()).toHaveLength(9);
    await act(async () => (host.querySelector('[aria-label="Page 2: P2"] > div') as HTMLElement).dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
    await event("browser-page-event", { label: "browser-t-news2", kind: "shortcut", value: "exit-focus" });
    expect(stageSections()).toHaveLength(9);
  });

  it("closes a mosaic's pages with it, except one an agent is acting on, and opens it again at the saved addresses", async () => {
    await mount();
    await openFromMenu();
    for (let i = 0; i < 4; i++) await settle();
    await event("browser-action", { label: "browser-t-news3", kind: "click", tab: 3, status: "running", turns: ["news3"] });
    mocks.invoke.mockClear();
    await act(async () => (host.querySelector('[aria-label="Close Stock News"]') as HTMLButtonElement).click());
    await settle();
    expect(liveMosaicViews()).toEqual(["browser-t-news3"]);
    expect(mocks.invoke).toHaveBeenCalledWith("browser_pause", { label: "browser-t-news3" });
    await openFromMenu();
    for (let i = 0; i < 4; i++) await settle();
    const created = () => mocks.invoke.mock.calls.filter(([command]) => command === "browser_create_tab").map(([, args]) => args.url);
    expect(created()).toEqual(expect.arrayContaining(cells.map((cell) => cell.url)));
    // Only the page that was still open has somewhere to go back from.
    expect(mocks.invoke.mock.calls.filter(([command]) => command === "browser_navigate").map(([, args]) => args.label)).toEqual(["browser-t-news3"]);
  });

  it("sends its pages back to their saved addresses when the open mosaic is opened again", async () => {
    await mount();
    await openFromMenu();
    for (let i = 0; i < 4; i++) await settle();
    expect(mocks.invoke.mock.calls.filter(([command]) => command === "browser_navigate")).toEqual([]);
    await openFromMenu();
    for (let i = 0; i < 4; i++) await settle();
    const navigations = mocks.invoke.mock.calls.filter(([command]) => command === "browser_navigate").map(([, args]) => args);
    expect(navigations).toHaveLength(9);
    expect(navigations).toEqual(expect.arrayContaining(cells.map((cell) => ({ label: `browser-t-${cell.browseId}`, url: cell.url }))));
  });

  it("opens the startup mosaic once per app session", async () => {
    vi.resetModules();
    const { BrowserPane: FreshPane } = await import("./BrowserPane");
    localStorage.setItem("redline.browser.startupMosaic", JSON.stringify("mosaic:news"));
    await act(async () => root.render(<FreshPane onClose={() => {}} dockSlot={dock} dockPill="page"/>));
    for (let i = 0; i < 4; i++) await settle();
    expect(host.querySelector('[aria-label="Close Stock News"]')).not.toBeNull();
    expect(mocks.load).toHaveBeenCalledWith("mosaic:news");
    await act(async () => root.render(null));
    mocks.load.mockClear();
    await act(async () => root.render(<FreshPane onClose={() => {}} dockSlot={dock} dockPill="page"/>));
    for (let i = 0; i < 2; i++) await settle();
    expect(mocks.load).not.toHaveBeenCalledWith("mosaic:news");
    expect(host.querySelector('[aria-label="Close Stock News"]')).toBeNull();
  });
});


it("moves native pages when the tab rail changes width after a StrictMode remount", async () => {
  // StrictMode's effect replay used to cancel the pending sync frame without
  // clearing its guard, so every later scheduleSync (rail width, resizes)
  // was dropped and the page stayed at the old rail's bounds. The rail
  // starts as the 40 px icon strip; showing titles widens it.
  await act(async () => root.render(<StrictMode><BrowserPane onClose={() => {}} dockSlot={dock} dockPill="page"/></StrictMode>));
  await settle();
  const view = mocks.views.get("browser-t-two")!;
  expect(view.position?.x).toBe(10);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ x: 182, y: 80, left: 182, top: 80, right: 1210, bottom: 880, width: 1028, height: 800, toJSON: () => ({}) });
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Show tab titles"]')!.click());
  await settle();
  expect(view.position?.x).toBe(182);
});

it("moves the tabs to the top and back without touching a page", async () => {
  await mount();
  const view = mocks.views.get("browser-t-two")!, stage = host.querySelector("[data-tile-index]"), created = () => mocks.invoke.mock.calls.filter(([command]) => /^browser_(create_tab|close)$/.test(command)).length, before = created();
  expect(host.querySelector(".rb-workspace")!.getAttribute("data-tabs")).toBe("left"); expect(host.querySelector(".rb-tab-rail")).not.toBeNull();
  const place = async (side: string) => {
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Page menu"]')!.click());
    await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[role="menu"] button')].find((button) => button.textContent!.startsWith("Browsing preferences"))!.click());
    await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[role="group"][aria-label="Tabs"] button')].find((button) => button.textContent === side)!.click());
    await act(async () => document.querySelector<HTMLButtonElement>(".rb-dialog-footer .rb-button-primary")!.click());
    await settle();
  };
  await place("Top");
  expect(host.querySelector(".rb-workspace")!.getAttribute("data-tabs")).toBe("top"); expect(host.querySelector(".rb-tab-rail")).toBeNull();
  expect(host.querySelector('.rb-tab-strip [role="tab"][aria-selected="true"]')!.getAttribute("data-tab-id")).toBe("t-two");
  expect(localStorage.getItem("redline.browser.tabsAt")).toBe('"top"');
  expect(mocks.views.get("browser-t-two")).toBe(view); expect(view.visible).toBe(true); expect(host.querySelector("[data-tile-index]")).toBe(stage); expect(created()).toBe(before);
  await place("Left"); expect(host.querySelector(".rb-tab-rail")).not.toBeNull(); expect(created()).toBe(before);
});

describe("native lifecycle recovery", () => {
  it("forgets a backend-suspended handle and recreates a visible page", async () => {
    await mount(); const old = mocks.views.get("browser-t-two"); mocks.views.delete("browser-t-two");
    await event("browser-tab-suspended", { label: "browser-t-two" });
    expect(mocks.views.get("browser-t-two")).toBeDefined(); expect(mocks.views.get("browser-t-two")).not.toBe(old);
    expect(mocks.views.get("browser-t-two")?.visible).toBe(true);
  });
  it("recreates an exhausted process and marks a restarting visible page", async () => {
    await mount(); const old = mocks.views.get("browser-t-two");
    await event("browser-page-event", { label: "browser-t-two", kind: "terminated" });
    expect(host.querySelector('[role="status"]')?.textContent).toContain("Reloading two");
    await event("browser-page-event", { label: "browser-t-two", kind: "dead" });
    expect(mocks.views.get("browser-t-two")).not.toBe(old); expect(mocks.views.get("browser-t-two")?.visible).toBe(true);
  });
  it("drops a hidden terminated page without waking it", async () => {
    await mount({ visible: false });
    await event("browser-page-event", { label: "browser-t-one", kind: "terminated" });
    expect(mocks.views.has("browser-t-one")).toBe(false);
  });
});

describe("the design's pane (RLPaneBrowser)", () => {
  const activeTab = () => host.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')!;
  it("Agent search on the new tab opens the search there and sends the query as a new chat's first turn", async () => {
    onChat("following");
    await mount();
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="New tab"]')!.click());
    await settle();
    const tabId = activeTab().dataset.tabId!;
    expect(conversation()).toBe("following");
    writeSharedDraft("rl.chatDraft.browse.following", "half a thought");
    const input = host.querySelector<HTMLInputElement>('[aria-label="Address, or something to find"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "portable-pty resize race");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => { input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", altKey: true, bubbles: true, cancelable: true })); });
    await settle();
    expect(activeTab().dataset.tabId).toBe(tabId);
    expect(host.querySelector<HTMLInputElement>('[aria-label="Address or search"]')!.value).toBe("https://www.google.com/search?q=portable-pty%20resize%20race");
    // A new chat, which then follows.
    expect(conversation()).toBe(currentChat());
    expect(conversation()).not.toBe("following");
    expect(dock.querySelector("[data-seed]")!.getAttribute("data-seed")).toMatch(/^Find the best page for: portable-pty resize race/);
    // What was typed in the chat it replaced is in this one's box.
    expect(readSharedDraft(`rl.chatDraft.browse.${conversation()}`)).toBe("half a thought");
    expect(dock.querySelector("[data-seed]")!.getAttribute("data-seed-source")).toBe("plan-search");
  });

  it("remembers a closed page in the strip's Recently closed, and reopening it opens the page again", async () => {
    vi.stubGlobal("ResizeObserver", class { constructor(private callback: () => void) {} observe() { this.callback(); } disconnect() {} });
    await mount();
    expect(host.querySelector<HTMLButtonElement>('[aria-label="Recently closed"]')!.disabled).toBe(true);
    await act(async () => { host.querySelector<HTMLElement>('[data-tab-id="t-two"]')!.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true })); });
    await settle();
    expect(host.querySelector('[data-tab-id="t-two"]')).toBeNull();
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Recently closed"]')!.click());
    const item = [...document.querySelectorAll<HTMLButtonElement>('[role="menu"][aria-label="Recently closed"] button')];
    expect(item.map((b) => b.textContent)).toEqual(["two"]);
    await act(async () => item[0].click());
    await settle();
    expect(host.querySelectorAll('[role="tab"]')).toHaveLength(2);
    expect(host.querySelector<HTMLInputElement>('[aria-label="Address or search"]')!.value).toBe("https://two.test");
    expect(host.querySelector<HTMLButtonElement>('[aria-label="Recently closed"]')!.disabled).toBe(true);
  });

  it("says under the page while the agent's turn acts on a page on screen, holding the page still from action to action", async () => {
    await mount();
    const view = mocks.views.get("browser-t-two")!;
    await event("browser-action", { label: "browser-t-two", kind: "click", tab: 2, status: "running", turns: ["two"] });
    const row = () => host.querySelector<HTMLElement>(".rb-agent-status");
    expect(row()?.getAttribute("role")).toBe("status");
    expect(row()?.textContent).toContain("Clicking · tab 2");
    expect(row()?.textContent).toContain("the agent reads the accessibility tree, not pixels");
    expect(row()?.querySelector(".rl-spinner")).not.toBeNull();
    const geometry = view.log.length;
    // Between actions the row stays (one line, no step), so nothing moves.
    await event("browser-action", { label: "browser-t-two", kind: "click", tab: 2, status: "completed", turns: ["two"] });
    expect(row()?.textContent).toContain("Working on this page");
    await event("browser-action", { label: "browser-t-two", kind: "type", tab: 2, status: "running", turns: ["two"] });
    await event("browser-action", { label: "browser-t-two", kind: "type", tab: 2, status: "completed", turns: ["two"] });
    expect(row()).not.toBeNull();
    expect(view.log.slice(geometry).filter((step) => step === "size" || step === "position")).toEqual([]);
    // The turn ends: the row goes.
    await event("browse-done", { browseId: "two" });
    expect(row()).toBeNull();
  });

  it("reaches Research missions from the page menu without the page chat", async () => {
    await mount({ dockSlot: null, dockPill: null });
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Page menu"]')!.click());
    await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((item) => item.textContent === "Research missions…")!.click());
    expect(document.querySelector('[role="dialog"] h2')?.textContent).toBe("Research missions");
  });

  it("opens a fresh workspace on the new-tab page, not a search engine", async () => {
    localStorage.removeItem("redline.browser.tabs"); localStorage.removeItem("redline.browser.activeId");
    mocks.load.mockResolvedValue(null);
    await mount();
    const tabsNow = [...host.querySelectorAll<HTMLElement>('[role="tab"]')];
    expect(tabsNow).toHaveLength(1);
    expect(tabsNow[0].getAttribute("aria-label")).toBe("New tab");
    expect(host.querySelector(".rb-home[data-newtab]")).not.toBeNull();
    expect(mocks.views.size).toBe(0);
  });
});

it("a page that never commits (a host that does not resolve) needs you: the amber dot, not silence; a late document clears it", async () => {
  const timeouts = vi.spyOn(window, "setTimeout");
  const original = mocks.invoke.getMockImplementation()!;
  mocks.invoke.mockImplementation((command, args) => command === "browser_eval_result" && args.script === "String(location.href)"
    ? Promise.resolve("about:blank") : original(command, args));
  await mount();
  // t-two posts its document; t-one never does.
  await event("browser-page-event", { label: "browser-t-two", kind: "state", url: "https://two.test/", title: "two" });
  const watches = timeouts.mock.calls.filter(([, delay]) => delay === 10_000).map(([fn]) => fn as () => void);
  expect(watches.length).toBeGreaterThan(0);
  await act(async () => { for (const fire of watches) fire(); });
  await settle();
  expect(host.querySelector('[data-tab-id="t-one"]')?.getAttribute("data-status")).toBe("needs");
  expect(host.querySelector('[data-tab-id="t-two"]')?.getAttribute("data-status")).not.toBe("needs");
  // The document comes after all: the page is back.
  await event("browser-page-event", { label: "browser-t-one", kind: "state", url: "https://one.test/", title: "one" });
  expect(host.querySelector('[data-tab-id="t-one"]')?.getAttribute("data-status")).not.toBe("needs");
});

describe("one workspace, filtered by owner (W5)", () => {
  it("a page opened in a session is that session's, stored with it; a session switch never swaps the workspace", async () => {
    const onOpenRequestConsumed = vi.fn();
    await mount({ onOpenRequestConsumed, ownerKey: "plan:s1" });
    await settle();
    await mount({ onOpenRequestConsumed, ownerKey: "plan:s1", openRequest: { url: "https://s1.test", nonce: 1 } });
    await settle();
    // A door in another session asks: the request's owner wins.
    await mount({ onOpenRequestConsumed, ownerKey: "plan:s1", openRequest: { url: "https://s2.test", nonce: 2, owner: "plan:s2" } });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 600)); });
    const stored = JSON.parse(localStorage.getItem("redline.browser.tabs")!) as { url: string; owner?: string }[];
    expect(stored.map((t) => [t.url, t.owner ?? null])).toEqual([["https://one.test", null], ["https://two.test", null], ["https://s1.test", "plan:s1"], ["https://s2.test", "plan:s2"]]);
    const created = mocks.invoke.mock.calls.filter(([c]) => c === "browser_create_tab").length;
    const closed = mocks.invoke.mock.calls.filter(([c]) => c === "browser_close").length;
    // Another session on screen: the same pages, re-read in its order — no
    // webview closed or made.
    await mount({ onOpenRequestConsumed, ownerKey: "plan:s2" });
    await settle();
    expect(mocks.invoke.mock.calls.filter(([c]) => c === "browser_close").length).toBe(closed);
    expect(mocks.invoke.mock.calls.filter(([c]) => c === "browser_create_tab").length).toBe(created);
    expect(mocks.load.mock.calls.length).toBeLessThanOrEqual(1);
  });
});

// W5 walk: the browser went blank under a divider drag. Its pictures were
// only ever taken when a page navigated, so a page restored at boot (or
// reloaded) had none, and the drag hid the webview into nothing.
// LAST2 walk: with a tab menu open the page went blank, or showed a
// stale picture scaled from before the rail folded.
describe("a menu over the page: a fresh picture first, then the page steps aside", () => {
  const shots = () => [...host.querySelectorAll<HTMLImageElement>("section img")].length;
  const thumbnails = (base: (command: string, args: Record<string, unknown>) => unknown, gate?: Promise<void>) =>
    mocks.invoke.mockImplementation(async (command, args) => {
      if (command === "browser_take_thumbnail") { await gate; return { path: `/tmp/${args.key}.png` }; }
      if (command === "read_file_base64") return { data: "iVBORw0KGgo=" };
      return base(command, args);
    });

  it("pictures the pages, hides them only behind those pictures, and comes back when the menu closes", async () => {
    let release!: () => void;
    const gate = new Promise<void>((done) => { release = done; });
    await mount();
    thumbnails(mocks.invoke.getMockImplementation()!, gate);
    const views = [...mocks.views.values()];
    await mount({ menuOver: true });
    expect(views.every((view) => view.visible)).toBe(true);
    await act(async () => { release(); });
    await settle();
    expect(views.every((view) => !view.visible)).toBe(true);
    expect(shots()).toBe(2);
    await mount({ menuOver: false });
    expect(views.every((view) => view.visible)).toBe(true);
    // A picture taken at this width: the next menu hides at once.
    mocks.invoke.mockClear();
    await mount({ menuOver: true });
    expect(views.every((view) => !view.visible)).toBe(true);
    expect(mocks.invoke).not.toHaveBeenCalledWith("browser_take_thumbnail", expect.anything());
  });

  it("a picture taken at another width (before the rail folded) is retaken, not shown scaled", async () => {
    await mount();
    thumbnails(mocks.invoke.getMockImplementation()!);
    await mount({ menuOver: true });
    await mount({ menuOver: false });
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ x: 0, y: 0, left: 0, top: 0, right: 1100, bottom: 700, width: 1100, height: 700, toJSON: () => ({}) });
    mocks.invoke.mockClear();
    await mount({ menuOver: true });
    expect(mocks.invoke).toHaveBeenCalledWith("browser_take_thumbnail", expect.objectContaining({ width: 1100 }));
    rect.mockRestore();
  });
});

describe("a resize session: the picture first, then the page steps aside", () => {
  const sessions: (() => void)[] = [];
  const begin = async () => {
    await act(async () => { beginResizeSession(); });
    sessions.push(endResizeSession);
  };
  const end = async () => { await act(async () => { sessions.pop()?.(); }); await settle(); };
  const shots = () => [...host.querySelectorAll<HTMLImageElement>("section img")].length;
  // An earlier test's drag may have left the app-wide count up: start at
  // rest (before the mount, which subscribes).
  beforeEach(() => __resetResizeSession());
  afterEach(async () => { while (sessions.length) await end(); });

  it("takes the pictures the pages on screen lack, and only then hides them behind those pictures", async () => {
    let release!: () => void;
    const gate = new Promise<void>((done) => { release = done; });
    await mount();
    const base = mocks.invoke.getMockImplementation()!;
    mocks.invoke.mockImplementation(async (command, args) => {
      if (command === "browser_take_thumbnail") { await gate; return { path: `/tmp/${args.key}.png` }; }
      if (command === "read_file_base64") return { data: "iVBORw0KGgo=" };
      return base(command, args);
    });
    const views = [...mocks.views.values()];
    expect(views.every((view) => view.visible)).toBe(true);
    await begin();
    await settle();
    // Still being pictured: the pages stay live meanwhile, never blank.
    expect(mocks.invoke).toHaveBeenCalledWith("browser_take_thumbnail", expect.objectContaining({ label: "browser-t-one" }));
    expect(mocks.invoke).toHaveBeenCalledWith("browser_take_thumbnail", expect.objectContaining({ label: "browser-t-two" }));
    expect(views.every((view) => view.visible)).toBe(true);
    await act(async () => { release(); });
    await settle();
    expect(views.every((view) => !view.visible)).toBe(true);
    expect(shots()).toBe(2);
    await end();
    expect(views.every((view) => view.visible)).toBe(true);
    // A picture in hand: the next drag hides at once, taking none.
    mocks.invoke.mockClear();
    await begin();
    await settle();
    expect(views.every((view) => !view.visible)).toBe(true);
    expect(mocks.invoke).not.toHaveBeenCalledWith("browser_take_thumbnail", expect.anything());
  });

  it("keeps a page whose picture cannot be taken live for the whole drag, following the slot", async () => {
    await mount();
    const base = mocks.invoke.getMockImplementation()!;
    mocks.invoke.mockImplementation(async (command, args) => {
      if (command === "browser_take_thumbnail") throw new Error("snapshot failed");
      return base(command, args);
    });
    const views = [...mocks.views.values()];
    await begin();
    await settle();
    expect(views.every((view) => view.visible)).toBe(true);
    expect(shots()).toBe(0);
    await end();
    expect(views.every((view) => view.visible)).toBe(true);
  });
});

// W5 walk: a zoomed (or merged) browser pane kept its webview at the old
// rect. The key moves with the layout; the host's own signals (its size,
// a move into another pane's slot) re-read the rect too.
describe("the webview follows its pane", () => {
  const rect = (width: number) => ({ x: 10, y: 80, left: 10, top: 80, right: 10 + width, bottom: 880, width, height: 800, toJSON: () => ({}) }) as DOMRect;
  const frames = (n = 3) => act(async () => { for (let i = 0; i < n; i++) await new Promise((done) => requestAnimationFrame(() => done(null))); });

  it("a zoom changes the layout key, and the webview takes the zoomed rect", async () => {
    const { selectLayoutKey } = await import("../workbench/view");
    const { emptyWorkbench } = await import("../workbench/model");
    const { reduce } = await import("../workbench/reducer");
    let s = emptyWorkbench();
    s = reduce(s, { type: "openTab", pane: { kind: "plan", data: { sessionId: "s1", version: null } }, tabId: "t1", paneId: "pl" });
    s = reduce(s, { type: "splitPane", paneId: "pl", direction: "row", pane: { kind: "browser", data: { workspace: "regular" } }, newPaneId: "br" });
    const split = selectLayoutKey(s);
    const zoomed = selectLayoutKey(reduce(s, { type: "zoomPane", paneId: "br" }));
    expect(zoomed).not.toBe(split);
    vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockReturnValue(rect(500));
    await mount({ layoutKey: split });
    const view = mocks.views.get("browser-t-two")!;
    // The compare layout halves the stage: each page is the slot's rect here.
    expect(view.size?.width).toBe(500);
    vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockReturnValue(rect(900));
    await mount({ layoutKey: zoomed });
    await frames();
    expect(view.size?.width).toBe(900);
  });

  it("a move of its host into another pane's slot re-reads the rect, with no key change", async () => {
    host.dataset.portalHost = "browser";
    vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockReturnValue(rect(500));
    await mount({ layoutKey: "k" });
    await frames(8);
    const view = mocks.views.get("browser-t-two")!;
    expect(view.size?.width).toBe(500);
    vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockReturnValue(rect(700));
    const { PORTAL_MOVED_EVENT } = await import("./PersistentPortalSlot");
    await act(async () => { host.dispatchEvent(new Event(PORTAL_MOVED_EVENT)); });
    await frames();
    expect(view.size?.width).toBe(700);
    delete host.dataset.portalHost;
  });
});

// The report: a video kept playing after its page, or the whole Browser tab,
// was closed. The last page's ✕ only closed the tab around it, and the tab
// left every page alive behind it.
describe("closing pages for good", () => {
  const pages = () => [...host.querySelectorAll('[role="tab"]')].map((tab) => tab.querySelector(".rb-tab-title")!.textContent);
  const live = () => [...mocks.views.keys()].filter((label) => label.startsWith("browser-t-")).sort();
  const called = (command: string) => mocks.invoke.mock.calls.filter(([name]) => name === command).map(([, args]) => args.label as string);
  const close = (id: string) => act(async () => { host.querySelector<HTMLElement>(`[data-tab-id="t-${id}"]`)!.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true })); });
  const closedMenu = async () => {
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Recently closed"]')!.click());
    return [...document.querySelectorAll<HTMLButtonElement>('[role="menu"][aria-label="Recently closed"] button')];
  };
  /** A workbench with a Browser tab in each of these sets. */
  const workbenchWith = (...keys: string[]) => {
    const store = createWorkbenchStore(emptyWorkbench(), reduce);
    for (const key of keys) store.dispatch({ type: "openTab", key: key as "home", tabId: `tab-${key}`, paneId: `pane-${key}`, pane: { kind: "browser", data: { workspace: "regular" } } });
    return store;
  };

  it("the last page: closed, remembered, and the browser's tab goes with it, back on the new-tab page", async () => {
    const onClose = vi.fn();
    await mount({ onClose });
    await close("two");
    await settle();
    expect(onClose).not.toHaveBeenCalled();
    await close("one");
    await settle();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(live()).toEqual([]);
    expect(called("browser_close")).toEqual(expect.arrayContaining(["browser-t-one", "browser-t-two"]));
    expect(pages()).toEqual(["New tab"]);
    expect(host.querySelector(".rb-newtab, [aria-label='Address, or something to find']")).not.toBeNull();
    // It comes back as the same page: its own thread, so its own chat.
    await act(async () => (await closedMenu())[0].click());
    await settle();
    expect(host.querySelector('[data-tab-id="t-one"]')?.getAttribute("aria-selected")).toBe("true");
    expect(live()).toEqual(["browser-t-one"]);
    // The new-tab page closing last has nothing to remember.
    await close("one");
    await settle();
    await act(async () => { host.querySelector<HTMLElement>('[role="tab"]')!.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true })); });
    await settle();
    expect(onClose).toHaveBeenCalledTimes(2);
    expect((await closedMenu()).map((item) => item.textContent)).toEqual(["one", "two"]);
  });

  it("the whole Browser tab: every page closes, none wakes behind it, and Reopen all brings them back in order", async () => {
    const workbench = workbenchWith("home");
    await mount({ workbench, surfaceActive: true });
    expect(live()).toEqual(["browser-t-one", "browser-t-two"]);
    await act(async () => workbench.dispatch({ type: "closeTab", key: "home", tabId: "tab-home" }));
    await mount({ workbench, surfaceActive: false });
    await settle();
    expect(live()).toEqual([]);
    expect(pages()).toEqual(["New tab"]);
    expect(JSON.parse(localStorage.getItem("redline.browser.tabs")!).map((tab: { url: string }) => tab.url)).toEqual(["redline:newtab"]);
    // Kept across a restart: these are no longer the tabs that are.
    expect(JSON.parse(localStorage.getItem("redline.browser.closed")!)).toHaveLength(2);
    await act(async () => workbench.dispatch({ type: "reopenClosed", key: "home" }));
    await mount({ workbench, surfaceActive: true });
    const menu = await closedMenu();
    expect(menu.map((item) => item.textContent)).toEqual(["Reopen all 2 pages", "one", "two"]);
    await act(async () => menu[0].click());
    await settle();
    expect(pages()).toEqual(["New tab", "one", "two"]);
    expect(host.querySelector('[data-tab-id="t-one"]')?.getAttribute("aria-selected")).toBe("true");
    // The rest load when they are selected.
    expect(live()).toEqual(["browser-t-one"]);
    expect(host.querySelector<HTMLButtonElement>('[aria-label="Recently closed"]')!.disabled).toBe(true);
  });

  it("one session's Browser tab: its own pages close, the others stay for the tab still open, paused", async () => {
    mocks.load.mockResolvedValue({ tabs: [{ ...tabs[0], owner: "plan:s1" }, tabs[1]], revision: 1, layout: { preset: "compare", tiles: ["one", "two"], horizontal: .5, vertical: .5, focused: "one", maximized: null } });
    const workbench = workbenchWith("home", "plan:s1");
    await mount({ workbench, surfaceActive: true, ownerKey: "plan:s1" });
    await act(async () => workbench.dispatch({ type: "closeTab", key: "plan:s1", tabId: "tab-plan:s1" }));
    await mount({ workbench, surfaceActive: false, ownerKey: "plan:s1" });
    await settle();
    expect(pages()).toEqual(["two"]);
    expect(live()).toEqual(["browser-t-two"]);
    expect(called("browser_pause")).toEqual(expect.arrayContaining(["browser-t-two"]));
  });

  it("a session deleted out of sight leaves the page you are watching playing", async () => {
    mocks.load.mockResolvedValue({ tabs: [tabs[0], { ...tabs[1], owner: "plan:s1" }], revision: 1, layout: null });
    const workbench = workbenchWith("home", "plan:s1");
    await mount({ workbench, surfaceActive: true });
    await act(async () => workbench.dispatch({ type: "prune", liveSessions: [], livePtys: [] }));
    await settle();
    expect(pages()).toEqual(["one"]);
    expect(called("browser_pause")).toEqual([]);
  });

  it("switching away, or a Browser tab that only moves, closes and pauses nothing", async () => {
    const workbench = workbenchWith("home");
    await mount({ workbench, surfaceActive: true });
    await mount({ workbench, surfaceActive: false });
    await act(async () => workbench.dispatch({ type: "moveTab", from: "home", to: "plan:s1", tabId: "tab-home" }));
    await settle();
    expect(live()).toEqual(["browser-t-one", "browser-t-two"]);
    expect(called("browser_close")).toEqual([]);
    expect(called("browser_pause")).toEqual([]);
  });

  it("a mission's pages are its saved list: the Browser tab closing unloads them, and they load again when it is back", async () => {
    mocks.mission = { activeMissionId: "m-1", activeMission: { missionId: "m-1", title: "Lidar", goal: "" }, missions: [{ missionId: "m-1", title: "Lidar" }], resumeMission: () => {}, setMissionTabs: async () => {} };
    const workbench = workbenchWith("home");
    await mount({ workbench, surfaceActive: true });
    expect(live()).toEqual(["browser-t-one", "browser-t-two"]);
    await event("browser-action", { label: "browser-t-two", kind: "click", tab: 2, status: "running", turns: ["two"] });
    await act(async () => workbench.dispatch({ type: "closeTab", key: "home", tabId: "tab-home" }));
    await mount({ workbench, surfaceActive: false });
    await settle();
    expect(pages()).toEqual(["one", "two"]);
    // Never taken from an agent in the middle of its turn, only silenced.
    expect(live()).toEqual(["browser-t-two"]);
    expect(called("browser_pause")).toContain("browser-t-two");
    expect(localStorage.getItem("redline.browser.closed")).not.toContain("one.test");
    await act(async () => workbench.dispatch({ type: "reopenClosed", key: "home" }));
    await mount({ workbench, surfaceActive: true });
    await settle();
    expect(live()).toEqual(["browser-t-one", "browser-t-two"]);
  });
});

describe("a page making sound", () => {
  const asks = () => mocks.invoke.mock.calls.filter(([command]) => command === "browser_sound").length;
  it("shows a speaker on its tab, and a click mutes it", async () => {
    const base = mocks.invoke.getMockImplementation()!;
    let muted = false;
    mocks.invoke.mockImplementation(async (command, args) => {
      if (command === "browser_sound") return { "browser-t-two": { playing: true, muted } };
      if (command === "browser_set_muted") { muted = args.muted as boolean; return null; }
      return base(command, args);
    });
    await mount();
    expect(host.querySelector('[data-tab-id="t-one"] .rb-tab-sound')).toBeNull();
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Mute two"]')!.click());
    await settle();
    expect(mocks.invoke).toHaveBeenCalledWith("browser_set_muted", { label: "browser-t-two", muted: true });
    expect(host.querySelector('[aria-label="Unmute two"]')).not.toBeNull();
    // The click is the speaker's: the page it is on was not selected by it.
    expect(host.querySelector('[data-tab-id="t-two"]')?.getAttribute("aria-label")).toContain("— muted");
  });

  it("asks nothing with no page loaded, and nothing while another surface is in front", async () => {
    const clocks = vi.spyOn(window, "setInterval");
    const ticking = () => clocks.mock.calls.filter(([, delay]) => delay === 2000).length;
    mocks.load.mockResolvedValue({ tabs: [{ id: "t-home", browseId: "home", title: "New tab", url: "redline:newtab" }], revision: 1 });
    localStorage.clear();
    await mount();
    expect([asks(), ticking()]).toEqual([0, 0]);
    await act(async () => root.render(null));
    mocks.load.mockResolvedValue({ tabs, revision: 1 });
    await mount({ surfaceActive: true });
    await settle();
    expect(asks()).toBeGreaterThan(0);
    await mount({ surfaceActive: false });
    const before = [asks(), ticking()];
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 2200)); });
    expect([asks(), ticking()]).toEqual(before);
  });
});
