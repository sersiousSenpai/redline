// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
import { act, createRef } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ drop: null as null | ((paths: string[]) => void), area: null as unknown }));
vi.mock("../../hooks/useFileDropTarget", () => ({ useFileDropTarget: (area: unknown, drop: (paths: string[]) => void) => { mocks.area = area; mocks.drop = drop; } }));
vi.mock("../../lib/dictationComposer", () => ({ useDictationComposer: () => ({ listening: false, toggle: () => {} }) }));
vi.mock("../../hooks/useModelCatalogs", () => ({ useModelCatalogs: () => ({ catalogs: {}, errors: {}, request: () => {} }) }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, args: { sessionId: string; srcPath: string }) =>
    cmd === "import_attachment" ? { path: `/data/${args.sessionId}/${args.srcPath.split("/").pop()}` } : cmd === "read_file_base64" ? { data: "AAAA" } : null,
}));
import { SessionComposer, type SessionComposerProps } from "./SessionComposer";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("takes files from the whole conversation, removes them, and sends them with or without words", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const send = vi.fn();
  const area = createRef<HTMLDivElement>();
  const render = (props: Partial<SessionComposerProps> = {}) => act(async () => root.render(<SessionComposer terminalId="term" sessionId="session" harness="claude" layout="panel" mode={null} model={null} projectPath="/w/din" working={false} placeholder="Message" area={area} onSend={send} onStop={() => {}} onShowTerminal={() => {}} {...props} />));
  const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
  const enter = () => act(async () => void host.querySelector("textarea")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  const files = () => [...host.querySelectorAll(".rl-file, .rl-file-picture")].map((el) => el.getAttribute("title"));
  try {
    await render();
    expect(mocks.area).toBe(area);
    await act(async () => mocks.drop?.(["/tmp2/a b.txt", "/tmp2/a b.txt", "/w/din/remove.txt"]));
    await settle();
    // The CLI can open these itself: they stay where they are.
    expect(files()).toEqual(["/tmp2/a b.txt", "/w/din/remove.txt"]);
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Remove remove.txt"]')!.click());
    const field = host.querySelector("textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, "Read this");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await enter();
    expect(send).toHaveBeenCalledWith("Read this\n\nContext:\n- /tmp2/a b.txt");
    expect(field.value).toBe("");
    expect(files()).toEqual([]);
    // Empty: nothing goes. A screenshot on its own is a message, and is
    // Redline's own copy, since macOS clears the one it was dragged from.
    await enter();
    expect(send).toHaveBeenCalledTimes(1);
    await act(async () => mocks.drop?.(["/var/folders/x/T/TemporaryItems/shot.png"]));
    await enter();
    await settle();
    expect(send).toHaveBeenLastCalledWith("Context:\n- /data/agent-term/shot.png");
    // Taken back out of the queue, it is a picture in the box again.
    await render({ restore: { text: "Look\n\nContext:\n- /data/agent-term/shot.png", nonce: 1 } });
    expect(field.value).toBe("Look");
    expect(files()).toEqual(["/data/agent-term/shot.png"]);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
