// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { JoinDialog } from "./JoinDialog";
import { hasChildOverlay } from "./MonochatIsland";

// Someone with no plan of their own joins from Home, where the caret can have
// the door open over the whole window.
describe("joining from Home", () => {
  let host: HTMLDivElement;
  let root: Root;
  const onClose = vi.fn();

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    onClose.mockClear();
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    act(() => root.render(<JoinDialog defaultDisplayName="Imani" onJoin={vi.fn()} onClose={onClose} />));
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it("sits above the door, which leaves the keyboard to it", () => {
    const layer = host.firstElementChild as HTMLElement;
    const door = readFileSync("src/components/MonochatIsland.css", "utf8").match(/\.rl-frontdoor-focus\[data-open="true"\][^{]*\{ z-index: (\d+)/);
    expect(Number(layer.style.zIndex)).toBeGreaterThan(Number(door![1]));
    expect(hasChildOverlay()).toBe(true);
    expect(document.activeElement?.tagName).toBe("TEXTAREA");
  });

  it("Esc closes it, and nothing underneath hears the key", () => {
    const under = vi.fn();
    window.addEventListener("keydown", under);
    act(() => { document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
    window.removeEventListener("keydown", under);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(under).not.toHaveBeenCalled();
  });
});
