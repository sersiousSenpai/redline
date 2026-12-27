// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
import { describe, expect, it } from "vitest";
import {
  isReattaching,
  reduceRestores,
  restoreDeadlineIn,
  RESTORE_TIMEOUT_MS,
  type RestoreAttempts,
  type RestoreEvent,
} from "./restoreAttempt";

const T0 = 1_700_000_000_000;

/** Run a sequence from nothing, the way the controller does. */
const all = (...events: RestoreEvent[]): RestoreAttempts => events.reduce<RestoreAttempts>(reduceRestores, {});
const run = (...events: RestoreEvent[]) => all(...events).s1 ?? null;

const started = (sessionId = "s1", run = 1, at = T0): RestoreEvent => ({ type: "start", sessionId, run, at });
const dispatched = (sessionId = "s1", terminalId: string | null = "term-1", run = 1): RestoreEvent => ({
  type: "dispatched",
  sessionId,
  run,
  terminalId,
  history: "available",
});
const fail = (error: string, run = 1, sessionId = "s1"): RestoreEvent => ({ type: "fail", sessionId, run, error });
const received = (sessionId: string, restored: boolean): RestoreEvent => ({ type: "plan-received", sessionId, restored });
const says = (state: string | null, sessionId = "s1"): RestoreEvent => ({ type: "attach-state", sessionId, state });

describe("one press, one reattach", () => {
  it("starts an attempt in `dispatching`, with no terminal yet", () => {
    expect(run(started())).toEqual({ sessionId: "s1", run: 1, phase: "dispatching", terminalId: null, startedAt: T0 });
  });

  it("ignores every press while one is in flight", () => {
    // Not a cosmetic guard. Each press resumes the SAME conversation in
    // ANOTHER terminal and each lands its own ExitPlanMode: on 08/26 three
    // clicks 40s apart put two duplicate revisions on one plan and left three
    // claudes racing to hold it.
    const st = all(started(), started("s1", 2, T0 + 5_000), dispatched(), started("s1", 3, T0 + 9_000));
    expect(st.s1).toMatchObject({ run: 1, startedAt: T0, terminalId: "term-1", phase: "waiting" });
    expect(isReattaching(st, "s1")).toBe(true);
  });

  it("another plan's press is its own: each keeps its own attempt", () => {
    const st = all(started("s1"), started("s2", 2), fail("nope", 2, "s2"));
    expect(isReattaching(st, "s1")).toBe(true);
    expect(st.s2.phase).toBe("failed");
  });

  it("lets a failed attempt be tried again, with a fresh deadline", () => {
    const again = run(started(), fail("nope"), started("s1", 2, T0 + 60_000))!;
    expect(again).toMatchObject({ phase: "dispatching", startedAt: T0 + 60_000, run: 2 });
    expect(again.error).toBeUndefined();
  });
});

describe("asking before a working agent is stopped", () => {
  it("stops being in flight, and a press answers it", () => {
    const st = all(started(), { type: "ask", sessionId: "s1", run: 1 });
    expect(st.s1.phase).toBe("asking");
    expect(isReattaching(st, "s1")).toBe(false);
    expect(reduceRestores(st, started("s1", 2)).s1.phase).toBe("dispatching");
  });

  it("no is no: nothing is left on screen, and no deadline turns the question into a failure", () => {
    const asking = all(started(), { type: "ask", sessionId: "s1", run: 1 });
    expect(reduceRestores(asking, { type: "timeout", sessionId: "s1", run: 1, error: "late" })).toBe(asking);
    expect(reduceRestores(asking, { type: "drop", sessionId: "s1" })).toEqual({});
  });

  it("an earlier press can't ask on a later one's behalf", () => {
    const st = all(started(), fail("late"), started("s1", 2));
    expect(reduceRestores(st, { type: "ask", sessionId: "s1", run: 1 })).toBe(st);
  });
});

describe("the terminal it runs in", () => {
  it("is the one it was handed to", () => {
    expect(run(started(), dispatched("s1", "term-7"))).toMatchObject({ terminalId: "term-7", phase: "waiting", history: "available" });
  });

  it("is none when it went to a Codex still running", () => {
    expect(run(started(), dispatched("s1", null))).toMatchObject({ terminalId: null, phase: "waiting" });
  });

  it("ignores a dispatch belonging to another plan, or to a press that is over", () => {
    expect(run(started("s1"), dispatched("s2", "term-9"))!.phase).toBe("dispatching");
    expect(run(started(), fail("timed out"), started("s1", 2), dispatched("s1", "term-1", 1))!.phase).toBe("dispatching");
  });

  it("never un-fails an attempt that already died", () => {
    expect(run(started(), fail("spawn timed out"), dispatched())).toMatchObject({ phase: "failed", error: "spawn timed out" });
  });
});

describe("completion", () => {
  it("closes when its plan is back, restored or newly written", () => {
    expect(run(started(), dispatched(), received("s1", true))).toBeNull();
    expect(run(started(), dispatched(), received("s1", false))).toBeNull();
  });

  it("closes a failure too: a reattach declared dead can still land", () => {
    expect(run(started(), dispatched(), fail("two minutes"), received("s1", true))).toBeNull();
  });

  it("closes the one waiting when the resume came back under a new session id", () => {
    // `claude --resume` can fork; the sentinel carries the HELD plan's id and
    // the daemon rebinds on that. `restored` is the only witness.
    expect(run(started(), dispatched(), received("forked", true))).toBeNull();
    // With two waiting it could be either's: each summary settles its own.
    const two = all(started("s1"), dispatched("s1"), started("s2", 2), dispatched("s2", "t2", 2));
    expect(reduceRestores(two, received("forked", true))).toBe(two);
  });

  it("is not closed by another plan arriving", () => {
    expect(run(started(), dispatched(), received("other", false))!.phase).toBe("waiting");
  });

  it("closes on the summary when the session is held again", () => {
    expect(run(started(), says("detached"), dispatched(), says("held"))).toBeNull();
    // A press is on a plan the summary already calls detached.
    expect(run({ type: "start", sessionId: "s1", run: 1, at: T0, detached: true }, dispatched(), says("held"))).toBeNull();
  });

  it("a summary that hasn't caught up with the detach never closes it", () => {
    // The automatic one starts on `session-detached` itself; the summary on
    // hand may still say held (or idle, mid-revision) for a moment.
    for (const state of ["held", "idle", "detached", null]) expect(run(started(), dispatched(), says(state))!.phase).toBe("waiting");
  });
});

describe("failure stays on screen and stays actionable", () => {
  it("expires into a visible failure", () => {
    // Silently reverting is indistinguishable from never having pressed, which
    // is how one quietly-dead restore became three live claudes.
    const a = run(started(), dispatched(), { type: "timeout", sessionId: "s1", run: 1, error: "hasn't answered in two minutes" })!;
    expect(a.phase).toBe("failed");
    expect(a.error).toContain("two minutes");
  });

  it("keeps the FIRST reason when the deadline follows a real failure", () => {
    expect(run(started(), fail("write refused"), { type: "timeout", sessionId: "s1", run: 1, error: "late" })!.error).toBe("write refused");
  });

  it("nothing late from an earlier press touches the next: not its failure, not its deadline", () => {
    const st = all(started(), fail("first"), started("s1", 2, T0 + 60_000), dispatched("s1", "term-2", 2));
    expect(reduceRestores(st, fail("late", 1))).toBe(st);
    expect(reduceRestores(st, { type: "timeout", sessionId: "s1", run: 1, error: "late" })).toBe(st);
  });

  it("times out from the press, not from the last re-render", () => {
    const a = run(started(), dispatched())!;
    expect(restoreDeadlineIn(a, T0)).toBe(RESTORE_TIMEOUT_MS);
    expect(restoreDeadlineIn(a, T0 + 100_000)).toBe(RESTORE_TIMEOUT_MS - 100_000);
    expect(restoreDeadlineIn(a, T0 + RESTORE_TIMEOUT_MS + 5_000)).toBe(0);
  });
});
