// SPDX-License-Identifier: Apache-2.0
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import BrowserTabRail from "./BrowserTabRail";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: Root;
const tabs = ["First", "Second", "Third"].map((title, i) => ({ id:`tab-${i}`,browseId:`page-${i}`,url:`https://page${i}.test`,title,favicon:i === 0 ? "https://page0.test/icon.png" : undefined }));
beforeEach(() => { localStorage.clear(); host=document.createElement("div"); document.body.append(host); root=createRoot(host); });
afterEach(() => { act(()=>root.unmount()); host.remove(); vi.unstubAllGlobals(); });
function mount(overrides = {}) { const handlers={onSelect:vi.fn(),onCloseTab:vi.fn(),onNewTab:vi.fn(),onTabDrag:vi.fn(),onResize:vi.fn(),onMode:vi.fn(),onOrganize:vi.fn(),onToggleGroup:vi.fn()}; act(()=>root.render(<BrowserTabRail tabs={tabs} activeId="tab-0" organized={false} organizing={false} groups={[]} {...handlers} {...overrides}/>)); return handlers; }
it("uses vertical keyboard navigation, Delete and middle-click close", () => {
  const handlers=mount(), first=host.querySelector<HTMLElement>('[data-tab-id="tab-0"]')!;
  act(()=>{ first.focus(); first.dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowDown",bubbles:true})); }); expect(handlers.onSelect).toHaveBeenLastCalledWith("tab-1"); expect(document.activeElement?.getAttribute("data-tab-id")).toBe("tab-1");
  act(()=>document.activeElement!.dispatchEvent(new KeyboardEvent("keydown",{key:"End",bubbles:true}))); expect(handlers.onSelect).toHaveBeenLastCalledWith("tab-2");
  act(()=>document.activeElement!.dispatchEvent(new KeyboardEvent("keydown",{key:"Delete",bubbles:true}))); expect(handlers.onCloseTab).toHaveBeenLastCalledWith("tab-2");
  act(()=>first.dispatchEvent(new MouseEvent("auxclick",{button:1,bubbles:true}))); expect(handlers.onCloseTab).toHaveBeenLastCalledWith("tab-0");
});
it("starts as the icon strip, persists showing and hiding titles, and falls back when a favicon fails", () => {
  mount(); const icon=host.querySelector("img")!;
  expect(host.querySelector("aside")?.hasAttribute("data-collapsed")).toBe(true);
  // Icon mode closes a page from the ✕ on its icon (shown on hover).
  expect(host.querySelectorAll(".rb-tab-close")).toHaveLength(3);
  expect(host.querySelector('[data-tab-id="tab-1"]')!.getAttribute("title")).toBe("2 · Second\nhttps://page1.test");
  act(()=>icon.dispatchEvent(new Event("error"))); expect(host.querySelector("img")).toBeNull(); expect(host.querySelector('[data-tab-id="tab-0"] svg')).not.toBeNull();
  act(()=>host.querySelector<HTMLButtonElement>('[aria-label="Show tab titles"]')!.click()); expect(localStorage.getItem("redline.browser.railWidth")).toBe("220"); expect(host.querySelector("aside")?.hasAttribute("data-collapsed")).toBe(false);
  expect(host.querySelectorAll(".rb-tab-close")).toHaveLength(3);
  act(()=>host.querySelector<HTMLButtonElement>('[aria-label="Hide tab titles"]')!.click()); expect(localStorage.getItem("redline.browser.railWidth")).toBe("40"); expect(host.querySelector("aside")?.hasAttribute("data-collapsed")).toBe(true);
});
it("reads the old 48 px collapsed width as the icon strip", () => {
  localStorage.setItem("redline.browser.railWidth","48"); mount();
  expect(host.querySelector("aside")?.hasAttribute("data-collapsed")).toBe(true);
  expect(host.querySelector<HTMLElement>("aside")!.style.getPropertyValue("--browser-rail-width")).toBe("40px");
});
it("speaks the one status vocabulary in each icon's corner and keeps tile numbers on the icons", () => {
  mount({ acting: new Set(["tab-0"]), loading: new Set(["tab-1"]), suspended: new Set(["tab-2"]), tileBadges: { "page-0": 1, "page-2": 2 } });
  const tab = (i: number) => host.querySelector<HTMLElement>(`[data-tab-id="tab-${i}"]`)!;
  expect(tab(0).dataset.status).toBe("working"); expect(tab(0).querySelector(".rl-spinner")).not.toBeNull();
  expect(tab(0).getAttribute("aria-label")).toContain("the agent is acting on this page");
  expect(tab(1).dataset.status).toBe("working"); expect(tab(1).querySelector(".rl-spinner")).not.toBeNull();
  expect(tab(2).dataset.status).toBe("suspended"); expect(tab(2).querySelector(".rl-spinner, .rb-needs-dot")).toBeNull();
  expect(tab(0).querySelector('[aria-label="Tile 1"]')?.textContent).toBe("1");
  expect(tab(2).querySelector('[aria-label="Tile 2"]')?.textContent).toBe("2");
  mount({ failed: { "tab-1": "Could not connect" }, suspended: new Set(["tab-1"]) });
  expect(tab(1).dataset.status).toBe("needs"); expect(tab(1).querySelector(".rb-needs-dot")).not.toBeNull();
  expect(tab(1).getAttribute("aria-label")).toContain("this page could not load");
  expect(tab(0).dataset.status).toBeUndefined();
  // A refused address never commits, so its navigation still "loads": the
  // failure wins, the amber dot shows (the re-walk's 127.0.0.1:1).
  mount({ failed: { "tab-1": "Could not connect" }, loading: new Set(["tab-1"]) });
  expect(tab(1).dataset.status).toBe("needs"); expect(tab(1).querySelector(".rb-needs-dot")).not.toBeNull();
  expect(tab(1).querySelector(".rl-spinner")).toBeNull();
});
it("lists recently closed pages at the strip's foot and reopens one", () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  mount();
  expect(host.querySelector<HTMLButtonElement>('[aria-label="Recently closed"]')!.disabled).toBe(true);
  const onReopen = vi.fn(), closed = [{ url: "https://gone.test", title: "Gone", at: 1 }, { url: "https://older.test", title: "Older", at: 0 }];
  mount({ closed, onReopen });
  const button = host.querySelector<HTMLButtonElement>('.rb-rail-foot [aria-label="Recently closed"]')!;
  expect(button.title).toBe("Recently closed · 2");
  act(() => button.click());
  const items = [...document.querySelectorAll<HTMLButtonElement>('[role="menu"][aria-label="Recently closed"] button')];
  expect(items.map((b) => b.textContent)).toEqual(["Gone", "Older"]);
  act(() => items[1].click());
  expect(onReopen).toHaveBeenCalledWith(closed[1]);
  expect(document.querySelector('[role="menu"][aria-label="Recently closed"]')).toBeNull();
});
it("closes a page from the ✕ on its icon in the icon strip", () => {
  const handlers = mount();
  act(() => host.querySelector<HTMLButtonElement>('[data-tab-id="tab-1"] .rb-tab-close')!.click());
  expect(handlers.onCloseTab).toHaveBeenCalledWith("tab-1");
  expect(handlers.onSelect).not.toHaveBeenCalled();
});
it("a session's pane lists its own pages first under This session, the rest under Other sessions; Home lists all in order (W5)", () => {
  const owned = [{ ...tabs[0], owner: "plan:s2" }, { ...tabs[1], owner: "plan:s1" }, tabs[2]];
  localStorage.setItem("redline.browser.railWidth", "220");
  const handlers = mount({ tabs: owned, owner: "plan:s1" });
  const order = () => [...host.querySelectorAll<HTMLElement>("[data-tab-id]")].map((el) => el.dataset.tabId);
  expect(order()).toEqual(["tab-1", "tab-0", "tab-2"]);
  expect([...host.querySelectorAll(".rb-owner-title")].map((el) => el.textContent)).toEqual(["This session1", "Other sessions2"]);
  // The tooltip keeps the page's own place in the strip.
  expect(host.querySelector('[data-tab-id="tab-1"]')!.getAttribute("title")).toBe("2 · Second\nhttps://page1.test");
  // The keyboard walks the rail as shown.
  const first = host.querySelector<HTMLElement>('[data-tab-id="tab-1"]')!;
  act(() => { first.focus(); first.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })); });
  expect(handlers.onSelect).toHaveBeenLastCalledWith("tab-0");
  mount({ tabs: owned, owner: "home" });
  expect(order()).toEqual(["tab-0", "tab-1", "tab-2"]);
  expect(host.querySelector(".rb-owner-title")).toBeNull();
  // The icon strip parts the groups with a rule, not a heading.
  localStorage.setItem("redline.browser.railWidth", "40");
  act(() => root.unmount()); root = createRoot(host);
  mount({ tabs: owned, owner: "plan:s1" });
  expect(order()).toEqual(["tab-1", "tab-0", "tab-2"]);
  expect(host.querySelector(".rb-owner-title")).toBeNull();
  expect(host.querySelector('[data-owner-group="others"] .rb-rail-rule')).not.toBeNull();
});

it("puts a speaker on a page making sound, in both widths, and its click only mutes", () => {
  const onMute = vi.fn();
  const props = { onMute, sounds: { "browser-tab-1": { playing: true, muted: false }, "browser-tab-2": { playing: false, muted: true } } };
  const handlers = mount(props), speaker = (name: string) => host.querySelector<HTMLButtonElement>(`[aria-label="${name}"]`);
  expect(host.querySelectorAll(".rb-tab-sound")).toHaveLength(2);
  expect(host.querySelector('[data-tab-id="tab-1"]')!.getAttribute("aria-label")).toBe("Second — playing sound");
  act(() => speaker("Mute Second")!.click()); expect(onMute).toHaveBeenLastCalledWith("tab-1", true);
  act(() => speaker("Unmute Third")!.click()); expect(onMute).toHaveBeenLastCalledWith("tab-2", false);
  expect(handlers.onSelect).not.toHaveBeenCalled();
  act(() => host.querySelector<HTMLButtonElement>('[aria-label="Show tab titles"]')!.click());
  expect(host.querySelectorAll(".rb-tab-sound")).toHaveLength(2);
});
it("offers the pages closed together as one entry", () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  const onReopen = vi.fn(), pages = [1, 2, 3].map(n => ({ url: `https://${n}.test`, title: `P${n}`, at: 9 }));
  mount({ closed: [...pages, { url: "https://older.test", title: "Older", at: 1 }], onReopen });
  act(() => host.querySelector<HTMLButtonElement>('[aria-label="Recently closed"]')!.click());
  const items = [...document.querySelectorAll<HTMLButtonElement>('[role="menu"] button')];
  expect(items.map(item => item.textContent)).toEqual(["Reopen all 3 pages", "P1", "P2", "P3", "Older"]);
  act(() => items[0].click());
  expect(onReopen).toHaveBeenCalledWith(...pages);
});

describe("on top", () => {
  const observers: (() => void)[] = [];
  beforeEach(() => { observers.length = 0; vi.stubGlobal("ResizeObserver", class { constructor(callback: () => void) { observers.push(callback); } observe() {} disconnect() {} }); });
  const top = (overrides = {}) => mount({ placement: "top", ...overrides });
  const tab = (i: number) => host.querySelector<HTMLElement>(`[data-tab-id="tab-${i}"]`)!;
  const press = (node: Element, key: string) => act(() => { node.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); });
  const openMenu = () => act(() => host.querySelector<HTMLButtonElement>('[aria-label="Tabs menu"]')!.click());
  const items = () => [...document.querySelectorAll<HTMLButtonElement>('[role="menu"][aria-label="Tabs menu"] button')];
  const labels = () => items().map(item => item.querySelector(".rb-menu-label")!.textContent);

  it("is a row of the same tabs with their titles, moved along by its own arrows", () => {
    const handlers = top(), row = host.querySelector<HTMLElement>('[role="tablist"]')!;
    expect(host.querySelector(".rb-tab-strip")).not.toBeNull(); expect(host.querySelector(".rb-tab-rail, .rb-rail-resize")).toBeNull();
    expect(row.getAttribute("aria-orientation")).toBe("horizontal");
    act(() => tab(0).focus());
    press(tab(0), "ArrowDown"); expect(handlers.onSelect).not.toHaveBeenCalled();
    press(tab(0), "ArrowRight"); expect(handlers.onSelect).toHaveBeenLastCalledWith("tab-1"); expect(document.activeElement).toBe(tab(1));
    press(tab(0), "ArrowLeft"); expect(handlers.onSelect).toHaveBeenLastCalledWith("tab-2");
    press(tab(2), "Delete"); expect(handlers.onCloseTab).toHaveBeenLastCalledWith("tab-2");
    act(() => tab(1).dispatchEvent(new MouseEvent("auxclick", { button: 1, bubbles: true }))); expect(handlers.onCloseTab).toHaveBeenLastCalledWith("tab-1");
    act(() => host.querySelector<HTMLButtonElement>('[aria-label="New tab"]')!.click()); expect(handlers.onNewTab).toHaveBeenCalledOnce();
  });
  it("wears every mark the rail does", () => {
    top({ acting: new Set(["tab-0"]), loading: new Set(["tab-1"]), suspended: new Set(["tab-2"]), tileBadges: { "page-2": 2 }, sounds: { "browser-tab-1": { playing: true, muted: false } } });
    expect([0, 1, 2].map(i => tab(i).dataset.status)).toEqual(["working", "working", "suspended"]);
    // The page's own loading takes the icon's place; the agent's work does not.
    expect([0, 1].map(i => tab(i).hasAttribute("data-agent-acting"))).toEqual([true, false]);
    expect(tab(2).querySelector('[aria-label="Tile 2"]')).not.toBeNull(); expect(tab(1).querySelector('[aria-label="Mute Second"]')).not.toBeNull();
    expect(tab(1).title).toBe("2 · Second\nhttps://page1.test");
    top({ failed: { "tab-1": "Could not connect" } }); expect(tab(1).querySelector(".rb-needs-dot")).not.toBeNull();
  });
  it("keeps the ordering and Recently closed in the menu at its end", () => {
    const onReopen = vi.fn(), closed = [1, 2].map(n => ({ url: `https://${n}.test`, title: `P${n}`, at: 9 }));
    top(); openMenu(); expect(labels()).toEqual(["In order", "Organized"]); expect(document.querySelector('[role="menu"]')!.textContent).toContain("Nothing closed yet");
    const handlers = top({ closed, onReopen }); expect(labels()).toEqual(["In order", "Organized", "Reopen all 2 pages", "P1", "P2"]);
    expect(items().slice(0, 2).map(item => item.getAttribute("aria-checked"))).toEqual(["true", "false"]);
    act(() => items()[1].click()); expect(handlers.onMode).toHaveBeenCalledWith(true); expect(items()).not.toHaveLength(0);
    act(() => items()[2].click()); expect(onReopen).toHaveBeenCalledWith(...closed); expect(items()).toHaveLength(0);
  });
  it("lists the groups in the menu, and one folded away leaves its name in the row", () => {
    const groups = [{ id: "a", name: "Docs", browseIds: ["page-2"] }, { id: "b", name: "News", browseIds: ["page-0", "page-1"], collapsed: true }];
    const handlers = top({ organized: true, groups });
    // In the groups' order, parted by a rule; the selected page is never folded away.
    expect([...host.querySelectorAll<HTMLElement>("[data-tab-id]")].map(node => node.dataset.tabId)).toEqual(["tab-2", "tab-0"]);
    expect(host.querySelectorAll(".rb-rail-rule")).toHaveLength(1);
    const names = [...host.querySelectorAll<HTMLButtonElement>(".rb-group-title")]; expect(names.map(name => name.textContent)).toEqual(["News2"]);
    act(() => names[0].click()); expect(handlers.onToggleGroup).toHaveBeenLastCalledWith("b");
    openMenu(); expect(labels()).toEqual(["In order", "Organized", "Organize", "Docs", "News"]);
    expect(items().slice(3).map(item => item.getAttribute("aria-expanded"))).toEqual(["true", "false"]);
    act(() => items()[3].click()); expect(handlers.onToggleGroup).toHaveBeenLastCalledWith("a"); expect(items()).toHaveLength(5);
    act(() => items()[2].click()); expect(handlers.onOrganize).toHaveBeenCalledOnce(); expect(items()).toHaveLength(0);
  });
  it("a session's own pages lead, with a rule before the rest", () => {
    const owned = [{ ...tabs[0], owner: "plan:s2" }, { ...tabs[1], owner: "plan:s1" }, tabs[2]];
    top({ tabs: owned, owner: "plan:s1" });
    expect([...host.querySelectorAll<HTMLElement>("[data-tab-id]")].map(node => node.dataset.tabId)).toEqual(["tab-1", "tab-0", "tab-2"]);
    expect(host.querySelector('[data-owner-group="others"] .rb-rail-rule')).not.toBeNull(); expect(host.querySelector(".rb-owner-title")).toBeNull();
    top({ tabs: owned, owner: "plan:s9" }); expect(host.querySelector(".rb-rail-rule")).toBeNull();
  });
  it("scrolls the selected tab into view when it changes or the row is resized, not when another closes", () => {
    const scrollTo = vi.fn(); let width = 200;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const i = this.dataset.tabId ? Number(this.dataset.tabId.slice(4)) : -1, left = i < 0 ? 0 : i * 122, w = i < 0 ? width : 120;
      return { left, right: left + w, width: w, top: 0, bottom: 30, height: 30 } as DOMRect;
    });
    Object.defineProperty(HTMLElement.prototype, "scrollTo", { configurable: true, value: scrollTo });
    try {
      top(); expect(scrollTo).not.toHaveBeenCalled();
      top({ activeId: "tab-2" }); expect(scrollTo).toHaveBeenCalledTimes(1); expect(scrollTo.mock.calls[0][0].left).toBe(364 + 28 - 200);
      scrollTo.mockClear(); top({ activeId: "tab-2", tabs: [tabs[0], tabs[2]] }); expect(scrollTo).not.toHaveBeenCalled();
      width = 150; act(() => observers.forEach(resized => resized())); expect(scrollTo).toHaveBeenCalled();
      // A group you open stays where you opened it; one you fold, or another order, shows the selected tab.
      const groups = (collapsed: boolean) => [{ id: "a", name: "Docs", browseIds: ["page-0", "page-1"], collapsed }, { id: "b", name: "News", browseIds: ["page-2"] }];
      const at = (overrides: object) => { scrollTo.mockClear(); top({ activeId: "tab-2", ...overrides }); return scrollTo.mock.calls.length; };
      expect(at({ organized: true, groups: groups(true) })).toBe(1);
      expect(at({ organized: true, groups: groups(false) })).toBe(0);
      expect(at({ organized: true, groups: groups(true) })).toBe(1);
      expect(at({})).toBe(1);
    } finally { vi.restoreAllMocks(); delete (HTMLElement.prototype as { scrollTo?: unknown }).scrollTo; }
  });
  it("holds the tabs at their width while the pointer closes them, and lets go when it leaves", () => {
    const handlers = top(), row = host.querySelector<HTMLElement>(".rb-tabs")!, held = () => row.style.getPropertyValue("--rb-tab-w");
    const close = (detail: number) => act(() => { tab(1).querySelector(".rb-tab-close")!.dispatchEvent(new MouseEvent("click", { bubbles: true, detail })); });
    close(0); expect(handlers.onCloseTab).toHaveBeenCalledWith("tab-1"); expect(held()).toBe("");
    close(1); expect(held()).toBe("0px");
    act(() => { host.querySelector(".rb-tab-strip")!.dispatchEvent(new MouseEvent("pointerout", { bubbles: true, relatedTarget: document.body })); });
    expect(held()).toBe("");
    // Over the open menu the pointer has left the row, though the menu came from it.
    close(1); openMenu();
    act(() => { host.querySelector(".rb-tab-strip")!.dispatchEvent(new MouseEvent("pointerout", { bubbles: true, relatedTarget: document.querySelector(".rb-popover-cover") })); });
    expect(held()).toBe("");
  });
  it("moved back to the left, the rail opens at the selected tab; one that was always there doesn't scroll", () => {
    const into = vi.fn(); Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: into });
    try {
      mount({ activeId: "tab-2" }); mount({ activeId: "tab-1" }); expect(into).not.toHaveBeenCalled();
      top({ activeId: "tab-2" }); mount({ activeId: "tab-2" });
      expect(into).toHaveBeenCalledOnce(); expect((into.mock.contexts[0] as HTMLElement).dataset.tabId).toBe("tab-2");
    } finally { delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView; }
  });
});
