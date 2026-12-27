// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DetachReason, SessionSummary } from "../types";
import type { ReadinessItem } from "./readiness";
import type { ReattachIo, Release } from "./reattach";
import { createController, HEARD_WAIT_MS, type ControllerDeps, type ReattachController } from "./reattachController";
import { noteTerminalClosed, noteTerminalInput, noteTerminalInterrupted } from "./userStops";

// The controller on the real reattach and a fake clock: the guards as the
// reviewer would live them — a wait that ran out, a crash, a resume, a
// failure, the pause, the give-up.

const summary = (over: Partial<SessionSummary> = {}): SessionSummary => ({
  sessionId: "s1",
  projectName: "p",
  projectPath: "/p",
  latestVersion: 1,
  revisions: [],
  createdAt: 0,
  updatedAt: 0,
  status: "in_review",
  pendingCount: 0,
  awaitingReview: false,
  held: false,
  attachState: "detached",
  backend: "claude-code",
  ...over,
});

let deps: { current: ControllerDeps };
let open: Set<string>;
let blockers: ReadinessItem[];
let release: Release;
/** Every resume typed, by session. */
let starts: string[];
let io: ReattachIo;
let ctl: ReattachController;

beforeEach(() => {
  vi.useFakeTimers();
  starts = [];
  open = new Set(["s1", "s2", "s3"]);
  blockers = [];
  release = { state: "free", terminalId: null };
  deps = { current: { summaries: [summary()], sessionTerminals: new Map([["s1", "t1"]]) } };
  io = {
    find: (id) => deps.current.summaries.find((s) => s.sessionId === id),
    isOpen: (id) => open.has(id),
    terminalOf: () => null,
    health: async () => ({ bins: { claudeBin: "/c", codexBin: null, cursorBin: null, antigravityBin: null }, blockers }),
    codexLive: async () => "none",
    release: async () => release,
    unarchive: async () => {},
    prepare: async () => ({ cwd: "/p", history: "available", relocated: false, primed: true }),
    arm: async () => {},
    atShell: async () => false,
    usable: async () => false,
    terminalIsOpen: () => false,
    closeTerminal: () => {},
    openTerminal: async () => "new",
    bind: () => {},
    type: async (sessionId) => (starts.push(sessionId), { ok: true }),
    clipboard: async () => {},
    refresh: () => {},
    toast: () => {},
  };
  ctl = createController(deps, io);
});
afterEach(() => vi.useRealTimers());

const show = (...summaries: SessionSummary[]) => {
  deps.current = { ...deps.current, summaries };
  ctl.sync();
};
const settle = () => vi.advanceTimersByTimeAsync(0);
/** The resumed CLI refuses the write: a failure on the spot. */
const refuse = () => {
  io.type = async (sessionId) => (starts.push(sessionId), { ok: false, stage: "launch", reason: "boom" });
};

describe("only a crash comes back by itself, and only a plan that is open", () => {
  it("the wait ran out, Redline restarted, an approval undone, archived: never", async () => {
    for (const reason of ["expired", "restarted", "undone", "archived"] satisfies DetachReason[]) ctl.detached("s1", reason);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(starts).toEqual([]);
  });

  it("the agent crashed and the plan is open: at once, on its own", async () => {
    ctl.detached("s1", "lost");
    await settle();
    expect(starts).toEqual(["s1"]);
  });

  it("the agent crashed but the plan is closed: never", async () => {
    open.clear();
    ctl.detached("s1", "lost");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(starts).toEqual([]);
  });

  it("closed while it waits to try again: that try never happens", async () => {
    refuse();
    ctl.detached("s1", "lost");
    await settle();
    open.clear();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(starts).toHaveLength(1);
  });

  it("something still has the conversation open: not a crash, and not looked at again", async () => {
    release = { state: "idle" };
    ctl.detached("s1", "lost");
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(starts).toEqual([]);
  });

  it("never for a plan the reviewer approved, or a terminal they closed or interrupted", async () => {
    show(summary({ status: "approved" }));
    ctl.detached("s1", "lost");
    noteTerminalClosed("t-closed");
    noteTerminalInterrupted("t-esc", Date.now());
    deps.current = { ...deps.current, sessionTerminals: new Map([["s2", "t-closed"], ["s3", "t-esc"]]) };
    show(summary({ sessionId: "s2" }), summary({ sessionId: "s3" }));
    ctl.detached("s2", "lost");
    ctl.detached("s3", "lost");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(starts).toEqual([]);
  });

  it("`/exit` then `exit`: never resumed", async () => {
    deps.current = { ...deps.current, sessionTerminals: new Map([["s1", "t-ctl-exit"]]) };
    noteTerminalInput("t-ctl-exit", "/exit\r", Date.now());
    noteTerminalInput("t-ctl-exit", "exit\r", Date.now());
    ctl.detached("s1", "lost");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(starts).toEqual([]);
  });

  it("Ctrl-C, then the watchdog's detach a minute and a half later: never resumed", async () => {
    deps.current = { ...deps.current, sessionTerminals: new Map([["s1", "t-ctl-cc"]]) };
    noteTerminalInterrupted("t-ctl-cc", Date.now());
    await vi.advanceTimersByTimeAsync(110_000);
    ctl.detached("s1", "lost");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(starts).toEqual([]);
  });
});

describe("the automatic one, end to end", () => {
  it("starts at once, then after 10 s, then 30 s, then stops", async () => {
    refuse();
    ctl.detached("s1", "lost");
    await settle();
    expect(starts).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(9_990);
    expect(starts).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(20);
    expect(starts).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(29_900);
    expect(starts).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(200);
    expect(starts).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(starts).toHaveLength(3); // never a loop
  });

  it("a session that comes back stops the wait; dying again spends from the same three", async () => {
    ctl.detached("s1", "lost");
    await settle();
    ctl.planReceived("s1", true);
    show(summary({ attachState: "held" }));
    show(summary());
    ctl.detached("s1", "lost");
    await vi.advanceTimersByTimeAsync(9_000);
    expect(starts).toHaveLength(1); // the second try waits 10 s, not 0
    await vi.advanceTimersByTimeAsync(1_000);
    expect(starts).toHaveLength(2);
  });

  it("one at a time: agents that died together come back one after another", async () => {
    show(summary({ sessionId: "s1" }), summary({ sessionId: "s2" }));
    ctl.detached("s1", "lost");
    ctl.detached("s2", "lost");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(starts).toEqual(["s1"]);
    ctl.planReceived("s1", true);
    await settle();
    expect(starts).toEqual(["s1", "s2"]);
  });

  it("a press while it waits takes over: no automatic one behind it", async () => {
    refuse();
    ctl.detached("s1", "lost");
    await settle();
    await ctl.press("s1");
    expect(starts).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(starts).toHaveLength(2);
  });

  it("a blocker stops it after one look", async () => {
    blockers = [{ id: "x", label: "Claude isn't installed" } as unknown as ReadinessItem];
    ctl.detached("s1", "lost");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(starts).toEqual([]);
  });

  it("archiving ends the wait to try again", async () => {
    refuse();
    ctl.detached("s1", "lost");
    await settle();
    void ctl.archived("s1", false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(starts).toHaveLength(1);
  });
});

describe("the detach is a fact", () => {
  it("the summary on hand, still held, doesn't settle it", async () => {
    // The live order: the event arrives, App only starts its refresh, the
    // summary still says held.
    show(summary({ attachState: "held", held: true }));
    ctl.detached("s1", "lost");
    await settle();
    expect(starts).toEqual([]); // waiting for the refresh, not settled
    show(summary());
    await settle();
    expect(starts).toEqual(["s1"]);
  });

  it("with no refresh at all, the event's word stands", async () => {
    show(summary({ attachState: "idle" }));
    ctl.detached("s1", "lost");
    await vi.advanceTimersByTimeAsync(HEARD_WAIT_MS - 1);
    expect(starts).toEqual([]);
    await vi.advanceTimersByTimeAsync(11); // the first try, due at once
    expect(starts).toEqual(["s1"]);
  });

  it("a refresh since the event that says it is back wins", async () => {
    show(summary({ attachState: "held" }));
    ctl.detached("s1", "lost");
    show(summary({ attachState: "held" }));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(starts).toEqual([]);
  });
});
