// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian

// Reattach: one press gets a plan's agent waiting on it again, whatever ended
// the wait.
//
// | The session                    | What it does                              |
// |--------------------------------|-------------------------------------------|
// | its CLI has exited             | resumes it                                |
// | Claude is open but idle        | ends that CLI, resumes in its terminal    |
// | Codex is open but idle         | asks the live session for the plan again  |
// | the agent is busy              | asks first                                |
// | open in another terminal app   | says to close it there                    |
//
// `plan_cli_release` decides which, and is the only thing that ever ends a
// process: one CLI, confirmed to be this plan's. Whatever it can't be sure of
// is said, not done.
//
// The resume itself is a compact visible trigger with a hidden protocol
// (`resumeCommand`); the daemon then holds the plan it already has, so no
// mark is touched and no version is added. Every step runs through
// `ReattachIo` so the order — and what a stale, double or interrupted press
// does — can be pinned by a test.

import type { DetachReason, SessionSummary } from "../types";
import type { HandoffResult } from "./terminalHandoff";
import type { ReadinessItem } from "./readiness";
import { harnessShortLabel, resolveRestoreHarness, restoreCopiedNote, type HarnessDecision, type RestoreHarness, type RestoreNote, type RestorePrep } from "./restoreHarness";
import { isReattaching, reduceRestores, restoreDeadlineIn, type RestoreAttempts, type RestoreEvent } from "./restoreAttempt";
import { buildResumeCommand, codexRestorePrompt } from "./resumeCommand";

/** `plan_cli::Release`. */
export type Release =
  | { state: "free"; terminalId: string | null }
  | { state: "idle" | "busy" | "elsewhere" | "held" }
  | { state: "unsure"; why: string };

/** How far `plan_cli_release` may go. */
export type MayEnd = "nothing" | "idle" | "working";

export interface Bins {
  claudeBin: string | null;
  codexBin: string | null;
  cursorBin: string | null;
  antigravityBin: string | null;
}

export interface ReattachIo {
  find(sessionId: string): SessionSummary | undefined;
  /** The plan is open in a tab. */
  isOpen(sessionId: string): boolean;
  /** The terminal its CLI runs, or last ran, in. */
  terminalOf(sessionId: string): string | null;
  /** The harness's binaries, and what stands in the way. Rejects when it
   *  can't be checked. */
  health(harness: RestoreHarness): Promise<{ bins: Bins; blockers: ReadinessItem[] }>;
  codexLive(sessionId: string, prompt: string, stop: boolean): Promise<"none" | "started" | "busy">;
  release(sessionId: string, terminalId: string | null, backend: RestoreHarness, mayEnd: MayEnd): Promise<Release>;
  unarchive(sessionId: string): Promise<void>;
  prepare(sessionId: string, projectPath: string | null, backend: RestoreHarness): Promise<RestorePrep>;
  arm(sessionId: string, armed: boolean): Promise<void>;
  /** Nothing is running in it. */
  atShell(terminalId: string): Promise<boolean>;
  /** One of the dock's terminals, standing at its shell. */
  usable(terminalId: string): Promise<boolean>;
  /** On a wall or in an Agent tab the reviewer has up. */
  terminalIsOpen(terminalId: string): boolean;
  /** End it, tab and shell, as its own ✕ does. */
  closeTerminal(terminalId: string): void;
  /** A new terminal, out of sight. */
  openTerminal(cwd: string | null): Promise<string | null>;
  /** This terminal is the plan's conversation from now on. */
  bind(sessionId: string, terminalId: string): void;
  /** `ready` runs once its shell is, right before the write; a throw stops it. */
  type(sessionId: string, terminalId: string, data: string, freshShell: boolean, ready: () => Promise<void>): Promise<HandoffResult>;
  clipboard(text: string): Promise<void>;
  /** Re-read the summaries. */
  refresh(): void;
  toast(note: RestoreNote): void;
}

/** What a run came to, for the automatic one that started it. */
export type AutoStart =
  | "started"
  /** A press has it. */
  | "busy"
  /** Something the reviewer has to fix. */
  | "blocked"
  /** Something still has the conversation open. */
  | "alive";

export type How = "press" | "stop" | "auto";

/** While it waits for the plan, how often its terminal is looked at, and how
 *  many looks in a row must find the bare shell before its CLI counts as
 *  gone: a shell still starting up reads as bare too. */
export const WATCH_MS = 3_000;
export const GONE_LOOKS = 3;

/** A line the shell was left holding goes before the command is typed. */
const CLEAR_LINE = "\x15";

export interface Reattach {
  attempts(): RestoreAttempts;
  run(sessionId: string, how: How, opts?: { undone?: boolean }): Promise<AutoStart>;
  dispatch(ev: RestoreEvent): void;
  copy(sessionId: string): Promise<void>;
  /** Make sure nothing has the conversation open before it is resumed for
   *  something else (a build). `why` is what to tell the reviewer. */
  free(sessionId: string): Promise<{ ok: true; terminalId: string | null } | { ok: false; why: string }>;
  /** The reviewer closed the plan's tab. */
  closed(sessionId: string): Promise<void>;
  /** …or archived the plan. `onIt`: its agent was held on it, or revising it. */
  archived(sessionId: string, onIt: boolean): Promise<void>;
  choose(sessionId: string, harness: RestoreHarness): void;
  choices(): ReadonlyMap<string, RestoreHarness>;
  decide(s: Pick<SessionSummary, "sessionId" | "backend">): HarnessDecision;
}

const reason = (e: unknown) => String(e).replace(/^Error: /, "");

export function createReattach(io: ReattachIo, changed: (prev: RestoreAttempts, next: RestoreAttempts) => void): Reattach {
  let attempts: RestoreAttempts = {};
  let runs = 0;
  const picked = new Map<string, RestoreHarness>();
  const armed = new Set<string>();

  const dispatch = (ev: RestoreEvent) => {
    const prev = attempts;
    const next = reduceRestores(prev, ev);
    if (next === prev) return;
    attempts = next;
    // Over without the plan: the next plan this session sends is a real one,
    // never this attempt's answer.
    for (const id of armed) {
      const now = next[id];
      if (now && now.phase !== "failed") continue;
      armed.delete(id);
      if (now || ev.type === "drop") void io.arm(id, false).catch(() => {});
    }
    changed(prev, next);
  };

  const decide = (s: Pick<SessionSummary, "sessionId" | "backend">) => resolveRestoreHarness({ backend: s.backend, choice: picked.get(s.sessionId) });

  /** What stops a resume, in the reviewer's words, or null for "ask". */
  const refusal = (found: Release, who: string): string | null => {
    if (found.state === "elsewhere") return `${who} is open in another terminal app. Close it there, then try again.`;
    if (found.state === "unsure") return found.why;
    return null;
  };

  async function run(sessionId: string, how: How, opts: { undone?: boolean } = {}): Promise<AutoStart> {
    const s = io.find(sessionId);
    if (!s) return "blocked";
    if (isReattaching(attempts, sessionId)) return "busy";
    const decision = decide(s);
    const { harness } = decision;
    const who = harnessShortLabel(harness);
    const auto = how === "auto";
    const id = ++runs;

    if (auto) {
      // Looked at before a word is said: a wait can drop while the CLI lives
      // on, and that is not a crash to come back from.
      const found = await io.release(sessionId, io.terminalOf(sessionId), harness, "nothing").catch(() => null);
      if (isReattaching(attempts, sessionId) || attempts[sessionId]?.phase === "asking") return "busy";
      if (found?.state !== "free") return "alive";
    }

    dispatch({ type: "start", sessionId, run: id, at: Date.now(), detached: s.attachState === "detached" });
    const mine = () => attempts[sessionId]?.run === id && attempts[sessionId].phase === "dispatching";
    const fail = (error: string, blockers?: ReadinessItem[]): AutoStart => {
      dispatch({ type: "fail", sessionId, run: id, error, blockers });
      return blockers ? "blocked" : "started";
    };
    window.setTimeout(
      () => dispatch({
        type: "timeout", sessionId, run: id,
        error: `${who} hasn't answered in two minutes. It may still be working, or be asking something in its terminal.`,
      }),
      restoreDeadlineIn(attempts[sessionId], Date.now()),
    );

    try {
      // Nothing is spent until the round trip can complete: a Codex missing
      // its sign-in or its hook opens a terminal that looks fine and never
      // gives the plan back.
      const { bins, blockers } = await io.health(harness).catch((e) => {
        throw new Error(`Redline couldn't check ${who}: ${reason(e)}`);
      });
      if (!mine()) return "started";
      if (blockers.length) return fail(blockers[0].label, blockers);

      const undone = opts.undone || s.detachReason === ("undone" satisfies DetachReason);
      // Its server holds the thread's one writer, so a resume beside it could
      // only stop at "This conversation is open in another app".
      if (harness === "codex") {
        const live = await io.codexLive(sessionId, codexRestorePrompt(sessionId, new Date(), undone), how === "stop").catch((e) => {
          throw new Error(`Redline couldn't reach Codex: ${reason(e)}`);
        });
        if (live === "started") {
          armed.add(sessionId);
          dispatch({ type: "dispatched", sessionId, run: id, terminalId: null, history: "unchecked" });
          return "started";
        }
        if (live === "busy") {
          dispatch(auto ? { type: "drop", sessionId } : { type: "ask", sessionId, run: id });
          return auto ? "alive" : "started";
        }
        if (!mine()) return "started";
      }

      let terminalId: string | null = null;
      if (!auto) {
        const found = await io.release(sessionId, io.terminalOf(sessionId), harness, how === "stop" ? "working" : "idle");
        if (!mine()) return "started";
        if (found.state === "held") {
          dispatch({ type: "drop", sessionId });
          io.refresh();
          return "started";
        }
        if (found.state === "busy" || found.state === "idle") {
          dispatch({ type: "ask", sessionId, run: id });
          return "started";
        }
        if (found.state !== "free") return fail(refusal(found, who)!);
        terminalId = found.terminalId;
      }

      // An archived plan would let go again the moment it came back.
      if (s.archivedAt) await io.unarchive(sessionId);
      const projectPath = s.projectPath || null;
      const prep = await io.prepare(sessionId, projectPath, harness);
      if (!mine()) return "started";
      // Before the command, never beside it: what it arms is spent by events
      // the command itself sets off.
      await io.arm(sessionId, true);
      armed.add(sessionId);
      if (!mine()) {
        armed.delete(sessionId);
        void io.arm(sessionId, false).catch(() => {});
        return "started";
      }

      // Back into the plan's own terminal while it stands at its shell; a new
      // one, out of sight, otherwise.
      terminalId ??= io.terminalOf(sessionId);
      if (terminalId && !(await io.usable(terminalId).catch(() => false))) terminalId = null;
      const fresh = !terminalId;
      const before = io.terminalOf(sessionId);
      terminalId ??= await io.openTerminal(projectPath);
      if (!terminalId) return fail("Redline couldn't open a terminal.");
      if (!mine()) return "started";
      io.bind(sessionId, terminalId);
      dispatch({ type: "dispatched", sessionId, run: id, terminalId, history: prep.history });
      const command = buildResumeCommand(sessionId, new Date(), prep.cwd, undone, prep.primed, { backend: harness, ...bins, model: s.model, effort: s.effort });
      // Someone can have resumed it since it was looked at: a new shell takes
      // seconds to start. Its own rc files are not looked at for a CLI.
      let found: Release = { state: "free", terminalId };
      const typed = await io.type(sessionId, terminalId, `${fresh ? "" : CLEAR_LINE}${command}\r`, fresh, async () => {
        found = await io.release(sessionId, fresh ? null : terminalId, harness, "nothing").catch((e): Release => ({ state: "unsure", why: reason(e) }));
        if (found.state !== "free") throw found.state;
      });
      found = found as Release;
      if (found.state !== "free") {
        if (before) io.bind(sessionId, before);
        if (fresh) io.closeTerminal(terminalId);
        if (!auto && found.state !== "held") return fail(refusal(found, who) ?? `${who} has this plan's conversation open again. Try again.`);
        dispatch({ type: "drop", sessionId });
        io.refresh();
        return "alive";
      }
      if (!typed.ok) return fail(`Redline couldn't type into its terminal: ${typed.reason}`);
      watch(sessionId, id, terminalId, who);
      return "started";
    } catch (e) {
      return fail(reason(e));
    }
  }

  /** The resumed CLI can close before the plan is back: its login lapsed, its
   *  conversation is gone. Say so then, not two minutes later. */
  function watch(sessionId: string, id: number, terminalId: string, who: string) {
    let bare = 0;
    const look = () => {
      const a = attempts[sessionId];
      if (a?.run !== id || a.phase !== "waiting") return;
      void io.atShell(terminalId).catch(() => false).then((at) => {
        bare = at ? bare + 1 : 0;
        if (bare >= GONE_LOOKS) dispatch({ type: "fail", sessionId, run: id, error: `${who} closed before the plan came back.` });
        else window.setTimeout(look, WATCH_MS);
      });
    };
    window.setTimeout(look, WATCH_MS);
  }

  /** The same command for a terminal of the reviewer's own. */
  async function copy(sessionId: string) {
    const s = io.find(sessionId);
    if (!s) return;
    const decision = decide(s);
    try {
      const { bins, blockers } = await io.health(decision.harness);
      if (blockers.length) return io.toast({ message: `${blockers[0].label}. Fix that first, then copy the command.`, ms: 8000 });
      const found = await io.release(sessionId, io.terminalOf(sessionId), decision.harness, "nothing").catch((): Release => ({ state: "free", terminalId: null }));
      if (s.archivedAt) await io.unarchive(sessionId);
      const prep = await io.prepare(sessionId, s.projectPath || null, decision.harness);
      await io.arm(sessionId, true).catch((e) => console.error("arm_restore failed", e));
      await io.clipboard(buildResumeCommand(sessionId, new Date(), prep.cwd, s.detachReason === "undone", prep.primed, { backend: decision.harness, ...bins, model: s.model, effort: s.effort }));
      io.toast(restoreCopiedNote(decision, prep, found.state !== "free"));
    } catch (e) {
      io.toast({ message: `Couldn't copy the command: ${reason(e)}`, ms: 8000 });
    }
  }

  async function free(sessionId: string): Promise<{ ok: true; terminalId: string | null } | { ok: false; why: string }> {
    const s = io.find(sessionId);
    const { harness } = decide(s ?? { sessionId });
    const who = harnessShortLabel(harness);
    try {
      const found = await io.release(sessionId, io.terminalOf(sessionId), harness, "idle");
      if (found.state === "free") return { ok: true, terminalId: found.terminalId };
      return { ok: false, why: refusal(found, who) ?? `${who} is still working on this plan in its terminal.` };
    } catch (e) {
      return { ok: false, why: reason(e) };
    }
  }

  /** A plan put away with nobody waiting on it leaves no bare shell behind.
   *  An agent still there, working or idle, is left as it is. */
  async function closed(sessionId: string) {
    const terminalId = io.terminalOf(sessionId);
    const leftover = () => {
      const s = io.find(sessionId);
      return !!terminalId && s?.attachState === "detached" && s.status === "in_review" &&
        !isReattaching(attempts, sessionId) && !io.isOpen(sessionId) && !io.terminalIsOpen(terminalId);
    };
    if (!leftover() || !(await io.usable(terminalId!).catch(() => false))) return;
    // Opened again while that was looked at?
    if (leftover()) io.closeTerminal(terminalId!);
  }

  /** Archiving ends the agent as well, told to stand down a moment ago, or
   *  resumed by Redline and not back yet. One that wasn't on the plan may be
   *  building it, the wait lapsed and the reviewer's word given in its own
   *  terminal: it ends only if idle. An approved plan's is let be. */
  async function archived(sessionId: string, onIt: boolean) {
    const s = io.find(sessionId);
    if (!s || s.status !== "in_review") return;
    const coming = attempts[sessionId]?.phase === "waiting";
    dispatch({ type: "drop", sessionId });
    const { harness } = decide(s);
    const who = harnessShortLabel(harness);
    const terminalId = io.terminalOf(sessionId);
    const end = () => io.release(sessionId, terminalId, harness, onIt || coming ? "working" : "idle").catch((e): Release => ({ state: "unsure", why: reason(e) }));
    let found = await end();
    if (coming && found.state !== "free") {
      // Archived mid-reattach: a CLI that is only just starting isn't sure yet.
      await new Promise((r) => window.setTimeout(r, WATCH_MS));
      found = await end();
    }
    if (found.state === "elsewhere") io.toast({ message: `Archived. ${who} is still open in another terminal app.`, ms: 8000 });
    else if (found.state !== "free") io.toast({ message: `Archived. ${who} ${found.state === "busy" ? "is still working" : "may still be open"} in its terminal, so Redline left it alone.`, ms: 8000 });
    else if (terminalId && (await io.usable(terminalId).catch(() => false))) io.closeTerminal(terminalId);
  }

  return {
    attempts: () => attempts,
    closed,
    archived,
    run,
    dispatch,
    copy,
    free,
    choose(sessionId, harness) {
      picked.set(sessionId, harness);
      changed(attempts, attempts);
    },
    choices: () => picked,
    decide,
  };
}
