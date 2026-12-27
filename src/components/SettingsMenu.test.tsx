// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LiveSession } from "../collab/liveSession";
import MemoryDot from "./MemoryDot";
import { SettingsLinks, type SettingsLinksProps } from "./SettingsLinks";
import { SettingsMenu, settingsRow } from "./SettingsMenu";

const daemon = vi.hoisted(() => ({ status: {} as unknown, listeners: new Set<() => void>() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async (cmd: string) => (cmd === "memory_status" ? daemon.status : null)) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async (name: string, fn: () => void) => { if (name === "memory-changed") daemon.listeners.add(fn); return () => daemon.listeners.delete(fn); }) }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const gear = () => host.querySelector<HTMLButtonElement>('[data-tour="settings"] > button')!;
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

/** The menu with two of its rows' lazy controls; the other rows are empty. */
async function mount(Theme: ReturnType<typeof settingsRow<"ThemePicker">>, Mode: ReturnType<typeof settingsRow<"ModeToggle">>) {
  await act(async () => root.render(
    <SettingsMenu
      mode={<Mode mode="active" onChange={() => {}} />}
      theme={<Theme theme="aurora" onThemeChange={() => {}} />}
      font={null}
      lint={null}
      agents={null}
      surfaces={null}
      extensions={null}
      notifications={null}
    />,
  ));
}

// One file, one order: the first test opens before anything is warmed, and
// the rows' chunk is then in the module cache for the second.
describe("the settings rows' lazy chunk", () => {
  it("renders the rows once the chunk lands, on an open nothing warmed", async () => {
    await mount(settingsRow("ThemePicker"), settingsRow("ModeToggle"));
    await act(async () => gear().click());
    expect(host.querySelector('[aria-label="Settings"]')).not.toBeNull();
    expect(host.querySelector('[data-tour="theme"]')).toBeNull();
    await vi.waitFor(async () => {
      await settle();
      expect(host.querySelector('[data-tour="theme"]')).not.toBeNull();
    }, { timeout: 2000 });
    expect(host.querySelector('[data-tour="mode"]')).not.toBeNull();
  });

  it("warmed as the pointer reaches the gear, the first open renders its rows in the same commit", async () => {
    await mount(settingsRow("ThemePicker"), settingsRow("ModeToggle"));
    await act(async () => gear().dispatchEvent(new MouseEvent("pointerover", { bubbles: true })));
    await settle();
    act(() => gear().click());
    expect(host.querySelector('[data-tour="theme"]')).not.toBeNull();
    expect(host.querySelector('[data-tour="mode"]')).not.toBeNull();
  });
});

const OK = { chainOk: true, chainFirstBadSeq: null, deepCheck: null };
const BROKEN = { ...OK, deepCheck: { ok: false, checked: 11, firstBadSeq: 12, at: 0 } };

async function mountLinks(links: Omit<SettingsLinksProps, "go">) {
  await act(async () => root.render(
    <SettingsMenu
      mode={null} theme={null} font={null} lint={null} agents={null} surfaces={null} extensions={null} notifications={null}
      links={(go) => <SettingsLinks go={go} {...links} />}
      badge={<MemoryDot />}
    />,
  ));
  await settle();
}
const named = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;

describe("what the status bar carried, in Settings", () => {
  it("Memory opens its page, with the menu closed behind it", async () => {
    daemon.status = OK;
    const onOpenMemory = vi.fn();
    await mountLinks({ onOpenMemory });
    expect(host.querySelector("[data-memory-dot]")).toBeNull();
    await act(async () => gear().click());
    await act(async () => named("Open Memory").click());
    expect(onOpenMemory).toHaveBeenCalledOnce();
    expect(host.querySelector('[aria-label="Settings"]')).toBeNull();
    expect(document.activeElement).toBe(gear());
  });

  it("a failed check lights the gear and says so in the row; a later pass puts both out", async () => {
    vi.useFakeTimers();
    try {
      daemon.status = BROKEN;
      await act(async () => root.render(<SettingsMenu mode={null} theme={null} font={null} lint={null} agents={null} surfaces={null} extensions={null} notifications={null} links={(go) => <SettingsLinks go={go} onOpenMemory={() => {}} />} badge={<MemoryDot />} />));
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      const dot = host.querySelector<HTMLElement>("[data-memory-dot]")!;
      expect(dot.closest("button")).toBe(gear());
      expect(dot.title).toContain("Event 12 ");
      expect(dot.style.background).toBe("var(--color-warning)");
      await act(async () => gear().click());
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(host.textContent).toContain("Its integrity check failed");
      daemon.status = OK;
      await act(async () => { daemon.listeners.forEach((fn) => fn()); await vi.advanceTimersByTimeAsync(1_000); });
      expect(host.querySelector("[data-memory-dot]")).toBeNull();
      expect(host.textContent).not.toContain("Its integrity check failed");
    } finally {
      vi.useRealTimers();
    }
  });

  it("the live session: Join when in none; Show and Leave once joined, with no plan of your own open", async () => {
    daemon.status = OK;
    const live: LiveSession = {
      sharing: null, sharedRoom: null, joined: null, joinedRoom: null,
      onInvite: vi.fn(), onJoin: vi.fn(), onOpenJoined: vi.fn(), onLeave: vi.fn(), onStop: vi.fn(), onRevokePeer: vi.fn(),
    };
    await mountLinks({ live });
    await act(async () => gear().click());
    await act(async () => named("Join a live session").click());
    expect(live.onJoin).toHaveBeenCalledOnce();
    await mountLinks({ live: { ...live, joined: { key: "joined:s:0", title: "Auth plan", ownerName: "Ada", version: 1 } } });
    await act(async () => gear().click());
    expect(host.textContent).toContain("Joined Auth plan, shared by Ada");
    expect(named("Join a live session")).toBeNull();
    await act(async () => named("Leave the live session").click());
    expect(live.onLeave).toHaveBeenCalledOnce();
  });
});
