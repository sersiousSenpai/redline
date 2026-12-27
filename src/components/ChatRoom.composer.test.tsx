// SPDX-License-Identifier: Apache-2.0
// The chat's box is Home's, on the chat's own state: five controls, Home's
// modes in Home's words, a model that is the one the turn runs on, and a repo
// chip by the title that says "No repo" when there is none.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const { turn, cfg, calls, answers } = vi.hoisted(() => ({
  turn: { messages: [] as { id: string; role: string; body: string; status: string }[], queue: [], liveText: "", status: "idle", startedAt: null, loaded: true,
    send: vi.fn(), cancel: vi.fn(), unqueue: vi.fn(), meter: null, activity: [], meters: {} },
  cfg: { current: null as null | { buildSendArgs: (text: string, extra?: unknown) => Promise<Record<string, unknown>> } },
  calls: [] as { cmd: string; args: Record<string, unknown> }[],
  answers: {} as Record<string, unknown>,
}));
vi.mock("../hooks/useAgentTurn", () => ({ useAgentTurn: (config: typeof cfg.current) => { cfg.current = config; return turn; } }));
vi.mock("../hooks/useStickToBottom", () => ({ useStickToBottom: () => ({ ref: { current: null }, onScroll: () => {}, stick: () => {} }) }));
vi.mock("../audio/useReadAloud", () => ({ useReadAloud: () => ({ speaking: false, stop: () => {}, warm: () => {} }) }));
vi.mock("../lib/dictationComposer", () => ({ useDictationComposer: () => ({ listening: false, toggle: () => {} }) }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, args: Record<string, unknown>) => {
    calls.push({ cmd, args });
    if (cmd in answers) return answers[cmd];
    return cmd === "companion_list" || cmd === "companion_graduations" || cmd === "companion_changes" ? [] : null;
  },
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("./MarkdownView", () => ({ MarkdownView: ({ body }: { body: string }) => <div>{body}</div> }));
vi.mock("./StreamingText", () => ({ StreamingText: () => null }));
import { ChatRoom, type ChatRoomProps } from "./ChatRoom";
import { writeSharedDraft } from "../hooks/useSharedDraft";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root, host: HTMLDivElement;
const talked = [
  { id: "u1", role: "user", body: "Should the queue be a tray?", status: "complete" },
  { id: "a1", role: "assistant", body: "Yes, over the thread.", status: "complete" },
];
beforeEach(() => {
  localStorage.clear();
  calls.length = 0;
  for (const key of Object.keys(answers)) delete answers[key];
  turn.messages = [];
  turn.status = "idle";
  turn.send.mockReset();
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
});
afterEach(async () => {
  await act(async () => { writeSharedDraft("rl.chatDraft.c1", ""); root.unmount(); });
  host.remove(); vi.unstubAllGlobals();
});

const handlers = () => ({ onPlan: vi.fn(), onRun: vi.fn(), onDraft: vi.fn(), onDraftPrompt: vi.fn(), onWebsearch: vi.fn(() => true) });
async function render(props: Partial<ChatRoomProps> = {}) {
  await act(async () => root.render(<ChatRoom companionId="c1" onSelectChat={() => {}} onDeleted={() => {}} onClose={() => {}} {...props}/>));
}
const type = (text: string) => act(async () => writeSharedDraft("rl.chatDraft.c1", text));
const field = () => host.querySelector<HTMLTextAreaElement>("[data-chat-composer] textarea")!;
const mode = () => host.querySelector<HTMLButtonElement>('[data-chat-composer] [data-chip="mode"]')!;
const go = () => host.querySelector<HTMLButtonElement>("[data-chat-composer] .rl-fd-go")!;
const menuRows = () => [...document.body.querySelectorAll<HTMLButtonElement>(':scope > [role="menu"] .rl-composer-option')];
async function pick(label: string) {
  await act(async () => mode().click());
  await act(async () => menuRows().find(row => row.querySelector("strong")!.textContent === label)!.click());
}
const settle = async () => { for (let i = 0; i < 10; i++) await act(async () => { await new Promise(resolve => setTimeout(resolve)); }); };

describe("the chat's box", () => {
  it("is five controls, in order: +, the mode, the model, the mic, send", async () => {
    await render(handlers());
    const row = [...host.querySelectorAll<HTMLButtonElement>("[data-chat-composer] .rl-fd-tools button")];
    expect(row.map(button => button.title.split(" (")[0])).toEqual(["Attach files as context", "Switch mode", "⏎ launches on Claude", "Dictate", "Talk this through"]);
  });

  it("offers Home's modes in Home's words, and only those the shell can take", async () => {
    await render(handlers());
    await act(async () => mode().click());
    expect(menuRows().map(row => row.querySelector("strong")!.textContent)).toEqual(["Chat", "Plan", "Auto Build", "Draft Prompt", "Agent Websearch"]);
    await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    await render({ ...handlers(), onWebsearch: undefined });
    await act(async () => mode().click());
    expect(menuRows().map(row => row.querySelector("strong")!.textContent)).not.toContain("Agent Websearch");
  });

  it("⇧Tab walks the modes and comes back to Chat", async () => {
    await render(handlers());
    const seen: string[] = [];
    for (let i = 0; i < 5; i++) {
      await act(async () => { field().dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true })); });
      seen.push(mode().querySelector("span")!.textContent!);
    }
    expect(seen).toEqual(["Plan", "Auto Build", "Draft Prompt", "Agent Websearch", "Chat"]);
  });

  it("opens in Chat where the old build mode was stored, and never stores its way into Auto Build", async () => {
    localStorage.setItem("rl.chatMode.c1", JSON.stringify("build"));
    localStorage.setItem("rl.chatAssignee.c1", JSON.stringify("chat"));
    await render(handlers());
    expect(mode().textContent).toContain("Chat");
    await pick("Auto Build");
    expect(mode().textContent).toContain("Auto Build");
    await act(async () => root.unmount());
    root = createRoot(host);
    await render(handlers());
    expect(mode().textContent).toContain("Chat");
    // A plan is only a plan: it opens where it was left.
    localStorage.setItem("rl.chatMode.c1", JSON.stringify("plan"));
    await act(async () => root.unmount());
    root = createRoot(host);
    await render(handlers());
    expect(mode().textContent).toContain("Plan");
  });

  it("Auto Build refuses without a repo, says why, and hands a new agent the conversation with one", async () => {
    turn.messages = talked;
    const on = handlers();
    await render(on);
    await pick("Auto Build");
    await settle();
    expect(host.querySelector(".rl-composer-notices")?.textContent).toContain("needs a repo");
    await type("Build the tray");
    await act(async () => go().click());
    expect(on.onRun).not.toHaveBeenCalled();
    expect(field().value).toBe("Build the tray");
    answers.companion_set_project = "/w/redline";
    answers.companion_get_project = "/w/redline";
    await act(async () => root.unmount());
    root = createRoot(host);
    await render(on);
    await pick("Auto Build");
    await act(async () => go().click());
    expect(on.onRun).toHaveBeenCalledOnce();
    expect(on.onRun.mock.calls[0][0]).toMatchObject({ companionId: "c1", instruction: "Build the tray", project: { path: "/w/redline" }, messages: talked });
    expect(turn.send).not.toHaveBeenCalled();
    // One send: the box is empty and back in Chat.
    expect(field().value).toBe("");
    expect(mode().textContent).toContain("Chat");
  });

  it("Draft Prompt carries the conversation, or just the words when there is none", async () => {
    const on = handlers();
    await render(on);
    await pick("Draft Prompt");
    await type("A brief for the tray");
    await act(async () => go().click());
    expect(on.onDraft).toHaveBeenCalledWith("A brief for the tray");
    expect(on.onDraftPrompt).not.toHaveBeenCalled();
    turn.messages = talked;
    await render(on);
    await pick("Draft Prompt");
    // The conversation is enough: nothing typed.
    expect(go().getAttribute("aria-disabled")).toBeNull();
    await act(async () => go().click());
    expect(on.onDraftPrompt.mock.calls[0][0]).toMatchObject({ companionId: "c1", instruction: "", messages: talked });
  });

  it("Agent Websearch takes the words, and keeps them when the search didn't start", async () => {
    const on = handlers();
    on.onWebsearch.mockReturnValueOnce(false);
    await render(on);
    await pick("Agent Websearch");
    expect(go().getAttribute("aria-disabled")).toBe("true");
    await type("best lidar splat paper");
    await act(async () => go().click());
    expect(field().value).toBe("best lidar splat paper");
    await act(async () => go().click());
    expect(on.onWebsearch).toHaveBeenLastCalledWith("best lidar splat paper", []);
    expect(field().value).toBe("");
  });

  it("→ Plan on a reply leaves the words in the box alone", async () => {
    turn.messages = talked;
    const on = handlers();
    await render(on);
    await type("half a thought");
    await act(async () => [...host.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent === "→ Plan")!.click());
    expect(on.onPlan).toHaveBeenCalledOnce();
    expect(field().value).toBe("half a thought");
  });
});

describe("the chat's model", () => {
  const model = () => host.querySelector<HTMLButtonElement>("[data-chat-composer] .rl-fd-tools > div[data-no-drag] button")!;

  it("says what a turn really runs on until one is picked, and claims no pick", async () => {
    answers.companion_runs_on = { backend: "claude-code", model: "opus", effort: "high" };
    await render(handlers());
    expect(model().textContent).toContain("Claude · opus · high");
    const args = await cfg.current!.buildSendArgs("hi");
    expect(args.harness).toEqual({ backend: "claude-code", model: null, effort: null, picked: false });
    // A plan doesn't take the chat's seat: it runs on the harness's default.
    await pick("Plan");
    expect(model().textContent).not.toContain("opus");
  });

  it("sends the pick made here as the pick, the default included", async () => {
    answers.companion_runs_on = { backend: "claude-code", model: "opus", effort: "high" };
    await render(handlers());
    await act(async () => model().click());
    const row = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].find(b => b.textContent?.trim() === text)!;
    await act(async () => row("sonnet").click());
    // The effort on show stays with it.
    expect((await cfg.current!.buildSendArgs("hi")).harness).toEqual({ backend: "claude-code", model: "sonnet", effort: "high", picked: true });
    await act(async () => row("Harness default").click());
    expect((await cfg.current!.buildSendArgs("hi")).harness).toEqual({ backend: "claude-code", model: null, effort: null, picked: true });
    expect(model().textContent).not.toContain("opus");
    // This chat's alone.
    expect(localStorage.getItem("rl.chatHarness.c1")).toContain('"picked":true');
    expect(localStorage.getItem("rl.chatHarness.c2")).toBeNull();
  });

  it("stays on the harness the chat last ran on", async () => {
    answers.companion_runs_on = { backend: "codex", model: null, effort: null };
    await render(handlers());
    expect(model().textContent).toContain("Codex");
    expect((await cfg.current!.buildSendArgs("hi")).harness).toMatchObject({ backend: "codex", picked: false });
  });
});

describe("the repo by the title", () => {
  const chip = () => host.querySelector<HTMLButtonElement>('[data-chat-toolbar] [data-chip="project"]')!;

  it("names the chat's own repo, or says there is none", async () => {
    await render({ ...handlers(), lastLaunchProject: "/w/qwallah" });
    expect(chip().textContent).toBe("No repo");
    expect(host.querySelector('[data-chat-composer] [data-chip="project"]')).toBeNull();
    answers.companion_get_project = "/w/redline";
    await act(async () => root.unmount());
    root = createRoot(host);
    await render(handlers());
    expect(chip().textContent).toBe("redline");
    expect(chip().title).toBe("/w/redline");
  });

  it("Plan with no repo says where the plan would open", async () => {
    turn.messages = talked;
    await render({ ...handlers(), lastLaunchProject: "/w/qwallah" });
    await pick("Plan");
    await settle();
    expect(host.querySelector(".rl-composer-notices")?.textContent).toContain("this plan opens in qwallah");
  });

  it("New project… makes a folder and binds this chat to it", async () => {
    const onCreateProject = vi.fn(async () => "/w/tray");
    await render({ ...handlers(), onCreateProject });
    answers.companion_set_project = answers.companion_get_project = "/w/tray";
    await act(async () => chip().click());
    await act(async () => menuRows().find(row => row.textContent?.startsWith("New project"))!.click());
    const name = document.querySelector<HTMLInputElement>('[aria-label="Project name"]')!;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(name, "tray"); name.dispatchEvent(new Event("input", { bubbles: true })); });
    await act(async () => [...document.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent === "Create folder")!.click());
    expect(onCreateProject).toHaveBeenCalledWith("tray");
    expect(calls.find(c => c.cmd === "companion_set_project")?.args).toEqual({ companionId: "c1", projectPath: "/w/tray" });
    expect(chip().textContent).toBe("tray");
  });

  it("moving a chat that has said something says its agent starts fresh there; a new one just moves", async () => {
    const thread = () => host.querySelector("[data-chat-messages]")!.textContent;
    const projectOptions = ["tray", "qwallah"].map(name => ({ path: `/w/${name}`, name, source: "session" as const }));
    const move = async (name: string) => {
      answers.companion_set_project = answers.companion_get_project = `/w/${name}`;
      await act(async () => chip().click());
      await act(async () => menuRows().find(row => row.querySelector("strong")!.textContent === name)!.click());
    };
    answers.companion_get_project = "/w/redline";
    await render({ ...handlers(), projectOptions });
    expect(chip().textContent).toBe("redline");
    await move("tray");
    expect(calls.find(c => c.cmd === "companion_set_project")?.args).toEqual({ companionId: "c1", projectPath: "/w/tray" });
    expect(chip().textContent).toBe("tray");
    expect(thread()).not.toContain("Moved to");
    turn.messages = talked;
    await render({ ...handlers(), projectOptions });
    await move("qwallah");
    expect(thread()).toContain("Moved to qwallah. The agent starts fresh there, with a recap of your recent messages.");
  });

  it("a repo picked in the side panel shows on the chip", async () => {
    await render(handlers());
    expect(chip().textContent).toBe("No repo");
    answers.companion_get_project = "/w/tray";
    await act(async () => { window.dispatchEvent(new Event("redline:chats-changed")); });
    expect(chip().textContent).toBe("tray");
  });

  it("where an older chat kept its repo is read once, saved on the chat, and let go", async () => {
    localStorage.setItem("rl.chatProject.c1", JSON.stringify({ path: "/w/tray" }));
    answers.companion_set_project = "/w/tray";
    await render(handlers());
    expect(calls.find(c => c.cmd === "companion_set_project")?.args).toEqual({ companionId: "c1", projectPath: "/w/tray" });
    expect(localStorage.getItem("rl.chatProject.c1")).toBeNull();
  });

  it("a new chat from this one starts in its repo", async () => {
    answers.companion_get_project = "/w/redline";
    answers.companion_create = { companionId: "c2", title: "Chat" };
    await render(handlers());
    await act(async () => host.querySelector<HTMLButtonElement>("[data-chat-toolbar] button")!.click());
    await act(async () => [...document.querySelectorAll<HTMLElement>("button")].find(b => /new chat/i.test(b.textContent ?? ""))!.click());
    expect(calls.find(c => c.cmd === "companion_create")?.args).toEqual({ title: null, projectPath: "/w/redline" });
  });

  it("a new chat is in everyone's list before it opens, or its tab says No repo", async () => {
    const order: string[] = [];
    const changed = () => order.push("listed");
    window.addEventListener("redline:chats-changed", changed);
    answers.companion_create = { companionId: "c2", title: "Chat" };
    await render({ ...handlers(), onSelectChat: () => order.push("opened") });
    await act(async () => host.querySelector<HTMLButtonElement>("[data-chat-toolbar] button")!.click());
    await act(async () => [...document.querySelectorAll<HTMLElement>("button")].find(b => /new chat/i.test(b.textContent ?? ""))!.click());
    window.removeEventListener("redline:chats-changed", changed);
    expect(order).toEqual(["listed", "opened"]);
  });
});

it("Delete… says the chat is gone only once it is", async () => {
  const onDeleted = vi.fn();
  await render({ ...handlers(), onDeleted });
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Chat options"]')!.click());
  await act(async () => menuRows().find(row => row.textContent === "Delete…")!.click());
  expect(onDeleted).not.toHaveBeenCalled();
  await act(async () => [...document.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent === "Delete conversation")!.click());
  expect(calls.find(c => c.cmd === "companion_delete")?.args).toEqual({ companionId: "c1" });
  await settle();
  expect(onDeleted.mock.calls).toEqual([["c1"]]);
});
