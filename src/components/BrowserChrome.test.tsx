import { act, useState, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import BrowserTabRail from "./BrowserTabRail";
import { BrowserChrome } from "./BrowserChrome";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root, host: HTMLDivElement;
const noop = () => {};
const initial = ["one", "two", 'three:quoted"id'].map((id) => ({ id, browseId: id, title: id, url: `https://example.test/${id}` }));
function Harness() {
  const [tabs, setTabs] = useState(initial), [activeId, setActive] = useState("one");
  const props: ComponentProps<typeof BrowserChrome> = {
    tabs, activeId, address: "https://example.test", onAddress: noop, onAddressFocus: noop, onNavigate: noop,
    onBack: noop, onForward: noop, onReload: noop, onSelect: setActive,
    onCloseTab: (id) => { const next = tabs.filter((tab) => tab.id !== id); setTabs(next); if (activeId === id) setActive(next[0]?.id ?? ""); },
    onNewTab: noop, onTabDrag: (event) => event.preventDefault(), chatOpen: false, onToggleChat: noop,
    tileBadges: { one: 1, two: 2 },
    split: false, onArrange: noop, onMosaics: noop, menuOpen: false, onMenu: noop, onBookmarks: noop, onAppearance: noop,
    onPreferences: noop, onInspect: noop, onCloseBrowser: noop,
  };
  return <><BrowserTabRail {...props} groups={[]} organized={false} organizing={false} onResize={noop} onMode={noop} onOrganize={noop} onToggleGroup={noop}/><BrowserChrome {...props}/></>;
}
// The rail's list mode (titles shown), where each tab carries its ✕; the
// icon strip names tabs in tooltips and closes them with Delete or a middle click.
beforeEach(async () => { localStorage.setItem("redline.browser.railWidth", "220"); host = document.createElement("div"); document.body.append(host); root = createRoot(host); await act(async () => root.render(<Harness/>)); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const tabs = () => [...host.querySelectorAll<HTMLElement>('[role="tab"]')];
const key = async (target: Element, value: string) => act(async () => { target.dispatchEvent(new KeyboardEvent("keydown", { key: value, bubbles: true, cancelable: true })); });

it.each([0, 1])("moves focus out of the address bar when pressing tab %i", async (index) => {
  const address = host.querySelector("input")!, tab = tabs()[index];
  address.focus();
  expect(address.selectionEnd).toBe(address.value.length);
  await act(async () => tab.dispatchEvent(new MouseEvent("pointerdown", { button: 0, bubbles: true, cancelable: true })));
  expect(document.activeElement).toBe(tab);
  await act(async () => tab.click());
  expect(tab.getAttribute("aria-selected")).toBe("true");
  expect(document.activeElement).toBe(tab);
});

it("keeps inactive close controls outside the sequential tab order", async () => {
  expect(tabs().map((tab) => tab.querySelector("button")!.tabIndex)).toEqual([0, -1, -1]);
  tabs()[0].focus(); await key(tabs()[0], "ArrowDown");
  expect(document.activeElement).toBe(tabs()[1]);
  expect(tabs().map((tab) => tab.querySelector("button")!.tabIndex)).toEqual([-1, 0, -1]);
  await key(tabs()[1], "End"); expect(document.activeElement).toBe(tabs()[2]);
});

it("returns focus to a surviving tab after closing the active tab", async () => {
  const close = tabs()[0].querySelector("button")!; close.focus();
  await act(async () => close.click());
  expect(tabs()).toHaveLength(2);
  expect(document.activeElement).toBe(tabs()[0]);
  expect(tabs()[0].getAttribute("aria-selected")).toBe("true");
});

it("supports Delete on a focused tab without stealing address focus for inactive closes", async () => {
  const address = host.querySelector("input")!; address.focus();
  await act(async () => tabs()[1].querySelector("button")!.click());
  expect(document.activeElement).toBe(address);
  tabs()[0].focus(); await key(tabs()[0], "Delete");
  expect(tabs()).toHaveLength(1); expect(document.activeElement).toBe(tabs()[0]);
});

it("places the new-tab control directly after the final tab and numbers assigned tiles", () => {
  expect(host.querySelector('[aria-label="New tab"]')).not.toBeNull();
  expect(tabs()[0].querySelector('[aria-label="Tile 1"]')?.textContent).toBe("1");
  expect(tabs()[2].querySelector('.rb-tile-badge')).toBeNull();
});

it("preserves first-click address selection without replacing later partial selections", () => {
  const input = host.querySelector("input")!;
  input.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, clientX: 20 }));
  input.focus(); input.setSelectionRange(5, 5); // WebKit's native mouseup default.
  input.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, clientX: 20 }));
  expect([input.selectionStart, input.selectionEnd]).toEqual([0, input.value.length]);
  input.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, clientX: 20 }));
  input.setSelectionRange(8, 15);
  input.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, clientX: 20 }));
  expect([input.selectionStart, input.selectionEnd]).toEqual([8, 15]);
});

it("puts the actual address selection on the clipboard, including partial ranges", () => {
  const input = host.querySelector("input")!, setData = vi.fn();
  for (const [start, end] of [[0, input.value.length], [8, 15]]) {
    input.setSelectionRange(start, end);
    const copy = new Event("copy", { bubbles: true, cancelable: true });
    Object.defineProperty(copy, "clipboardData", { value: { setData } });
    input.dispatchEvent(copy);
    expect(setData).toHaveBeenLastCalledWith("text/plain", input.value.slice(start, end));
    expect(copy.defaultPrevented).toBe(true);
  }
});

it("handles Cmd+C directly without waiting for the native menu's responder", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const input = host.querySelector("input")!; input.focus(); input.setSelectionRange(8, 15);
  const copy = new KeyboardEvent("keydown", { key: "c", metaKey: true, bubbles: true, cancelable: true });
  await act(async () => input.dispatchEvent(copy));
  expect(writeText).toHaveBeenCalledWith(input.value.slice(8, 15));
  expect(copy.defaultPrevented).toBe(true);
  writeText.mockClear(); input.setSelectionRange(0, 0);
  await act(async () => input.dispatchEvent(new KeyboardEvent("keydown", { key: "c", metaKey: true, bubbles: true, cancelable: true })));
  expect(writeText).not.toHaveBeenCalled();
});

it("falls back to native Copy if clipboard API access fails", async () => {
  vi.stubGlobal("navigator", { clipboard: { writeText: vi.fn().mockRejectedValue(new Error("Denied")) } });
  const execCommand = vi.fn(() => true); Object.defineProperty(document, "execCommand", { configurable: true, value: execCommand });
  const input = host.querySelector("input")!; input.focus();
  await act(async () => input.dispatchEvent(new KeyboardEvent("keydown", { key: "c", metaKey: true, bubbles: true, cancelable: true })));
  expect(execCommand).toHaveBeenCalledWith("copy");
  delete (document as unknown as Record<string, unknown>).execCommand;
});

describe("the address bar per the design", () => {
  const props = (over: Partial<ComponentProps<typeof BrowserChrome>> = {}): ComponentProps<typeof BrowserChrome> => ({
    tabs: initial, activeId: "one", address: "https://example.test", onAddress: noop, onAddressFocus: noop, onNavigate: noop,
    onBack: noop, onForward: noop, onReload: noop, onSelect: noop, onCloseTab: noop, onNewTab: noop, onTabDrag: noop,
    chatOpen: false, onToggleChat: noop, split: false, onArrange: noop, onMosaics: noop, menuOpen: false, onMenu: noop,
    onBookmarks: noop, onAppearance: noop, onPreferences: noop, onInspect: noop, onCloseBrowser: noop, ...over,
  });
  const render = (over: Partial<ComponentProps<typeof BrowserChrome>> = {}) => act(async () => root.render(<BrowserChrome {...props(over)}/>));

  it("leads the field with a lock on https, a search glyph on the new tab, and marks a dev server", async () => {
    await render();
    expect(host.querySelector(".rb-address-icon svg")?.classList.contains("lucide-lock")).toBe(true);
    expect(host.querySelector(".rb-address-status")).toBeNull();
    await render({ address: "http://localhost:5173/plan", devServerPorts: [5173] });
    expect(host.querySelector(".rb-address-icon svg")?.classList.contains("lucide-globe")).toBe(true);
    expect(host.querySelector(".rb-address-status")?.textContent).toBe("dev server");
    // A loopback port the Localhost scan does not list is no dev server (the
    // re-walk's refused 127.0.0.1:1), and nor is anything before a scan.
    await render({ address: "http://127.0.0.1:1", devServerPorts: [5173] });
    expect(host.querySelector(".rb-address-status")).toBeNull();
    await render({ address: "http://localhost:5173/plan" });
    expect(host.querySelector(".rb-address-status")).toBeNull();
    await render({ address: "http://localhost:5173/plan", devServerPorts: [5173] });
    await render({ address: "", newTab: true });
    expect(host.querySelector(".rb-address-icon svg")?.classList.contains("lucide-search")).toBe(true);
    expect(host.querySelector<HTMLButtonElement>('[aria-label="Back"]')!.disabled).toBe(true);
    expect(host.querySelector<HTMLButtonElement>('[aria-label="Forward"]')!.disabled).toBe(true);
    expect(host.querySelector<HTMLButtonElement>('[aria-label="Reload page"]')!.disabled).toBe(false);
  });

  it("names the chat Page chat, pressed while it is open", async () => {
    await render({ chatOpen: true });
    const chat = host.querySelector<HTMLButtonElement>(".rb-chat-toggle")!;
    expect(chat.getAttribute("aria-label")).toBe("Page chat");
    expect(chat.textContent).toBe("Page chat");
    expect(chat.getAttribute("aria-pressed")).toBe("true");
  });

  it("puts Research missions and One discussion across tabs in the page menu", async () => {
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    const onResearch = vi.fn(), onToggleLinked = vi.fn();
    await render({ menuOpen: true, onResearch, linked: true, onToggleLinked });
    const items = [...document.querySelectorAll<HTMLButtonElement>('[role="menu"][aria-label="Page menu"] button')];
    const research = items.find((b) => b.textContent === "Research missions…")!;
    const linked = items.find((b) => b.textContent?.startsWith("One discussion across tabs"))!;
    expect(linked.getAttribute("role")).toBe("menuitemradio");
    expect(linked.getAttribute("aria-checked")).toBe("true");
    await act(async () => research.click()); expect(onResearch).toHaveBeenCalledOnce();
    await render({ menuOpen: true, onResearch, linked: true, onToggleLinked });
    await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[role="menu"] button')].find((b) => b.textContent?.startsWith("One discussion"))!.click());
    expect(onToggleLinked).toHaveBeenCalledOnce();
  });
});

describe("Copy address", () => {
  const button = () => host.querySelector<HTMLButtonElement>('[aria-label="Copy address"]');
  const bar = (over: Partial<ComponentProps<typeof BrowserChrome>>) => act(async () => root.render(<BrowserChrome tabs={[{ id: "p", browseId: "p", title: "Splat", url: "https://example.test/a%20b?q=1#two" }]} activeId="p" address="something typed" onAddress={noop} onAddressFocus={noop} onNavigate={noop} onBack={noop} onForward={noop} onReload={noop} onSelect={noop} onCloseTab={noop} onNewTab={noop} onTabDrag={noop} chatOpen={false} onToggleChat={noop} split={false} onArrange={noop} onMosaics={noop} menuOpen={false} onMenu={noop} onBookmarks={noop} onAppearance={noop} onPreferences={noop} onInspect={noop} onCloseBrowser={noop} {...over}/>));
  const press = () => act(async () => button()!.click());

  it("copies where the page is, not what is typed, and says so for a moment", async () => {
    vi.useFakeTimers();
    try {
      const writeText = vi.fn(async () => {});
      vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
      await bar({});
      await press();
      expect(writeText).toHaveBeenCalledWith("https://example.test/a%20b?q=1#two");
      expect(button()!.textContent).toBe("Copied ✓");
      await act(async () => vi.advanceTimersByTime(1500));
      expect(button()!.textContent).toBe("");
    } finally { vi.useRealTimers(); }
  });
  it("leaves the caret in the box, and stops saying Copied on another page", async () => {
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText: async () => {} } });
    await bar({});
    const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    button()!.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    await press();
    await bar({ tabs: [{ id: "p", browseId: "p", title: "Next", url: "https://example.test/next" }] });
    expect(button()!.textContent).toBe("");
  });
  it("reports a refused copy, and claims nothing", async () => {
    const onPageCopyError = vi.fn();
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText: async () => { throw new Error("denied"); } } });
    await bar({ onPageCopyError });
    await press();
    expect(onPageCopyError).toHaveBeenCalledOnce();
    expect(button()!.textContent).toBe("");
  });
  it("is absent on the new-tab page, which has no address", async () => {
    await bar({ newTab: true, address: "", tabs: [{ id: "p", browseId: "p", title: "New tab", url: "redline:newtab" }] });
    expect(button()).toBeNull();
  });
});
