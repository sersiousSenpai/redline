// SPDX-License-Identifier: Apache-2.0
// Every other chat takes files the way the chat room does (ChatRoom.files):
// dropped anywhere on it or pasted into its box, kept under its own name,
// shown as a picture, and sent with no words. Each keeps its own box.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Mission } from "../types";
const { turn, native, calls } = vi.hoisted(() => ({
  turn: { messages: [] as Record<string, unknown>[], queue: [], liveText: "", status: "idle", startedAt: null, loaded: true, meter: null, activity: [], meters: {}, retrying: false, steerNotice: null,
    send: vi.fn(), cancel: vi.fn(), unqueue: vi.fn(), clear: vi.fn(), steer: vi.fn(), promote: vi.fn() },
  native: new Set<(event: { payload: { type: string; paths?: string[]; position?: { x: number; y: number } } }) => void>(),
  calls: [] as { cmd: string; args: Record<string, string> }[],
}));
vi.mock("../hooks/useAgentTurn", () => ({ useAgentTurn: () => turn }));
vi.mock("../lib/dictationComposer", () => ({ useDictationComposer: () => ({ listening: false, toggle: () => {} }) }));
vi.mock("@tauri-apps/api/webview", () => ({ getCurrentWebview: () => ({ onDragDropEvent: async (fn: never) => { native.add(fn); return () => native.delete(fn); } }) }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, args: Record<string, string>) => {
    calls.push({ cmd, args });
    if (cmd === "import_attachment") return { path: `/data/${args.sessionId}/${args.srcPath.split("/").pop()}` };
    if (cmd === "save_attachment") return { path: `/data/${args.sessionId}/${args.filename}` };
    if (cmd === "read_file_base64") return { data: "AAAA" };
    if (cmd === "browser_take_thumbnail") return { path: "/app/thumbs/chat-x.png", pixelWidth: 40, pixelHeight: 20 };
    return [];
  },
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("./MarkdownView", () => ({ MarkdownView: ({ body }: { body: string }) => createElement("div", null, body) }));
import { BrowserChat } from "./BrowserChat";
import { MissionChat } from "./MissionChat";
import { ReviewThread } from "./ReviewThread";
import { DraftThread } from "./DrafterSidecar";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const noop = () => {};
const mission = { missionId: "m1", title: "Splats", goal: "Compare", createdAt: 1, updatedAt: 1, status: "active" } as unknown as Mission;
const CHATS = [
  { name: "the page chat", owner: "browse-b1", render: () => createElement(BrowserChat, { conversation: { kind: "current", browseId: "b1", targetLabel: "browser-b1", targetBrowseId: "b1", targetTitle: "Page", targetUrl: "https://page.test", targetNumber: 1, scope: "following-tabs", anchoredFrom: null }, workspace: "regular", onClose: noop, repo: { path: null }, projectOptions: [], onRepo: noop, onRepoSettled: noop, places: { kept: {}, elsewhere: [] }, onNewChat: noop, onOpenChat: noop, onToggleKept: noop }) },
  { name: "the mission chat", owner: "mission-m1", render: () => createElement(MissionChat, { mission, findings: [], onClose: noop, onRemoveFinding: noop, onEditGoal: noop }) },
  { name: "a draft's discussion", owner: "draft-d1", render: () => createElement(DraftThread, { draftId: "d1", commentId: "c1" }) },
  { name: "a code review's discussion", owner: "review-r1", render: () => createElement(ReviewThread, { reviewId: "r1", annotationId: "a1" }) },
];

let root: Root, host: HTMLDivElement;
const original = document.elementsFromPoint;
const NativeImage = globalThis.Image;
beforeEach(() => {
  localStorage.clear();
  calls.length = 0;
  turn.messages = [];
  turn.send.mockReset();
  vi.spyOn(console, "debug").mockImplementation(() => {});
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  // jsdom loads no pictures: every one is 40×20.
  vi.stubGlobal("Image", class { naturalWidth = 40; naturalHeight = 20; onload: (() => void) | null = null; set src(_: string) { queueMicrotask(() => this.onload?.()); } });
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
});
afterEach(async () => {
  document.elementsFromPoint = original;
  await act(async () => root.unmount());
  host.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks();
  globalThis.Image = NativeImage;
});
const settle = () => act(async () => { for (let i = 0; i < 6; i++) await new Promise((resolve) => setTimeout(resolve, 2)); });
const field = () => [...host.querySelectorAll("textarea")].pop()!;
const pictures = () => [...host.querySelectorAll<HTMLImageElement>(".rl-file-picture img")].filter((img) => !img.closest("[data-user-turn]"));
const enter = () => act(async () => void field().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })));
const type = (text: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field(), text);
  field().dispatchEvent(new Event("input", { bubbles: true }));
});

describe.each(CHATS)("$name", ({ owner, render }) => {
  const area = () => host.querySelector<HTMLElement>("[data-file-drop-room]")!;
  const drop = async (paths: string[]) => {
    document.elementsFromPoint = () => [area().firstElementChild!];
    await act(async () => native.forEach((fn) => fn({ payload: { type: "drop", paths, position: { x: 5, y: 5 } } })));
    await settle();
  };

  it("takes a screenshot dropped anywhere on it, and sends it with no words", async () => {
    await act(async () => root.render(render()));
    document.elementsFromPoint = () => [area().firstElementChild!];
    await act(async () => native.forEach((fn) => fn({ payload: { type: "over", position: { x: 5, y: 5 } } })));
    expect(area().classList.contains("is-drop-target")).toBe(true);
    await drop(["/var/folders/x/T/TemporaryItems/shot.png"]);
    expect(calls.find((c) => c.cmd === "import_attachment")?.args.sessionId).toBe(owner);
    expect(pictures().map((img) => img.alt)).toEqual(["shot.png"]);
    // The words are typed beside it, never over it.
    expect(field().value).toBe("");
    await enter();
    expect(turn.send).toHaveBeenCalledTimes(1);
    expect(turn.send.mock.calls[0][0]).toContain(`/data/${owner}/shot.png`);
    expect(pictures()).toEqual([]);
  });

  it("pastes a picture beside what is typed, and × takes only the picture", async () => {
    await act(async () => root.render(render()));
    await type("Why is this off? ");
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: { items: [{ kind: "file", getAsFile: () => new File(["x"], "image.png", { type: "image/png" }) }], getData: () => "" } });
    await act(async () => void field().dispatchEvent(event));
    await vi.waitFor(() => expect(pictures()).toHaveLength(1));
    expect(field().value).toBe("Why is this off? ");
    await type("Why is this off?");
    expect(pictures()).toHaveLength(1);
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Remove image.png"]')!.click());
    expect(pictures()).toEqual([]);
    expect(field().value).toBe("Why is this off?");
    await enter();
  });

  it("shows a file that is no picture by its name", async () => {
    await act(async () => root.render(render()));
    await drop(["/Users/me/notes.md"]);
    expect(host.querySelector(".rl-file")?.textContent).toBe("notes.md");
    await enter();
    expect(turn.send.mock.calls[0][0]).toBe(`Context:\n- /data/${owner}/notes.md`);
  });

  it("shows what a stored message was sent with", async () => {
    turn.messages = [{ id: "u1", sessionId: "x", commentId: "x", role: "user", body: `Look\n\nContext:\n- /data/${owner}/shot.png`, status: "complete", createdAt: 1 }];
    await act(async () => root.render(render()));
    await settle();
    const card = host.querySelector("[data-user-turn]")!;
    expect(card.querySelector("img")?.alt).toBe("shot.png");
    expect(card.textContent).toBe("Look");
  });
});

it("a page screenshot is the page chat's own copy", async () => {
  await act(async () => root.render(CHATS[0].render()));
  await act(async () => host.querySelector<HTMLButtonElement>(".rb-capsule-plus")!.click());
  const shoot = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((row) => /screenshot/i.test(row.textContent ?? ""))!;
  await act(async () => shoot.click());
  await settle();
  expect(calls.find((c) => c.cmd === "import_attachment")?.args).toEqual({ sessionId: "browse-b1", srcPath: "/app/thumbs/chat-x.png" });
  await enter();
  expect(turn.send.mock.calls[0][0]).toContain("/data/browse-b1/chat-x.png, 40×20");
});
