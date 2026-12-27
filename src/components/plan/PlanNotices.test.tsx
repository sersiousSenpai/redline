// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ReattachView } from "../../lib/autoResume";
import type { ReadinessItem } from "../../lib/readiness";
import type { Comment } from "../../types";
import { hasNotices, PlanNotices, type PlanNoticesProps } from "./PlanNotices";
import { footerTally } from "./PlanPanelFooter";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root, host: HTMLDivElement;
beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const none: PlanNoticesProps = {
  askModeViolation: false,
  onDismissAskMode: vi.fn(),
  warning: null,
  onDismissWarning: vi.fn(),
  detached: null,
};
const view = (over: Partial<ReattachView> = {}): ReattachView => ({ phase: null, failure: null, blockers: [], againIn: null, fresh: false, harness: null, ...over });
const missing: ReadinessItem = { id: "provider-missing", state: "blocked", label: "Claude CLI not found", detail: "" };
const detached = (over: Partial<NonNullable<PlanNoticesProps["detached"]>> = {}): NonNullable<PlanNoticesProps["detached"]> => ({
  reason: "lost",
  decision: { harness: "claude-code", legacy: false, chosen: false, label: "Claude Code" },
  view: null,
  onHarness: vi.fn(),
  onFix: vi.fn(async () => true),
  onCopyCommand: vi.fn(),
  ...over,
});
const render = (p: PlanNoticesProps) => act(async () => root.render(<PlanNotices {...p} />));
const buttons = () => [...host.querySelectorAll("button")].map((b) => b.textContent || b.getAttribute("aria-label"));
const press = (label: string) => act(async () => [...host.querySelectorAll("button")].find((b) => (b.textContent || b.getAttribute("aria-label")) === label)!.click());

describe("PlanNotices: classic's plan-pane notices in flow", () => {
  it("draws nothing when there is nothing to say", async () => {
    expect(hasNotices(none)).toBe(false);
    await render(none);
    expect(host.innerHTML).toBe("");
  });

  it("nobody waiting: the reason and Copy command. No second way back, no terminal, nothing to dismiss", async () => {
    const d = detached();
    await render({ ...none, detached: d });
    expect(host.textContent).toContain("Claude stopped waiting");
    expect(host.querySelector<HTMLElement>(".rl-plan-notice")!.title).toContain("Your marks are kept");
    // Copy command, and the ▾ that carries it when the strip is narrow.
    expect(buttons()).toEqual(["Copy command", "More ways to reattach"]);
    await press("Copy command");
    expect(d.onCopyCommand).toHaveBeenCalledOnce();
  });

  it("says why, by what ended the wait", async () => {
    await render({ ...none, detached: detached({ reason: "expired" }) });
    expect(host.textContent).toContain("The wait for your review ran out");
    await render({ ...none, detached: detached({ reason: "restarted" }) });
    expect(host.textContent).toContain("Redline restarted, so Claude stopped waiting");
  });

  it("a legacy plan asks which harness wrote it", async () => {
    const d = detached({ decision: { harness: "claude-code", legacy: true, chosen: false, label: "Claude Code" } });
    await render({ ...none, detached: d });
    await press("Codex");
    expect(d.onHarness).toHaveBeenCalledWith("codex");
  });

  it("reattaching: the Spinner and nothing to press", async () => {
    await render({ ...none, detached: detached({ view: view({ phase: "reattaching", fresh: true }) }) });
    expect(host.querySelector(".rl-plan-notice-mark .rl-spinner")).not.toBeNull();
    expect(buttons()).toEqual([]);
    expect(host.textContent).toContain("comes back without that history");
  });

  it("failed: why, on as many lines as it takes, with what to fix and when it tries again", async () => {
    const d = detached({ view: view({ phase: "failed", failure: "Claude CLI not found", blockers: [missing], againIn: 10 }) });
    await render({ ...none, detached: d });
    const strip = host.querySelector<HTMLElement>(".rl-plan-notice")!;
    expect(strip.textContent).toContain("Couldn't reattach. Claude CLI not found Trying again in 10 seconds.");
    expect(strip.dataset.wrap).toBe("true");
    expect(buttons()).toContain("Copy command");
  });

  it("the ask-mode and resolution notices dismiss", async () => {
    const p = { ...none, askModeViolation: true, warning: { parseError: "bad json", unmatchedIds: ["c-9"], unresolvedSubmittedIds: [] } };
    await render(p);
    expect(host.textContent).toContain("Plan modified during Ask");
    expect(host.textContent).toContain("could not be parsed: bad json");
    expect(host.textContent).not.toContain("returned a revised plan anyway");
    expect(host.textContent).toContain("unknown comments: c-9");
    await press("Dismiss: Plan modified during Ask");
    await press("Dismiss: Resolution block issue");
    expect(p.onDismissAskMode).toHaveBeenCalled();
    expect(p.onDismissWarning).toHaveBeenCalled();
  });
});

describe("footerTally: what classic's footer read off the comments", () => {
  const c = (id: string, over: Partial<Comment>): Comment => ({ id, type: "feedback", anchorId: "A", body: "x", createdAt: 1, status: "draft", ...over });
  const tally = (listed: Comment[], waiting = false, answered: Comment[] = []) => {
    const placed = (rows: Comment[]) => rows.map((comment) => ({ comment, version: 1 }));
    return footerTally({ listed: placed(listed), answered: placed(answered) }, waiting);
  };
  it("counts what the next Send carries, by kind", () => {
    const t = tally([c("1", {}), c("2", { type: "question" }), c("3", { type: "edit" }), c("4", { status: "accepted" })]);
    expect(t).toMatchObject({ marks: 3, askOnly: false, tally: "3 marks to send · 1 edit · 1 feedback · 1 question", allHandled: false });
  });
  it("a batch of plain questions only asks", () => {
    expect(tally([c("1", { type: "question" }), c("2", { type: "question" })])).toMatchObject({ askOnly: true, tally: "2 marks to send · 2 questions" });
    expect(tally([c("1", { type: "question", actionable: true })]).askOnly).toBe(false);
  });
  it("every resolution handled: nothing pending or awaiting a verdict, something settled, nothing in flight", () => {
    expect(tally([c("1", { status: "accepted" })]).allHandled).toBe(true);
    expect(tally([c("1", { status: "accepted" }), c("2", { status: "resolved" })]).allHandled).toBe(false);
    expect(tally([c("1", { status: "accepted" })], true).allHandled).toBe(false);
    expect(tally([]).allHandled).toBe(false);
  });
  it("answers folded into the version's line don't hold it up: approving accepts them", () => {
    const answered = [c("1", { status: "resolved" }), c("2", { status: "accepted" })];
    expect(tally([], false, answered)).toMatchObject({ allHandled: true, toAccept: 1 });
    expect(tally([c("3", {})], false, answered)).toMatchObject({ allHandled: false, marks: 1 });
  });
});

describe("PlanNotices: every notice is one 28 px strip (D41)", () => {
  // The detached notice was a five-line amber block with two large buttons;
  // every notice is now one strip: a mark, ONE text element, the actions, ×.
  const strips = () => [...host.querySelectorAll<HTMLElement>(".rl-plan-notice")];
  const shape = (el: HTMLElement) => [...el.children].map((c) => c.className.split(" ")[0]);
  const allowed = new Set(["rl-plan-notice-mark", "rl-plan-notice-text", "rl-plan-notice-actions", "rl-plan-notice-x"]);
  const states: [string, PlanNoticesProps][] = [
    ["detached", { ...none, detached: detached() }],
    ["legacy", { ...none, detached: detached({ decision: { harness: "claude-code", legacy: true, chosen: false, label: "Claude Code" } }) }],
    ["reattaching", { ...none, detached: detached({ view: view({ phase: "reattaching" }) }) }],
    ["failed", { ...none, detached: detached({ view: view({ phase: "failed", failure: "Claude CLI not found", againIn: 30 }) }) }],
    ["ask, warning", { ...none, askModeViolation: true, warning: { parseError: "bad", unmatchedIds: ["c-1"], unresolvedSubmittedIds: ["c-2"] } }],
  ];
  it.each(states)("%s: a mark, one text element, actions and ×, nothing else", async (_name, p) => {
    await render(p);
    expect(strips().length).toBeGreaterThan(0);
    for (const el of strips()) {
      const kids = shape(el);
      expect(kids.filter((k) => k === "rl-plan-notice-text")).toHaveLength(1);
      expect(kids.every((k) => allowed.has(k))).toBe(true);
      // No paragraph inside: the text element holds the sentence and at
      // most one faint tail, and no block-level child anywhere.
      const text = el.querySelector(".rl-plan-notice-text")!;
      expect(text.querySelectorAll("*").length).toBeLessThanOrEqual(1);
      expect(el.querySelector("p, div, br, .rl-plan-notice-line")).toBeNull();
    }
  });

  it("needs you is the amber pulse; a reattach in flight is the shared Spinner", async () => {
    await render({ ...none, detached: detached() });
    expect(host.querySelector(".rl-plan-notice-mark .rl-term-badge--needs")).not.toBeNull();
    await render({ ...none, detached: detached({ view: view({ phase: "reattaching" }) }) });
    expect(host.querySelector(".rl-plan-notice-mark .rl-spinner")).not.toBeNull();
    expect(host.querySelector(".rl-term-badge--needs")).toBeNull();
  });

  it("the stylesheet holds the strip to one line of at most 28 px, 13 px text, a 16 px ×", () => {
    const css = readFileSync("src/components/plan/plan.css", "utf8");
    const rule = (sel: string) => {
      const m = new RegExp(`\\n${sel.replace(/[.[\]"=-]/g, (c) => `\\${c}`)} \\{([^}]*)\\}`).exec(css);
      expect(m, sel).not.toBeNull();
      return m![1];
    };
    const strip = rule(".rl-plan-notice");
    const px = /\bheight:\s*(\d+)px/.exec(strip);
    expect(Number(px?.[1])).toBeLessThanOrEqual(28);
    expect(strip).toContain("box-sizing: border-box");
    expect(strip).toContain("white-space: nowrap");
    expect(strip).toContain("overflow: hidden");
    expect(strip).toContain("font-size: var(--rl-text-row)"); // 13 px
    expect(rule(".rl-plan-notice-text")).toContain("text-overflow: ellipsis");
    expect(readFileSync("src/components/plan/NoticeStrip.tsx", "utf8")).toContain("<X size={16} aria-hidden />");
    expect(readFileSync("src/components/plan/PlanNotices.tsx", "utf8")).not.toContain("rl-plan-notice-line");
  });

  it("under 480 px of strip, Copy command folds into a ▾ menu", async () => {
    const css = readFileSync("src/components/plan/plan.css", "utf8");
    expect(css).toMatch(/\.rl-plan-notices \{[^}]*container-type: inline-size/);
    const fold = css.slice(css.indexOf("@container (max-width: 480px)"));
    expect(fold).toMatch(/^@container \(max-width: 480px\) \{\s*\.rl-plan-notice-wide \{\s*display: none;/);
    expect(fold).toMatch(/\.rl-plan-notice-x\.rl-plan-notice-more \{\s*display: grid;/);
    const d = detached();
    await render({ ...none, detached: d });
    await press("More ways to reattach");
    const item = [...document.querySelectorAll<HTMLButtonElement>("[role=menuitem]")].find((b) => b.textContent === "Copy command")!;
    await act(async () => item.click());
    expect(d.onCopyCommand).toHaveBeenCalledTimes(1);
    expect(document.querySelector("[role=menuitem]")).toBeNull();
  });
});
