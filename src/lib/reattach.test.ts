// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SessionSummary } from "../types";
import type { ReadinessItem } from "./readiness";
import { createReattach, GONE_LOOKS, WATCH_MS, type MayEnd, type Reattach, type ReattachIo, type Release } from "./reattach";
import { RESTORE_TIMEOUT_MS } from "./restoreAttempt";

// Every row of what Reattach does, and every way a step can land late, twice
// or never — against a fake app, so what was ended, typed and armed is a list.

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

let plan: SessionSummary | undefined;
let log: string[];
let release: (mayEnd: MayEnd) => Release | Promise<Release>;
let codex: (stop: boolean) => "none" | "started" | "busy" | Promise<"none" | "started" | "busy">;
let blockers: ReadinessItem[];
let shell: Record<string, boolean>;
let terminal: string | null;
let open: boolean;
let onWall: Set<string>;
let io: ReattachIo;
let toasts: string[];

/** A promise the test settles when it wants the step to finish. */
const later = <T>() => {
  let done!: (v: T) => void;
  const promise = new Promise<T>((r) => (done = r));
  return { promise, done };
};
const free = (terminalId: string | null = null): Release => ({ state: "free", terminalId });

beforeEach(() => {
  vi.useFakeTimers();
  plan = summary();
  log = [];
  toasts = [];
  release = () => free();
  codex = () => "none";
  blockers = [];
  shell = {};
  terminal = null;
  open = false;
  onWall = new Set();
  let opened = 0;
  io = {
    find: () => plan,
    isOpen: () => open,
    terminalOf: () => terminal,
    health: async () => ({ bins: { claudeBin: "/bin/claude", codexBin: "/bin/codex", cursorBin: null, antigravityBin: null }, blockers }),
    codexLive: async (_s, _p, stop) => (log.push(`codex${stop ? ":stop" : ""}`), codex(stop)),
    release: async (_s, terminalId, _b, mayEnd) => (log.push(`release:${terminalId}:${mayEnd}`), release(mayEnd)),
    unarchive: async () => void log.push("unarchive"),
    prepare: async () => (log.push("prepare"), { cwd: "/p", history: "available", relocated: false, primed: true }),
    arm: async (_s, on) => void log.push(on ? "arm" : "disarm"),
    atShell: async (id) => shell[id] ?? false,
    usable: async (id) => shell[id] ?? false,
    terminalIsOpen: (id) => onWall.has(id),
    closeTerminal: (id) => void log.push(`close:${id}`),
    openTerminal: async () => (log.push("open"), `new${++opened}`),
    bind: (_s, id) => ((terminal = id), void log.push(`bind:${id}`)),
    type: async (_s, id, data, fresh, ready) => {
      try {
        await ready();
      } catch (e) {
        return { ok: false, stage: "launch", reason: String(e) };
      }
      log.push(`type:${id}:${data.startsWith("\x15") ? "cleared" : "plain"}${fresh ? ":fresh" : ""}`);
      return { ok: true };
    },
    clipboard: async (text) => void log.push(`copied:${text.includes("--resume")}`),
    refresh: () => void log.push("refresh"),
    toast: ({ message }) => void toasts.push(message),
  };
});
afterEach(() => vi.useRealTimers());

const make = () => createReattach(io, () => {});
const at = (r: Reattach) => r.attempts().s1;
const typed = () => log.filter((x) => x.startsWith("type:"));

describe("what Reattach does, by what became of the session", () => {
  it("the CLI has exited: resumes it, armed before the command, in a terminal out of sight", async () => {
    const r = make();
    await r.run("s1", "press");
    expect(log).toEqual(["release:null:idle", "prepare", "arm", "open", "bind:new1", "release:null:nothing", "type:new1:plain:fresh"]);
    expect(at(r)).toMatchObject({ phase: "waiting", terminalId: "new1" });
  });

  it("its terminal is still there, at its shell: resumes in it, clearing the line first", async () => {
    terminal = "t1";
    shell.t1 = true;
    release = () => free("t1");
    await make().run("s1", "press");
    expect(log).toEqual(["release:t1:idle", "prepare", "arm", "bind:t1", "release:t1:nothing", "type:t1:cleared"]);
  });

  it("Claude is open but idle: that CLI ends, and the same terminal resumes it", async () => {
    terminal = "t1";
    release = (mayEnd) => {
      expect(mayEnd).toBe(shell.t1 ? "nothing" : "idle");
      shell.t1 = true; // the shell is back
      return free("t1");
    };
    await make().run("s1", "press");
    expect(log).toContain("type:t1:cleared");
    expect(log).not.toContain("open");
  });

  it("Codex is open but idle: the live session is asked, and nothing is ended or typed", async () => {
    plan = summary({ backend: "codex" });
    codex = () => "started";
    const r = make();
    await r.run("s1", "press");
    expect(log).toEqual(["codex"]);
    expect(at(r)).toMatchObject({ phase: "waiting", terminalId: null });
  });

  it("the agent is busy: asks first; yes stops it, no leaves it", async () => {
    let ended = false;
    release = (mayEnd) => ((ended ||= mayEnd === "working") ? free("t1") : { state: "busy" });
    const r = make();
    await r.run("s1", "press");
    expect(at(r).phase).toBe("asking");
    expect(log).toEqual(["release:null:idle"]);
    r.dispatch({ type: "drop", sessionId: "s1" });
    expect(at(r)).toBeUndefined();
    expect(log).toEqual(["release:null:idle"]);

    await r.run("s1", "press");
    await r.run("s1", "stop");
    expect(log.slice(2, 4)).toEqual(["release:null:working", "prepare"]);
    expect(at(r).phase).toBe("waiting");
  });

  it("Codex busy asks too, and yes stops its turn", async () => {
    plan = summary({ backend: "codex" });
    codex = (stop) => (stop ? "started" : "busy");
    const r = make();
    await r.run("s1", "press");
    expect(at(r).phase).toBe("asking");
    await r.run("s1", "stop");
    expect(log).toEqual(["codex", "codex:stop"]);
    expect(at(r).phase).toBe("waiting");
  });

  it("open in another terminal app: says to close it there, and touches nothing", async () => {
    release = () => ({ state: "elsewhere" });
    const r = make();
    await r.run("s1", "press");
    expect(at(r)).toMatchObject({ phase: "failed", error: "Claude is open in another terminal app. Close it there, then try again." });
    expect(log).toEqual(["release:null:idle"]);
  });

  it("not sure whose it is: says so instead of ending it", async () => {
    release = () => ({ state: "unsure", why: "Something else is running in this plan's terminal." });
    const r = make();
    await r.run("s1", "stop");
    expect(at(r)).toMatchObject({ phase: "failed", error: "Something else is running in this plan's terminal." });
    expect(typed()).toEqual([]);
  });

  it("already back: nothing to do but look again", async () => {
    release = () => ({ state: "held" });
    const r = make();
    await r.run("s1", "press");
    expect(at(r)).toBeUndefined();
    expect(log).toEqual(["release:null:idle", "refresh"]);
  });

  it("an archived plan comes out of the archive, or its wait would end as it began", async () => {
    plan = summary({ archivedAt: 5 });
    await make().run("s1", "press");
    expect(log.indexOf("unarchive")).toBeLessThan(log.indexOf("prepare"));
    expect(log).toContain("unarchive");
  });
});

describe("a failed Reattach says why and can be tried again", () => {
  it("what has to be fixed first is named, with nothing ended or opened", async () => {
    blockers = [{ id: "codex-login", label: "Codex isn't signed in" } as unknown as ReadinessItem];
    const r = make();
    expect(await r.run("s1", "press")).toBe("blocked");
    expect(at(r)).toMatchObject({ phase: "failed", error: "Codex isn't signed in", blockers });
    expect(log).toEqual([]);
    blockers = [];
    await r.run("s1", "press");
    expect(at(r).phase).toBe("waiting");
  });

  it("every step that throws lands as its reason", async () => {
    const r = make();
    io.health = async () => Promise.reject(new Error("no answer"));
    await r.run("s1", "press");
    expect(at(r).error).toBe("Redline couldn't check Claude: no answer");
    io.health = async () => ({ bins: { claudeBin: "/c", codexBin: null, cursorBin: null, antigravityBin: null }, blockers: [] });
    io.release = async () => Promise.reject("Claude didn't close");
    await r.run("s1", "press");
    expect(at(r)).toMatchObject({ phase: "failed", error: "Claude didn't close" });
    expect(typed()).toEqual([]);
  });

  it("no terminal, or a refused write, takes the arming back", async () => {
    // Left armed, the next real plan from this session would be read as this
    // attempt's answer and its text dropped.
    const r = make();
    io.openTerminal = async () => null;
    await r.run("s1", "press");
    expect(at(r).error).toBe("Redline couldn't open a terminal.");
    expect(log.slice(-2)).toEqual(["arm", "disarm"]);
    io.openTerminal = async () => "new9";
    io.type = async () => ({ ok: false, stage: "launch", reason: "gone" });
    await r.run("s1", "press");
    expect(at(r).error).toBe("Redline couldn't type into its terminal: gone");
    expect(log[log.length - 1]).toBe("disarm");
  });

  it("no spinner without an end: two minutes, then why, disarmed", async () => {
    const r = make();
    await r.run("s1", "press");
    await vi.advanceTimersByTimeAsync(RESTORE_TIMEOUT_MS - 1);
    expect(at(r).phase).toBe("waiting");
    await vi.advanceTimersByTimeAsync(1);
    expect(at(r)).toMatchObject({ phase: "failed" });
    expect(at(r).error).toContain("two minutes");
    expect(log[log.length - 1]).toBe("disarm");
  });

  it("a health check that never answers ends too", async () => {
    io.health = () => new Promise(() => {});
    const r = make();
    void r.run("s1", "press");
    await vi.advanceTimersByTimeAsync(RESTORE_TIMEOUT_MS);
    expect(at(r).phase).toBe("failed");
  });
});

describe("races", () => {
  it("someone resumed it after it was looked at: a press types nothing either, and says so", async () => {
    let looks = 0;
    release = () => (++looks === 1 ? free() : { state: "idle" });
    const r = make();
    await r.run("s1", "press");
    expect(typed()).toEqual([]);
    expect(at(r)).toMatchObject({ phase: "failed", error: "Claude has this plan's conversation open again. Try again." });
    expect(log.slice(-2)).toEqual(["close:new1", "disarm"]);
  });

  it("pressed twice: one resume", async () => {
    const r = make();
    const [a, b] = await Promise.all([r.run("s1", "press"), r.run("s1", "press")]);
    expect([a, b]).toEqual(["started", "busy"]);
    expect(typed()).toHaveLength(1);
  });

  it("the CLI exits on its own while it is being ended: the same as exited", async () => {
    // `plan_cli_release` finds nothing to end and says free.
    terminal = "t1";
    const slow = later<Release>();
    release = () => slow.promise;
    const r = make();
    const going = r.run("s1", "press");
    await vi.advanceTimersByTimeAsync(0);
    shell.t1 = true;
    slow.done(free(null));
    await going;
    expect(typed()).toEqual(["type:t1:cleared"]);
  });

  it("the resumed CLI closes before the plan is back: says so without waiting two minutes", async () => {
    const r = make();
    await r.run("s1", "press");
    // Still starting: a bare shell for a look or two is not a CLI that left.
    shell.new1 = true;
    await vi.advanceTimersByTimeAsync(WATCH_MS * (GONE_LOOKS - 1));
    expect(at(r).phase).toBe("waiting");
    shell.new1 = false;
    await vi.advanceTimersByTimeAsync(WATCH_MS);
    shell.new1 = true;
    await vi.advanceTimersByTimeAsync(WATCH_MS * GONE_LOOKS);
    expect(at(r)).toMatchObject({ phase: "failed", error: "Claude closed before the plan came back." });
  });

  it("a press that timed out and then finishes types nothing over the next one", async () => {
    const slow = later<Release>();
    release = () => slow.promise;
    const r = make();
    const first = r.run("s1", "press");
    await vi.advanceTimersByTimeAsync(RESTORE_TIMEOUT_MS);
    expect(at(r).phase).toBe("failed");
    release = () => free();
    await r.run("s1", "press");
    slow.done(free("t1"));
    await first;
    expect(typed()).toEqual(["type:new1:plain:fresh"]);
    expect(at(r).phase).toBe("waiting");
  });

  it("overtaken while arming: takes back only its own", async () => {
    const slow = later<void>();
    io.arm = (_s, on) => (log.push(on ? "arm" : "disarm"), on ? slow.promise : Promise.resolve());
    const r = make();
    const going = r.run("s1", "press");
    await vi.advanceTimersByTimeAsync(0);
    r.dispatch({ type: "drop", sessionId: "s1" }); // archived under it
    slow.done();
    await going;
    expect(log.slice(-2)).toEqual(["arm", "disarm"]);
    expect(typed()).toEqual([]);
  });

  it("the plan is back: over, and nothing is disarmed after it", async () => {
    const r = make();
    await r.run("s1", "press");
    r.dispatch({ type: "plan-received", sessionId: "s1", restored: true });
    expect(at(r)).toBeUndefined();
    await vi.advanceTimersByTimeAsync(RESTORE_TIMEOUT_MS);
    expect(log).not.toContain("disarm");
  });
});

describe("the automatic one", () => {
  it("ends nothing, ever: looks, and only resumes what is gone", async () => {
    const r = make();
    expect(await r.run("s1", "auto")).toBe("started");
    // Twice: before a word is said, and right before the command is typed.
    expect(log.filter((x) => x.startsWith("release"))).toEqual(["release:null:nothing", "release:null:nothing"]);
  });

  it("a conversation still open is no crash: not a word on screen", async () => {
    for (const state of ["idle", "busy", "elsewhere", "held"] as const) {
      release = () => ({ state });
      const r = make();
      expect(await r.run("s1", "auto")).toBe("alive");
      expect(at(r)).toBeUndefined();
    }
    expect(typed()).toEqual([]);
  });

  it("can't tell, or a Codex mid-turn: leaves it alone", async () => {
    io.release = async () => Promise.reject("no");
    expect(await make().run("s1", "auto")).toBe("alive");
    io.release = async () => free();
    plan = summary({ backend: "codex" });
    codex = () => "busy";
    const r = make();
    expect(await r.run("s1", "auto")).toBe("alive");
    expect(at(r)).toBeUndefined();
  });

  it("someone resumed it while the new shell was starting: nothing typed, nothing said", async () => {
    terminal = "t1";
    let looks = 0;
    for (const state of ["idle", "busy", "elsewhere", "held"] as const) {
      release = () => (++looks % 2 ? free() : { state });
      log.length = 0;
      const r = make();
      expect(await r.run("s1", "auto")).toBe("alive");
      expect(typed()).toEqual([]);
      expect(at(r)).toBeUndefined();
      expect(terminal).toBe("t1");
      expect(log.filter((x) => /^(close|disarm)/.test(x))).toEqual([expect.stringMatching(/^close:new/), "disarm"]);
    }
    expect(toasts).toEqual([]);
  });

  it("a press that lands while it looks wins", async () => {
    const slow = later<Release>();
    release = () => slow.promise;
    const r = make();
    const auto = r.run("s1", "auto");
    release = () => free();
    await r.run("s1", "press");
    slow.done(free());
    expect(await auto).toBe("busy");
    expect(typed()).toHaveLength(1);
  });
});

describe("Copy command", () => {
  it("ends nothing, and warns while a CLI still has the conversation", async () => {
    await make().copy("s1");
    expect(log).toEqual(["release:null:nothing", "prepare", "arm", "copied:true"]);
    expect(toasts[0]).toContain("Paste it into a terminal");
    release = () => ({ state: "idle" });
    await make().copy("s1");
    expect(toasts[1]).toContain("quit it there before you paste");
  });

  it("a refused clipboard says so", async () => {
    io.clipboard = async () => Promise.reject(new Error("denied"));
    await make().copy("s1");
    expect(toasts).toEqual(["Couldn't copy the command: denied"]);
  });
});

describe("resuming the conversation for a build", () => {
  it("frees it first, and never beside a CLI that has it", async () => {
    release = () => free("t1");
    expect(await make().free("s1")).toEqual({ ok: true, terminalId: "t1" });
    release = () => ({ state: "busy" });
    expect(await make().free("s1")).toEqual({ ok: false, why: "Claude is still working on this plan in its terminal." });
    expect(log.every((x) => x.endsWith(":idle"))).toBe(true);
  });
});

describe("closing a plan", () => {
  beforeEach(() => {
    terminal = "t1";
    shell.t1 = true;
  });

  it("detached with nothing running: its leftover terminal ends", async () => {
    await make().closed("s1");
    expect(log).toEqual(["close:t1"]);
  });

  it("anything still in it, a waiting agent, or a terminal the reviewer has up: left alone", async () => {
    shell.t1 = false;
    await make().closed("s1");
    shell.t1 = true;
    plan = summary({ attachState: "held" });
    await make().closed("s1");
    plan = summary({ status: "approved" });
    await make().closed("s1");
    plan = summary();
    onWall.add("t1");
    await make().closed("s1");
    onWall.clear();
    const r = make();
    await r.run("s1", "press");
    log.length = 0;
    await r.closed("s1");
    expect(log).toEqual([]);
  });

  it("opened again while its terminal is looked at: kept", async () => {
    io.usable = async () => ((open = true), true);
    await make().closed("s1");
    expect(log).toEqual([]);
  });
});

describe("archiving a plan", () => {
  beforeEach(() => {
    terminal = "t1";
  });

  it("ends an agent that was on the plan, working or not, and its terminal", async () => {
    release = () => ((shell.t1 = true), free("t1"));
    await make().archived("s1", true);
    expect(log).toEqual(["release:t1:working", "close:t1"]);
  });

  it("one that wasn't, only while it is idle", async () => {
    release = () => ((shell.t1 = true), free("t1"));
    await make().archived("s1", false);
    expect(log).toEqual(["release:t1:idle", "close:t1"]);
  });

  it("told to go ahead after the wait lapsed, it is building: left alone, and said", async () => {
    release = (mayEnd) => (mayEnd === "working" ? free("t1") : { state: "busy" });
    await make().archived("s1", false);
    expect(log).toEqual(["release:t1:idle"]);
    expect(toasts).toEqual(["Archived. Claude is still working in its terminal, so Redline left it alone."]);
  });

  it("an approved plan's agent may be building it: let be", async () => {
    plan = summary({ status: "approved" });
    await make().archived("s1", true);
    expect(log).toEqual([]);
  });

  it("not sure: left alone, and said", async () => {
    release = () => ({ state: "unsure", why: "x" });
    await make().archived("s1", true);
    expect(log).toEqual(["release:t1:working"]);
    expect(toasts).toEqual(["Archived. Claude may still be open in its terminal, so Redline left it alone."]);
  });

  it("mid-reattach: the reattach stops, and the CLI that was only just starting is looked at again", async () => {
    const r = make();
    await r.run("s1", "press");
    log.length = 0;
    let looks = 0;
    release = () => (++looks === 1 ? { state: "unsure", why: "starting" } : ((shell.new1 = true), free("new1")));
    // Detached, so nobody was on the plan; but Redline started this one.
    const done = r.archived("s1", false);
    expect(at(r)).toBeUndefined();
    await vi.advanceTimersByTimeAsync(WATCH_MS);
    await done;
    expect(log).toEqual(["disarm", "release:new1:working", "release:new1:working", "close:new1"]);
  });
});
