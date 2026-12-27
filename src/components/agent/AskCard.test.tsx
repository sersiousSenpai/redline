// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AskQuestion, ConvoAsk } from "./convo/types";

const { answers } = vi.hoisted(() => ({ answers: [] as unknown[] }));
vi.mock("./convo/api", () => ({ answerAsk: vi.fn(async (askId: string, answer: unknown) => void answers.push({ askId, answer })) }));
import type { ReattachView } from "../../lib/autoResume";
import { AskCard, StoppedCard, TerminalAskCard, answerFor } from "./AskCard";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root, host: HTMLDivElement;
beforeEach(() => {
  answers.length = 0;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const single: AskQuestion = { question: "Which?", options: [{ label: "A" }, { label: "B" }] };
const multi: AskQuestion = { question: "Also?", multiSelect: true, options: [{ label: "X" }, { label: "Y" }] };

describe("answerFor: what updatedInput.answers carries", () => {
  it.each<[string, AskQuestion, { labels: string[]; other: string } | undefined, string | null]>([
    ["nothing picked", single, undefined, null],
    ["one option", single, { labels: ["B"], other: "" }, "B"],
    ["your own words", single, { labels: [], other: "  neither  " }, "neither"],
    ["an option wins over stale words (single)", single, { labels: ["A"], other: "x" }, "A"],
    ["several, comma-joined", multi, { labels: ["X", "Y"], other: "" }, "X, Y"],
    ["several plus words", multi, { labels: ["Y"], other: "Z" }, "Y, Z"],
    ["blank words are nothing", multi, { labels: [], other: "   " }, null],
  ])("%s", (_label, question, pick, answer) => {
    expect(answerFor(question, pick)).toBe(answer);
  });
});

const permission = (over: Partial<ConvoAsk> = {}): ConvoAsk => ({ askId: "a1", kind: "permission", toolName: "Bash", summary: "rm -rf build", openedAt: 0, ...over });

describe("AskCard", () => {
  it("a permission with no suggestions has no Always", async () => {
    await act(async () => root.render(<AskCard ask={permission()} onShowTerminal={() => {}} />));
    expect([...host.querySelectorAll(".rl-ask-btn")].map((b) => b.textContent)).toEqual(["Allow once", "Deny"]);
  });

  it("Always shows its rule and answers {kind: always}", async () => {
    await act(async () => root.render(<AskCard ask={permission({ suggestions: [{}], rule: "Always allow Bash(rm:*)" })} onShowTerminal={() => {}} />));
    expect(host.querySelector(".rl-ask-rule")?.textContent).toBe("Always: Always allow Bash(rm:*)");
    await act(async () => (host.querySelectorAll(".rl-ask-btn")[1] as HTMLButtonElement).click());
    expect(answers).toEqual([{ askId: "a1", answer: { kind: "always" } }]);
  });

  it("ExitPlanMode's leave to build reads as the CLI's proceed question, with its three answers", async () => {
    await act(async () => root.render(<AskCard ask={permission({ toolName: "ExitPlanMode", summary: "<!-- REDLINE_RESTORE:x -->", suggestions: [{}] })} onShowTerminal={() => {}} />));
    // A sentence and its answers: the one notice strip, not a card (D42).
    expect(host.querySelector(".rl-ask-card")).toBeNull();
    expect(host.querySelector(".rl-plan-notice-text")?.textContent).toBe("Ready to build this plan?");
    expect(host.textContent).not.toContain("REDLINE_RESTORE");
    expect([...host.querySelectorAll(".rl-plan-notice-btn")].map((b) => b.textContent)).toEqual(["Yes, build", "Yes, accept edits", "Keep planning", "Answer in terminal"]);
    await act(async () => (host.querySelectorAll(".rl-plan-notice-btn")[0] as HTMLButtonElement).click());
    expect(answers).toEqual([{ askId: "a1", answer: { kind: "allow" } }]);
  });

  it("Answer in terminal releases the hook, then shows the terminal", async () => {
    const onShowTerminal = vi.fn();
    await act(async () => root.render(<AskCard ask={permission()} onShowTerminal={onShowTerminal} />));
    await act(async () => (host.querySelector(".rl-ask-terminal") as HTMLButtonElement).click());
    expect(answers).toEqual([{ askId: "a1", answer: { kind: "terminal" } }]);
    expect(onShowTerminal).toHaveBeenCalledTimes(1);
  });

  it("a question can't be answered until every question has an answer", async () => {
    const ask: ConvoAsk = { askId: "q1", kind: "question", toolName: "AskUserQuestion", summary: "", openedAt: 0, questions: [single, multi] };
    await act(async () => root.render(<AskCard ask={ask} onShowTerminal={() => {}} />));
    const answer = () => host.querySelector(".rl-ask-btn[data-primary]") as HTMLButtonElement;
    expect(answer().disabled).toBe(true);
    await act(async () => (host.querySelectorAll(".rl-ask-option")[0] as HTMLButtonElement).click());
    expect(answer().disabled).toBe(true);
    await act(async () => (host.querySelectorAll(".rl-ask-option")[3] as HTMLButtonElement).click());
    expect(answer().disabled).toBe(false);
    await act(async () => answer().click());
    expect(answers).toEqual([{ askId: "q1", answer: { kind: "answers", answers: { "Which?": "A", "Also?": "Y" } } }]);
  });
});

describe("StoppedCard: an agent that died is never a bare needs-you", () => {
  it("offers Retry mid-build, and no terminal button: the pane's Chat | CLI is that", async () => {
    const onRetry = vi.fn();
    await act(async () => root.render(<StoppedCard harness="Claude" building onRetry={onRetry} reattach={null} />));
    expect(host.textContent).toContain("Claude stopped before the build finished");
    // The notice strip: amber pulse, one sentence, text actions — no box, no
    // filled button (D42).
    expect(host.querySelector(".rl-ask-card, .rl-ask-btn")).toBeNull();
    expect(host.querySelector(".rl-plan-notice .rl-plan-notice-mark .rl-term-badge--needs")).not.toBeNull();
    expect([...host.querySelectorAll(".rl-plan-notice-btn")].map((b) => b.textContent)).toEqual(["Retry"]);
    const retry = [...host.querySelectorAll("button")].find((b) => b.textContent === "Retry")!;
    await act(async () => retry.click());
    expect(onRetry).toHaveBeenCalledOnce();
    expect(retry.textContent).toBe("Resuming…");
  });

  it("a plan in review says Reattach, in its pane's own words: running, asking, failed", async () => {
    const onReattach = vi.fn(), onNotNow = vi.fn();
    const view = (over: Partial<ReattachView>): ReattachView => ({ phase: null, failure: null, blockers: [], againIn: null, fresh: false, harness: null, ...over });
    const show = (v: ReattachView | null) => act(async () => root.render(<StoppedCard harness="Claude" building={false} onRetry={null} reattach={{ view: v, onReattach, onNotNow }} />));
    const labels = () => [...host.querySelectorAll("button")].map((b) => b.textContent);
    await show(null);
    expect(host.textContent).toContain("Claude stopped");
    expect(labels()).toEqual(["Reattach"]);
    await act(async () => host.querySelector("button")!.click());
    expect(onReattach).toHaveBeenCalledWith(false);
    await show(view({ phase: "reattaching" }));
    expect(labels()).toEqual(["Reattaching…"]);
    expect(host.querySelector("button")!.disabled).toBe(true);
    await show(view({ phase: "asking" }));
    expect(host.textContent).toContain("Claude is working. Stop it and reattach?");
    expect(labels()).toEqual(["Stop and reattach", "Cancel"]);
    await act(async () => host.querySelectorAll("button")[0].click());
    expect(onReattach).toHaveBeenLastCalledWith(true);
    await act(async () => host.querySelectorAll("button")[1].click());
    expect(onNotNow).toHaveBeenCalledOnce();
    await show(view({ phase: "failed", failure: "Claude closed before the plan came back." }));
    expect(host.textContent).toContain("Couldn't reattach. Claude closed before the plan came back.");
    expect(labels()).toEqual(["Reattach"]);
  });
});

describe("no live terminal: nothing offers one", () => {
  it("the cards keep their answers and lose Answer in terminal", async () => {
    await act(async () => root.render(<AskCard ask={permission()} onShowTerminal={null} />));
    expect(host.querySelector(".rl-ask-terminal")).toBeNull();
    expect([...host.querySelectorAll("button")].map((b) => b.textContent)).toContain("Allow once");
    await act(async () => root.render(<TerminalAskCard harness="Claude" onShowTerminal={null} />));
    expect(host.querySelector("button")).toBeNull();
  });
});
