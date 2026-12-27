// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
import { describe, expect, it } from "vitest";
import {
  AUTO_RESUME_DELAYS_MS,
  AUTO_RESUME_LIMIT,
  DEFER_MS,
  USER_STOP_WINDOW_MS,
  nextDue,
  reduceAutoResume,
  restoreOutcome,
  resumePill,
  mergeStable,
  reattachView,
  resumeViews,
  shouldAutoResume,
  stillInterrupted,
  stoppedByUser,
  type AutoResumeEvent,
  type AutoResumeState,
  type InterruptFacts,
  type ResumePill,
} from "./autoResume";
import type { RestoreAttempt } from "./restoreAttempt";

const T0 = 1_700_000_000_000;
const S = "s1";

const facts = (over: Partial<InterruptFacts> = {}): InterruptFacts => ({
  reason: "lost",
  open: true,
  status: "in_review",
  archived: false,
  userStopped: false,
  legacy: false,
  ...over,
});
const interrupted = (at = T0, over: Partial<InterruptFacts> = {}, sessionId = S): AutoResumeEvent => ({
  type: "interrupted",
  sessionId,
  at,
  facts: facts(over),
});
const run = (...events: AutoResumeEvent[]): AutoResumeState =>
  events.reduce<AutoResumeState>(reduceAutoResume, {});
const attempt = (phase: RestoreAttempt["phase"], sessionId = S): RestoreAttempt => ({
  sessionId,
  run: 1,
  terminalId: phase === "dispatching" ? null : "t2",
  startedAt: T0,
  phase,
  ...(phase === "failed" ? { error: "boom" } : {}),
});

describe("what triggers an automatic resume", () => {
  it("an open plan in review whose agent was lost, and nothing else", () => {
    expect(shouldAutoResume(facts())).toBe(true);
    // Its wait ran out, or something other than a crash let go of it.
    for (const reason of ["expired", "restarted", "undone", "archived"] as const) expect(shouldAutoResume(facts({ reason }))).toBe(false);
    // Not on screen in any tab: nobody is looking for it.
    expect(shouldAutoResume(facts({ open: false }))).toBe(false);
    // Approved or closed: the reviewer is done with it.
    expect(shouldAutoResume(facts({ status: "approved" }))).toBe(false);
    expect(shouldAutoResume(facts({ status: "aborted" }))).toBe(false);
    // A row we don't know.
    expect(shouldAutoResume(facts({ status: null }))).toBe(false);
    expect(shouldAutoResume(facts({ archived: true }))).toBe(false);
    // The reviewer stopped it themselves.
    expect(shouldAutoResume(facts({ userStopped: true }))).toBe(false);
    // A legacy row nobody named a harness for: a guess could resume a Codex
    // thread with `claude --resume`, which silently starts a fresh session.
    expect(shouldAutoResume(facts({ legacy: true }))).toBe(false);
  });

  it("an interruption that doesn't qualify records nothing", () => {
    expect(run(interrupted(T0, { status: "approved" }))).toEqual({});
    expect(run(interrupted(T0, { userStopped: true }))).toEqual({});
  });

  it("a closed terminal is the reviewer's doing, for the rest of the run", () => {
    const stops = { closed: new Set(["t1"]), interrupted: new Map<string, number>() };
    expect(stoppedByUser(stops, ["t1"], T0 + 3_600_000)).toBe(true);
    expect(stoppedByUser(stops, ["t9", null, undefined], T0)).toBe(false);
  });

  it("an Esc / Ctrl-C / Stop counts only just before the detach", () => {
    // An Esc on a held plan cancels it: the detach that follows is a decision.
    const stops = { closed: new Set<string>(), interrupted: new Map([["t1", T0]]) };
    expect(stoppedByUser(stops, ["t1"], T0 + 500)).toBe(true);
    expect(stoppedByUser(stops, ["t1"], T0 + USER_STOP_WINDOW_MS)).toBe(true);
    // Long after: a crash, not the interrupt.
    expect(stoppedByUser(stops, ["t1"], T0 + USER_STOP_WINDOW_MS + 1)).toBe(false);
    // Either the bound terminal or the held one may name it.
    expect(stoppedByUser(stops, [null, "t1"], T0 + 100)).toBe(true);
  });

  it("wants resuming only while still detached, in review, on a live row", () => {
    expect(stillInterrupted({ status: "in_review", attachState: "detached" })).toBe(true);
    expect(stillInterrupted({ status: "in_review", attachState: "held" })).toBe(false);
    expect(stillInterrupted({ status: "in_review", attachState: "idle" })).toBe(false);
    expect(stillInterrupted({ status: "approved", attachState: "detached" })).toBe(false);
    expect(stillInterrupted({ status: "in_review", attachState: "detached", archivedAt: 5 })).toBe(false);
    expect(stillInterrupted(undefined)).toBe(false);
  });
});

describe("the backoff: now, 10 s, 30 s, then stop", () => {
  it("is exactly three tries at 0, 10 and 30 seconds", () => {
    expect(AUTO_RESUME_DELAYS_MS).toEqual([0, 10_000, 30_000]);
    expect(AUTO_RESUME_LIMIT).toBe(3);
  });

  it("the first try is due at once", () => {
    const st = run(interrupted());
    expect(st[S]).toEqual({ attempts: 0, dueAt: T0, inFlight: false, stopped: false });
    expect(nextDue(st, T0)).toEqual({ sessionId: S, inMs: 0 });
  });

  it("each failure schedules the next, further out, and the third stops", () => {
    let st = run(interrupted(), { type: "started", sessionId: S });
    expect(st[S]).toMatchObject({ attempts: 1, inFlight: true, dueAt: null });
    expect(nextDue(st, T0)).toBeNull(); // nothing due while one runs

    st = reduceAutoResume(st, { type: "failed", sessionId: S, at: T0 + 1_000 });
    expect(st[S]).toMatchObject({ attempts: 1, inFlight: false, dueAt: T0 + 11_000 });
    expect(nextDue(st, T0 + 1_000)).toEqual({ sessionId: S, inMs: 10_000 });

    st = reduceAutoResume(st, { type: "started", sessionId: S });
    st = reduceAutoResume(st, { type: "failed", sessionId: S, at: T0 + 20_000 });
    expect(st[S]).toMatchObject({ attempts: 2, dueAt: T0 + 50_000 });

    st = reduceAutoResume(st, { type: "started", sessionId: S });
    st = reduceAutoResume(st, { type: "failed", sessionId: S, at: T0 + 60_000 });
    // Out of tries: nothing scheduled, the reviewer is needed. Never a loop.
    expect(st[S]).toEqual({ attempts: 3, dueAt: null, inFlight: false, stopped: true });
    expect(nextDue(st, T0 + 60_000)).toBeNull();
  });

  it("a press's failure schedules nothing: the button is already on screen", () => {
    const st = run(interrupted(), { type: "manual", sessionId: S }, { type: "failed", sessionId: S, at: T0 + 5 });
    expect(st[S]).toMatchObject({ attempts: 0, dueAt: null, inFlight: false, stopped: false });
  });

  it("a detach and the PTY's exit for one death schedule one attempt", () => {
    const once = run(interrupted(T0));
    expect(reduceAutoResume(once, interrupted(T0 + 300))).toBe(once);
    const running = run(interrupted(T0), { type: "started", sessionId: S });
    expect(reduceAutoResume(running, interrupted(T0 + 300))).toBe(running);
  });

  it("a busy slot defers the attempt without spending it", () => {
    let st = run(interrupted(), { type: "started", sessionId: S });
    st = reduceAutoResume(st, { type: "deferred", sessionId: S, at: T0 + 100 });
    expect(st[S]).toMatchObject({ attempts: 0, inFlight: false, dueAt: T0 + 100 + DEFER_MS });
  });

  it("a conversation still open spends nothing and is not tried again", () => {
    const st = run(interrupted(), { type: "started", sessionId: S }, { type: "alive", sessionId: S });
    expect(st[S]).toEqual({ attempts: 0, dueAt: null, inFlight: false, stopped: false });
  });

  it("a blocker stops it at once: retrying cannot fix a missing CLI", () => {
    const st = run(interrupted(), { type: "started", sessionId: S }, { type: "blocked", sessionId: S });
    expect(st[S]).toMatchObject({ attempts: 1, inFlight: false, dueAt: null, stopped: true });
  });
});

describe("the loop guard: three per session per app run", () => {
  it("a session that comes back and dies again spends from the same three", () => {
    let st = run(interrupted(), { type: "started", sessionId: S }, { type: "settled", sessionId: S });
    expect(st[S]).toMatchObject({ attempts: 1, dueAt: null, inFlight: false });
    // Dies again: the count carries, so does the backoff.
    st = reduceAutoResume(st, interrupted(T0 + 100_000));
    expect(st[S]!.dueAt).toBe(T0 + 100_000 + AUTO_RESUME_DELAYS_MS[1]);
    st = reduceAutoResume(st, { type: "started", sessionId: S });
    st = reduceAutoResume(st, { type: "settled", sessionId: S });
    st = reduceAutoResume(st, interrupted(T0 + 200_000));
    st = reduceAutoResume(st, { type: "started", sessionId: S });
    st = reduceAutoResume(st, { type: "settled", sessionId: S });
    expect(st[S]!.attempts).toBe(3);
    // The fourth death: no attempt, the reviewer decides.
    st = reduceAutoResume(st, interrupted(T0 + 300_000));
    expect(st[S]).toEqual({ attempts: 3, dueAt: null, inFlight: false, stopped: true });
  });

  it("counts each session on its own", () => {
    const st = run(interrupted(T0, {}, "a"), { type: "started", sessionId: "a" }, interrupted(T0 + 5, {}, "b"));
    expect(st.a!.attempts).toBe(1);
    expect(st.b).toMatchObject({ attempts: 0, dueAt: T0 + 5 });
    expect(nextDue(st, T0 + 5)).toEqual({ sessionId: "b", inMs: 0 });
  });

  it("the reviewer taking over cancels what is scheduled", () => {
    let st = run(interrupted(), { type: "started", sessionId: S }, { type: "failed", sessionId: S, at: T0 });
    st = reduceAutoResume(st, { type: "cancel", sessionId: S });
    expect(st[S]).toMatchObject({ dueAt: null, inFlight: false, stopped: false });
    // …and a click is theirs, not counted.
    st = run(interrupted(), { type: "manual", sessionId: S });
    expect(st[S]).toMatchObject({ attempts: 0, dueAt: null });
  });

  it("a timer firing for a session nobody scheduled does nothing", () => {
    const st = run({ type: "started", sessionId: S });
    expect(st).toEqual({});
  });
});

describe("reading an attempt's steps", () => {
  it("a start, from nothing, a failure or a question", () => {
    for (const prev of [undefined, attempt("failed"), attempt("asking")]) expect(restoreOutcome(prev, attempt("dispatching"))).toBe("started");
  });

  it("an end: back to nothing is success, to failed is failure", () => {
    expect(restoreOutcome(attempt("waiting"), undefined)).toBe("succeeded");
    expect(restoreOutcome(attempt("dispatching"), undefined)).toBe("succeeded");
    expect(restoreOutcome(attempt("waiting"), attempt("failed"))).toBe("failed");
  });

  it("a step within one attempt, a question, a no, or no step, is nothing", () => {
    const a = attempt("waiting");
    expect(restoreOutcome(a, a)).toBeNull();
    expect(restoreOutcome(attempt("dispatching"), attempt("waiting"))).toBeNull();
    expect(restoreOutcome(attempt("dispatching"), attempt("asking"))).toBeNull();
    expect(restoreOutcome(attempt("asking"), undefined)).toBeNull();
    expect(restoreOutcome(attempt("failed"), undefined)).toBeNull();
    expect(restoreOutcome(undefined, undefined)).toBeNull();
  });
});

describe("the pill, in the one status vocabulary", () => {
  it("working (the Spinner) while an automatic one runs, with its count", () => {
    const st = run(interrupted(), { type: "started", sessionId: S });
    expect(resumePill(st[S], attempt("waiting"))).toEqual({ tone: "working", label: "Reattaching…", attempt: 1, of: 3 });
  });

  it("working while it waits out the pause, naming the next try", () => {
    const st = run(interrupted(), { type: "started", sessionId: S }, { type: "failed", sessionId: S, at: T0 });
    expect(resumePill(st[S], attempt("failed"))).toEqual({ tone: "working", label: "Reattaching…", attempt: 2, of: 3 });
  });

  it("working, without a count, for a press", () => {
    expect(resumePill(undefined, attempt("dispatching"))).toEqual({ tone: "working", label: "Reattaching…" });
  });

  it("needs you (amber) once it failed with nothing scheduled", () => {
    expect(resumePill({ attempts: 3, dueAt: null, inFlight: false, stopped: true }, attempt("failed"))).toEqual({ tone: "needs", label: "Couldn't reattach" });
    expect(resumePill(undefined, attempt("failed"))).toEqual({ tone: "needs", label: "Couldn't reattach" });
  });

  it("nothing for a session with nothing to say, or one only being asked about", () => {
    expect(resumePill(undefined, undefined)).toBeNull();
    expect(resumePill(undefined, attempt("asking"))).toBeNull();
    // Scheduled for the first time, not started: not a word before it is sure.
    expect(resumePill(run(interrupted())[S], undefined)).toBeNull();
  });
});

describe("what the plan's own pane says", () => {
  it("reattaching, asking, or why it failed with what to fix and when it tries again", () => {
    expect(reattachView(undefined, attempt("dispatching"), undefined)).toMatchObject({ phase: "reattaching", failure: null });
    expect(reattachView(undefined, attempt("asking"), undefined)).toMatchObject({ phase: "asking" });
    const st = run(interrupted(), { type: "started", sessionId: S }, { type: "failed", sessionId: S, at: T0 });
    expect(reattachView(st[S], attempt("failed"), undefined)).toMatchObject({ phase: "failed", failure: "boom", againIn: 10, blockers: [] });
    expect(reattachView(undefined, attempt("failed"), undefined)).toMatchObject({ againIn: null });
  });

  it("a conversation gone from disk, and a harness picked before any try", () => {
    expect(reattachView(undefined, { ...attempt("waiting"), history: "missing" }, undefined)!.fresh).toBe(true);
    expect(reattachView(undefined, undefined, "codex")).toMatchObject({ phase: null, harness: "codex" });
    expect(reattachView(undefined, undefined, undefined)).toBeNull();
  });

  it("every session at once; an unchanged one keeps its object", () => {
    const { pills, views } = resumeViews({}, { a: attempt("waiting", "a"), c: attempt("failed", "c") }, new Map([["d", "codex" as const]]));
    expect([...pills.keys()].sort()).toEqual(["a", "c"]);
    expect([...views.keys()].sort()).toEqual(["a", "c", "d"]);
    const a: ResumePill = { tone: "working", label: "Reattaching…" };
    const prev = new Map<string, ResumePill>([["s", a]]);
    expect(mergeStable(prev, new Map([["s", { ...a }]]))).toBe(prev);
    const moved = mergeStable(prev, new Map<string, ResumePill>([["s", a], ["t", { tone: "needs", label: "Couldn't reattach" }]]));
    expect(moved).not.toBe(prev);
    expect(moved.get("s")).toBe(a);
  });
});
