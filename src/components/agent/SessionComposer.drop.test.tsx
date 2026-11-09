// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ drop: null as null | ((paths: string[]) => void) }));
vi.mock("../../hooks/useFileDropTarget", () => ({ useFileDropTarget: (_ref: unknown, drop: (paths: string[]) => void) => { mocks.drop = drop; } }));
vi.mock("../../lib/dictationComposer", () => ({ useDictationComposer: () => ({ listening: false, toggle: () => {} }) }));
vi.mock("../../hooks/useModelCatalogs", () => ({ useModelCatalogs: () => ({ catalogs: {}, errors: {}, request: () => {} }) }));
import { SessionComposer } from "./SessionComposer";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("keeps removable deduplicated file chips until a typed message sends its Context list", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const send = vi.fn();
  try {
    await act(async () => root.render(<SessionComposer terminalId="term" sessionId="session" harness="claude" layout="panel" mode={null} model={null} working={false} placeholder="Message" onSend={send} onStop={() => {}} onShowTerminal={() => {}} />));
    await act(async () => mocks.drop?.(["/tmp/a b.txt", "/tmp/a b.txt", "/tmp/remove.txt"]));
    expect(host.querySelectorAll(".rl-convo-attachment")).toHaveLength(2);
    const field = host.querySelector("textarea")!;
    await act(async () => field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    expect(send).not.toHaveBeenCalled();
    expect(host.querySelectorAll(".rl-convo-attachment")).toHaveLength(2);
    await act(async () => (host.querySelector('[aria-label="Remove /tmp/remove.txt"]') as HTMLButtonElement).click());
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, "Read this");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    expect(send).toHaveBeenCalledWith("Read this\n\nContext:\n- /tmp/a b.txt");
    expect(field.value).toBe("");
    expect(host.querySelectorAll(".rl-convo-attachment")).toHaveLength(0);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
