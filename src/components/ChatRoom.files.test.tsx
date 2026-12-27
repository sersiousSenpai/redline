// SPDX-License-Identifier: Apache-2.0
// Files given to a chat: dropped anywhere on it or pasted into its box, kept
// as the chat's own, shown as pictures before and after the send, and sent
// with or without words.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const { turn, native, calls, saves } = vi.hoisted(() => ({
  turn: { messages: [] as { id: string; role: string; body: string; status: string }[], queue: [] as { id: string; body: string }[], liveText: "", status: "idle", startedAt: null, loaded: true,
    send: vi.fn(), cancel: vi.fn(), unqueue: vi.fn(), meter: null, activity: [], meters: {} },
  native: new Set<(event: { payload: { type: string; paths?: string[]; position?: { x: number; y: number } } }) => void>(),
  calls: [] as { cmd: string; args: Record<string, string> }[],
  saves: { hold: null as Promise<void> | null, fail: null as string | null },
}));
vi.mock("../hooks/useAgentTurn", () => ({ useAgentTurn: () => turn }));
vi.mock("../hooks/useStickToBottom", () => ({ useStickToBottom: () => ({ ref: { current: null }, onScroll: () => {}, stick: () => {} }) }));
vi.mock("../audio/useReadAloud", () => ({ useReadAloud: () => ({ speaking: false, stop: () => {}, warm: () => {} }) }));
vi.mock("../lib/dictationComposer", () => ({ useDictationComposer: () => ({ listening: false, toggle: () => {} }) }));
vi.mock("@tauri-apps/api/webview", () => ({ getCurrentWebview: () => ({ onDragDropEvent: async (fn: never) => { native.add(fn); return () => native.delete(fn); } }) }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, args: Record<string, string>) => {
    calls.push({ cmd, args });
    if (cmd === "import_attachment") return { path: `/data/${args.sessionId}/${args.srcPath.split("/").pop()}` };
    if (cmd === "save_attachment") { await saves.hold; if (saves.fail) throw saves.fail; return { path: `/data/${args.sessionId}/${args.filename}` }; }
    if (cmd === "read_file_base64") return { data: "AAAA" };
    return cmd === "companion_list" || cmd === "companion_graduations" || cmd === "companion_changes" ? [] : null;
  },
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("./MarkdownView", () => ({ MarkdownView: ({ body }: { body: string }) => <div>{body}</div> }));
vi.mock("./StreamingText", () => ({ StreamingText: () => null }));
import "./ComposerFiles"; // Loaded on use; here before the first render.
import { ChatRoom } from "./ChatRoom";
import { registerFileDropTarget } from "../lib/nativeFileDrop";
import { writeSharedDraft } from "../hooks/useSharedDraft";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root, host: HTMLDivElement;
const original = document.elementsFromPoint;
beforeEach(() => {
  localStorage.clear();
  calls.length = 0;
  saves.hold = saves.fail = null;
  Object.assign(turn, { messages: [], queue: [], status: "idle" });
  turn.send.mockReset();
  vi.spyOn(console, "debug").mockImplementation(() => {});
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
});
afterEach(async () => {
  document.elementsFromPoint = original;
  await act(async () => { for (const id of ["c1", "c2"]) for (const part of ["Draft", "Files"]) writeSharedDraft(`rl.chat${part}.${id}`, ""); root.unmount(); });
  host.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks();
});
const room = (id: string) => <div key={id} data-side={id}><ChatRoom companionId={id} cwd={null} onSelectChat={() => {}} onDeleted={() => {}} onClose={() => {}}/></div>;
const settle = () => act(async () => { for (let i = 0; i < 6; i++) await new Promise((resolve) => setTimeout(resolve, 2)); });
/** The code that keeps a file loads with the first one, however busy the machine is. */
const kept = (paths: string[], id = "c1") => vi.waitFor(() => expect(held(id)).toEqual(paths));
const render = async (...ids: string[]) => { await act(async () => root.render(<>{ids.map(room)}</>)); await settle(); };
const drag = (type: string, over: () => Element[], paths?: string[]) => {
  document.elementsFromPoint = () => over();
  return act(async () => native.forEach((fn) => fn({ payload: { type, paths, position: { x: 5, y: 5 } } })));
};
const side = (id: string) => host.querySelector<HTMLElement>(`[data-side="${id}"]`)!;
const roomOf = (id: string) => side(id).querySelector<HTMLElement>("[data-chat-room]")!;
const box = (id = "c1") => side(id).querySelector<HTMLTextAreaElement>("[data-chat-composer] textarea")!;
const held = (id = "c1") => [...side(id).querySelectorAll("[data-chat-composer] .rl-file, [data-chat-composer] .rl-file-picture")].map((el) => el.getAttribute("title"));
const enter = () => act(async () => void box().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })));
const paste = async (data: { files?: File[]; text?: string }) => {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: { items: (data.files ?? []).map((file) => ({ kind: "file", getAsFile: () => file })), getData: (type: string) => (type === "text/plain" ? data.text ?? "" : "") } });
  await act(async () => void box().dispatchEvent(event));
  return event;
};
const SHOT = "/var/folders/9x/T/TemporaryItems/NSIRD_screencaptureui_a/Screenshot 1.png";

describe("files in a chat", () => {
  it("takes a drop anywhere on the conversation, shows where it lands, and keeps its own copy", async () => {
    await render("c1", "c2");
    const thread = () => [side("c1").querySelector("[data-chat-messages]")!];
    await drag("over", thread);
    expect(roomOf("c1").classList.contains("is-drop-target")).toBe(true);
    expect(roomOf("c1").dataset.fileDropRoom).toBe("Drop to add to this chat");
    expect(roomOf("c2").classList.contains("is-drop-target")).toBe(false);
    await drag("drop", thread, [SHOT]);
    await kept(["/data/chat-c1/Screenshot 1.png"]);
    await settle();
    expect(roomOf("c1").classList.contains("is-drop-target")).toBe(false);
    expect(calls.find((c) => c.cmd === "import_attachment")?.args).toEqual({ sessionId: "chat-c1", srcPath: SHOT });
    expect(held()).toEqual(["/data/chat-c1/Screenshot 1.png"]);
    expect(side("c1").querySelector<HTMLImageElement>("[data-chat-composer] img")!.src).toBe("data:image/png;base64,AAAA");
    // The other chat, open beside it, has none of it.
    expect(held("c2")).toEqual([]);
    // On disk by the time the app is gone.
    window.dispatchEvent(new Event("pagehide"));
    expect(JSON.parse(localStorage.getItem("rl.chatFiles.c1")!)).toBe("/data/chat-c1/Screenshot 1.png");
    expect(JSON.parse(localStorage.getItem("rl.chatFiles.c2") ?? '""')).toBe("");
    await act(async () => side("c1").querySelector<HTMLButtonElement>('[aria-label="Remove Screenshot 1.png"]')!.click());
    expect(held()).toEqual([]);
  });

  it("leaves a drop to the comment box or the terminal that is over it", async () => {
    await render("c1");
    const thread = side("c1").querySelector("[data-chat-messages]")!;
    const comment = thread.appendChild(document.createElement("div"));
    const terminal = host.appendChild(document.createElement("div"));
    const [onComment, onTerminal] = [vi.fn(), vi.fn()];
    const off = [registerFileDropTarget(comment, onComment), registerFileDropTarget(terminal, onTerminal)];
    try {
      await drag("over", () => [comment, thread]);
      expect(roomOf("c1").classList.contains("is-drop-target")).toBe(false);
      await drag("drop", () => [comment, thread], ["/a.png"]);
      await drag("drop", () => [terminal, thread], ["/b.png"]);
      await settle();
      expect(onComment).toHaveBeenCalledWith(["/a.png"]);
      expect(onTerminal).toHaveBeenCalledWith(["/b.png"]);
      expect(held()).toEqual([]);
    } finally { off.forEach((fn) => fn()); comment.remove(); terminal.remove(); }
  });

  it("sends a picture with no words, and shows it in the message again after a restart", async () => {
    await render("c1");
    await drag("drop", () => [roomOf("c1")], [SHOT]);
    await settle();
    expect(side("c1").querySelector<HTMLButtonElement>(".rl-fd-go")!.getAttribute("aria-disabled")).toBeNull();
    await enter();
    const sent = "Context:\n- /data/chat-c1/Screenshot 1.png";
    expect(turn.send).toHaveBeenCalledWith(sent, expect.objectContaining({ localBody: sent }));
    expect(held()).toEqual([]);
    // Read back from the store by a new room.
    turn.messages = [{ id: "u1", role: "user", body: sent, status: "complete" }, { id: "u2", role: "user", body: `What is this?\n\n${sent}`, status: "complete" }];
    await act(async () => root.unmount());
    root = createRoot(host);
    await render("c1");
    await settle();
    const cards = [...side("c1").querySelectorAll("[data-user-turn]")];
    expect(cards.map((card) => card.querySelector("img")?.alt)).toEqual(["Screenshot 1.png", "Screenshot 1.png"]);
    expect(cards.map((card) => card.textContent)).toEqual(["", "What is this?"]);
  });

  it("pastes a picture, and pastes text as text", async () => {
    await render("c1");
    expect((await paste({ text: "just words" })).defaultPrevented).toBe(false);
    expect((await paste({ text: "Q1 40", files: [new File(["x"], "image.png", { type: "image/png" })] })).defaultPrevented).toBe(false);
    await settle();
    expect(held()).toEqual([]);
    expect((await paste({ files: [new File(["x"], "image.png", { type: "image/png" })] })).defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(held()).toEqual(["/data/chat-c1/image.png"]));
  });

  it("⏎ straight after ⌘V waits for the picture rather than leaving it behind", async () => {
    let done = () => {};
    saves.hold = new Promise((resolve) => { done = resolve; });
    await render("c1");
    await act(async () => writeSharedDraft("rl.chatDraft.c1", "Why is this red?"));
    await paste({ files: [new File(["x"], "image.png", { type: "image/png" })] });
    await enter();
    expect(turn.send).not.toHaveBeenCalled();
    done();
    await vi.waitFor(() => expect(turn.send).toHaveBeenCalledTimes(1));
    expect(turn.send.mock.calls[0][0]).toBe("Why is this red?\n\nContext:\n- /data/chat-c1/image.png");
    expect(box().value).toBe("");
  });

  it("a picture that can't be saved keeps the waiting message in the box", async () => {
    let done = () => {};
    saves.hold = new Promise((resolve) => { done = resolve; });
    saves.fail = "that file is larger than the 16 MB attachment limit";
    await render("c1");
    await act(async () => writeSharedDraft("rl.chatDraft.c1", "Make it look like this"));
    await paste({ files: [new File(["x"], "huge.png", { type: "image/png" })] });
    await enter();
    await act(async () => done());
    await settle();
    expect(turn.send).not.toHaveBeenCalled();
    expect(box().value).toBe("Make it look like this");
    // The notice's own code loads with the first one.
    await vi.waitFor(() => expect(side("c1").textContent).toContain("16 MB"));
  });

  it("⌥⏎ straight after ⌘V still steers the reply that is running", async () => {
    Object.assign(turn, { status: "streaming", messages: [{ id: "u0", role: "user", body: "hi", status: "complete" }] });
    let done = () => {};
    saves.hold = new Promise((resolve) => { done = resolve; });
    await render("c1");
    await act(async () => writeSharedDraft("rl.chatDraft.c1", "Look here"));
    await paste({ files: [new File(["x"], "image.png", { type: "image/png" })] });
    await act(async () => void box().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", altKey: true, bubbles: true, cancelable: true })));
    done();
    await vi.waitFor(() => expect(turn.send).toHaveBeenCalledTimes(1));
    expect(turn.send.mock.calls[0][1]).toMatchObject({ steer: true });
  });

  it("a picture still being saved when you open another chat is there when you come back", async () => {
    let done = () => {};
    saves.hold = new Promise((resolve) => { done = resolve; });
    await render("c1");
    await paste({ files: [new File(["x"], "image.png", { type: "image/png" })] });
    await render("c2");
    await act(async () => done());
    await settle();
    expect(held("c2")).toEqual([]);
    await render("c1");
    expect(held()).toEqual(["/data/chat-c1/image.png"]);
  });

  it("a queued message reads by its words or its file's name, and × gives both back", async () => {
    Object.assign(turn, { status: "streaming", messages: [{ id: "u0", role: "user", body: "hi", status: "complete" }], queue: [{ id: "q1", body: "Context:\n- /data/chat-c1/a.png" }] });
    turn.unqueue.mockResolvedValue("And this\n\nContext:\n- /data/chat-c1/a.png");
    await render("c1");
    expect(side("c1").querySelector(".rl-queue-preview")!.textContent).toBe("a.png");
    await act(async () => writeSharedDraft("rl.chatDraft.c1", "typing"));
    await act(async () => side("c1").querySelector<HTMLButtonElement>(".rl-queue-pill")!.click());
    await act(async () => side("c1").querySelector<HTMLButtonElement>('[aria-label="Unqueue a.png"]')!.click());
    expect(box().value).toBe("And this\n\ntyping");
    expect(held()).toEqual(["/data/chat-c1/a.png"]);
  });

  it("re-warms the agent once it has a folder to read", async () => {
    await render("c1");
    const warms = () => calls.filter((c) => c.cmd === "companion_prewarm").length;
    const before = warms();
    await drag("drop", () => [roomOf("c1")], [SHOT]);
    await settle();
    expect(warms()).toBe(before + 1);
  });
});
