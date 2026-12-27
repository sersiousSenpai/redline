// SPDX-License-Identifier: Apache-2.0
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const { turn } = vi.hoisted(() => ({ turn: { messages: [] as { id: string; role: string; body: string; status: string }[], queue: [], liveText: "A long reply. ".repeat(500), status: "streaming", startedAt: 1_000, loaded: true,
  send: vi.fn(), cancel: vi.fn(), unqueue: vi.fn(), meter: null, activity: [], meters: {} } }));
vi.mock("../hooks/useAgentTurn", () => ({ useAgentTurn: () => turn }));
vi.mock("../hooks/useStickToBottom", () => ({ useStickToBottom: () => ({ ref: { current: null }, onScroll: () => {}, stick: () => {} }) }));
vi.mock("../audio/useReadAloud", () => ({ useReadAloud: () => ({ speaking: false, stop: () => {} }) }));
vi.mock("../lib/dictationComposer", () => ({ useDictationComposer: () => ({ listening: false, toggle: () => {} }) }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: async () => [] }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("./MarkdownView", () => ({ MarkdownView: () => null }));
vi.mock("./StreamingText", () => ({ StreamingText: ({ text }: { text: string }) => <div>{text}</div> }));
import { ChatRoom } from "./ChatRoom";
import { FRONT_DOOR_TEXT_KEY } from "../lib/frontDoor";
import { writeSharedDraft } from "../hooks/useSharedDraft";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root, host: HTMLDivElement;
beforeEach(() => {
  localStorage.clear();
  turn.status = "streaming"; turn.messages = [];
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
async function render() {
  await act(async () => root.render(<ChatRoom companionId="carried-chat" onSelectChat={() => {}} onDeleted={() => {}} cwd={null} onClose={() => {}} />));
}

describe("Home chat containment", () => {
  it("keeps usage on the title's ⋯ and does not navigate history when it opens", async () => {
    const onSelectChat = vi.fn();
    await act(async () => root.render(<ChatRoom companionId="saved-chat" cwd={null}
      onSelectChat={onSelectChat} onDeleted={() => {}} onClose={() => {}}/>));
    // Chats ▾ is the one way to a new chat: never a second one in the box.
    expect([...host.querySelectorAll("[data-chat-composer] button")].some(button => /New chat/.test(button.textContent ?? ""))).toBe(false);
    const more = host.querySelector<HTMLButtonElement>('[data-chat-toolbar] [aria-label="Chat options"]')!;
    await act(async () => more.click());
    const rows = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
    expect(rows.map(row => row.querySelector("strong")!.textContent)).toEqual(["Read replies aloud", "Activity and usage", "Edit the brief…", "Rename…", "Delete…"]);
    await act(async () => rows[1].click());
    expect(host.querySelector('[role="dialog"][aria-label="Activity and usage"]')).not.toBeNull();
    expect(host.textContent).toContain("operations in this conversation");
    expect(onSelectChat).not.toHaveBeenCalled();
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Close activity"]')!.click());
    expect(host.querySelector('[role="dialog"][aria-label="Activity and usage"]')).toBeNull();
    expect(document.activeElement).toBe(more);
  });

  it("keeps the scrolling reply separate from the fixed composer, with no strip between them", async () => {
    await render();
    const room = host.querySelector<HTMLElement>("[data-chat-room]")!;
    const messages = host.querySelector<HTMLElement>("[data-chat-messages]")!;
    const composer = host.querySelector<HTMLElement>(".rl-compact-dock")!;
    expect(room.classList.contains("overflow-hidden")).toBe(true);
    expect(room.classList.contains("min-w-0")).toBe(true);
    expect(messages.style.overflowY).toBe("auto");
    expect(messages.style.minHeight).toBe("0");
    expect(messages.style.flexBasis).toBe("0%");
    expect(composer.querySelector("[data-chat-composer] textarea")).not.toBeNull();
    expect(composer.parentElement).toBe(room);
    // The turn's status is the reply's own tail, inside the scroller: nothing
    // between the thread and the composer takes height from the thread.
    expect(host.querySelector("[data-chat-progress]")).toBeNull();
    expect(messages.querySelector("[data-reply] [role=status]")).not.toBeNull();
    expect(composer.previousElementSibling).toBe(messages);
    expect(messages.querySelector("textarea")).toBeNull();
  });

  it("holds a plan until the reply is done, and goes back to Chat once it is sent", async () => {
    turn.messages = [{ id: "reply", role: "assistant", body: "A complete reply", status: "complete" }];
    const onPlan = vi.fn();
    const renderPlanning = () => root.render(<ChatRoom companionId="carried-chat" onSelectChat={() => {}} onDeleted={() => {}} cwd={null} onClose={() => {}} onPlan={onPlan} />);
    await act(async () => renderPlanning());
    const mode = () => host.querySelector<HTMLButtonElement>('[data-chat-composer] [data-chip="mode"]')!;
    await act(async () => mode().click());
    // The mode menu is a popover out of the card: a pick applies and closes.
    await act(async () => [...document.body.querySelectorAll<HTMLButtonElement>(':scope > [role="menu"] [role="menuitemradio"]')].find(button => button.textContent?.startsWith("Plan"))!.click());
    expect(document.body.querySelector(':scope > [role="menu"]')).toBeNull();
    expect(mode().textContent).toContain("Plan");
    // With the box empty the one button is Stop; an instruction makes it
    // queue the plan behind the reply.
    const send = () => host.querySelector<HTMLButtonElement>("[data-chat-composer] .rl-fd-go")!;
    expect(send().dataset.state).toBe("stop");
    await act(async () => writeSharedDraft("rl.chatDraft.carried-chat", "Keep it small"));
    expect(send().dataset.state).toBe("queue");
    await act(async () => send().click());
    // What is typed next is for this chat, not a second plan.
    expect(mode().textContent).toContain("Chat");
    expect(host.querySelector('[aria-label="Queued messages"]')?.textContent).toContain("Keep it small");
    expect(onPlan).not.toHaveBeenCalled();
    turn.status = "idle";
    await act(async () => renderPlanning());
    expect(onPlan).toHaveBeenCalledOnce();
    expect(onPlan.mock.calls[0][0]).toMatchObject({ companionId: "carried-chat", instruction: "Keep it small" });
  });

  it("two chats side by side keep their own words, and Home keeps its sentence", async () => {
    turn.status = "idle";
    // Unsent words from before the change, only on disk as after an upgrade.
    localStorage.setItem("rl.chatDraft.upgraded-chat", JSON.stringify("Previous chat draft"));
    writeSharedDraft(FRONT_DOOR_TEXT_KEY, "Original launch draft");
    const room = (id: string) => <div data-side={id}><ChatRoom companionId={id} cwd={null} onSelectChat={() => {}} onDeleted={() => {}} onClose={() => {}}/></div>;
    await act(async () => root.render(<>{room("upgraded-chat")}{room("other-chat")}</>));
    const box = (id: string) => host.querySelector<HTMLTextAreaElement>(`[data-side="${id}"] [data-chat-composer] textarea`)!;
    expect(box("upgraded-chat").value).toBe("Previous chat draft");
    expect(box("other-chat").value).toBe("");
    await act(async () => writeSharedDraft("rl.chatDraft.other-chat", "Something else"));
    expect(box("other-chat").value).toBe("Something else");
    expect(box("upgraded-chat").value).toBe("Previous chat draft");
    window.dispatchEvent(new Event("pagehide"));
    expect(localStorage.getItem("rl.chatDraft.upgraded-chat")).toBe(JSON.stringify("Previous chat draft"));
    expect(localStorage.getItem(FRONT_DOOR_TEXT_KEY)).toBe(JSON.stringify("Original launch draft"));
  });
});
