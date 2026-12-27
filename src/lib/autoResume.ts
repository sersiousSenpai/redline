// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian

// A plan whose agent crashed reattaches itself.
//
// When the agent behind a plan in review dies — its process killed, its PTY
// gone, its held hook dropped — the daemon reconciles the session to
// Detached and says so (`session-detached`, with the reason; the PTY-exit
// path asks it to, through `report_agent_exit`, which applies the same
// liveness gate the revise watchdog does). The SAME reattach a press runs
// (`reattach`, one attempt per plan) then starts on its own, under two
// guards:
//
// - **Backoff.** The first try is immediate, the second 10 s after the first
//   failed, the third 30 s after that. Then it stops, and the button waits.
//   Never a loop.
// - **Loop guard.** At most three automatic tries per session per app run,
//   counted across interruptions: a session that comes back and dies again
//   spends from the same three, so a CLI that crashes on resume cannot
//   relaunch forever. The count is in memory on purpose — a relaunch of the
//   app is the reviewer's own fresh start.
//
// What never comes back on its own:
// - a plan whose wait ran out: nothing crashed, and nobody was there. It goes
//   quiet and shows Reattach;
// - a plan that isn't open in a tab;
// - a plan the reviewer is done with (approved, closed, archived) — only
//   `in_review` is interrupted work;
// - a session the reviewer stopped themselves: they closed its terminal,
//   pressed Esc / Ctrl-C / Stop in it, or ended it at the keyboard (`exit`,
//   `/exit`, Ctrl-D) before it detached (an Esc on a held plan cancels the
//   plan — that is a decision, not a crash; see `userStops`);
// - a conversation something still has open: it isn't a crash, and a resume
//   would run it twice;
// - a legacy row whose harness nobody has named (the strip asks; a guess
//   would resume a Codex thread with `claude --resume`, which silently
//   starts a fresh session);
// - an app restart's orphans: the startup sweep detaches them before any
//   window listens, so nothing here fires, and a boot never spawns agents.
//
// Pure, clock injected, like `restoreAttempt`: what matters is order (a
// failure landing after the reviewer pressed the button; a reattach beating
// the timer), and order is what a reducer can be pinned on.

import type { RestoreAttempt, RestoreAttempts } from "./restoreAttempt";
import type { ReadinessItem } from "./readiness";
import type { RestoreHarness } from "./restoreHarness";
import type { AttachState, DetachReason, SessionStatus } from "../types";

/** Delay before automatic attempt N+1, indexed by attempts already made. */
export const AUTO_RESUME_DELAYS_MS = [0, 10_000, 30_000] as const;
/** Automatic attempts per session per app run (the loop guard). */
export const AUTO_RESUME_LIMIT = AUTO_RESUME_DELAYS_MS.length;
/** An interrupt or an exit this recent, in the session's terminal, means the
 *  reviewer stopped it. A held hook's drop lands within a second of the Esc,
 *  but a Ctrl-C mid-revision leaves no hook to drop: only the revise
 *  watchdog notices, on its next probe — every 90 s, quantized up by the
 *  keeper's 30 s tick. So two minutes and a half. */
export const USER_STOP_WINDOW_MS = 150_000;

export interface AutoResumeEntry {
  /** Automatic attempts made this app run. Never reset (the loop guard). */
  attempts: number;
  /** When the next automatic attempt is due; null when none is scheduled. */
  dueAt: number | null;
  /** The restore in flight was started by this, not by a click. */
  inFlight: boolean;
  /** It gave up (the guards ran out, or a blocker stands in the way): the
   *  reviewer is needed. */
  stopped: boolean;
}

export type AutoResumeState = Readonly<Record<string, AutoResumeEntry>>;

const FRESH: AutoResumeEntry = { attempts: 0, dueAt: null, inFlight: false, stopped: false };

/** What the reviewer's own hands did to terminals: closed some (ever, this
 *  run — terminal ids are never reused) and interrupted some (when). */
export interface UserStops {
  closed: ReadonlySet<string>;
  interrupted: ReadonlyMap<string, number>;
}

/** Did the reviewer stop the agent in any of `terminals` themselves? */
export function stoppedByUser(
  stops: UserStops,
  terminals: readonly (string | null | undefined)[],
  at: number,
): boolean {
  return terminals.some((id) => {
    if (!id) return false;
    if (stops.closed.has(id)) return true;
    const when = stops.interrupted.get(id);
    return when !== undefined && at - when <= USER_STOP_WINDOW_MS;
  });
}

/** What is known about a session the moment its agent was lost. */
export interface InterruptFacts {
  /** The daemon's word for why it let go. */
  reason: DetachReason;
  /** The plan is open in a tab. */
  open: boolean;
  status: SessionStatus | null;
  archived: boolean;
  /** The reviewer closed or interrupted its terminal (`stoppedByUser`). */
  userStopped: boolean;
  /** A pre-backend row with no harness picked: restoring would guess. */
  legacy: boolean;
}

/** Is this interruption one to resume on its own? */
export function shouldAutoResume(f: InterruptFacts): boolean {
  return f.reason === "lost" && f.open && f.status === "in_review" && !f.archived && !f.userStopped && !f.legacy;
}

/** Does a session still want resuming? Only while it is in review, on a row
 *  that exists, and still detached — a reattach (a manual restore, the late
 *  plan the watchdog gave up on) or a decision ends it. */
export function stillInterrupted(
  s: { status: SessionStatus; attachState: AttachState; archivedAt?: number | null } | undefined,
): boolean {
  return !!s && s.status === "in_review" && !s.archivedAt && s.attachState === "detached";
}

export type AutoResumeEvent =
  /** The daemon detached it. */
  | { type: "interrupted"; sessionId: string; at: number; facts: InterruptFacts }
  /** The timer fired and an automatic attempt is being started. Counted
   *  here, before the restore runs, so its outcome is known to be ours. */
  | { type: "started"; sessionId: string }
  /** The attempt could not start yet (a press got there first): uncount it
   *  and look again shortly. */
  | { type: "deferred"; sessionId: string; at: number }
  /** Something still has the conversation open, so nothing crashed: uncount
   *  it and leave the plan to its button. */
  | { type: "alive"; sessionId: string }
  /** The attempt could not start at all: a blocker the reviewer must fix. */
  | { type: "blocked"; sessionId: string }
  /** The reviewer started a restore themselves. Theirs, not counted. */
  | { type: "manual"; sessionId: string }
  | { type: "failed"; sessionId: string; at: number }
  /** Restored, or no longer needs it (reattached, decided, archived). */
  | { type: "settled"; sessionId: string }
  /** The reviewer is taking over (copied the command to run it themselves). */
  | { type: "cancel"; sessionId: string };

/** The deferral's pause: long enough for a click's restore to show up. */
export const DEFER_MS = 2_000;

function put(
  state: AutoResumeState,
  sessionId: string,
  entry: AutoResumeEntry,
): AutoResumeState {
  const prev = state[sessionId];
  if (
    prev &&
    prev.attempts === entry.attempts &&
    prev.dueAt === entry.dueAt &&
    prev.inFlight === entry.inFlight &&
    prev.stopped === entry.stopped
  )
    return state;
  return { ...state, [sessionId]: entry };
}

export function reduceAutoResume(
  state: AutoResumeState,
  ev: AutoResumeEvent,
): AutoResumeState {
  const e = state[ev.sessionId];
  switch (ev.type) {
    case "interrupted": {
      if (!shouldAutoResume(ev.facts)) return state;
      const cur = e ?? FRESH;
      // Already on it: a detach and the PTY's exit both report one death.
      if (cur.inFlight || cur.dueAt !== null) return state;
      // The loop guard: three this run, then the reviewer decides.
      if (cur.attempts >= AUTO_RESUME_LIMIT) return put(state, ev.sessionId, { ...cur, stopped: true });
      return put(state, ev.sessionId, {
        ...cur,
        dueAt: ev.at + AUTO_RESUME_DELAYS_MS[cur.attempts],
        stopped: false,
      });
    }
    case "started":
      if (!e || e.dueAt === null || e.inFlight) return state;
      return put(state, ev.sessionId, { ...e, attempts: e.attempts + 1, dueAt: null, inFlight: true });
    case "deferred":
      if (!e || !e.inFlight) return state;
      return put(state, ev.sessionId, { ...e, attempts: e.attempts - 1, inFlight: false, dueAt: ev.at + DEFER_MS });
    case "alive":
      if (!e?.inFlight) return state;
      return put(state, ev.sessionId, { ...e, attempts: e.attempts - 1, inFlight: false, dueAt: null });
    case "blocked":
      if (!e) return state;
      return put(state, ev.sessionId, { ...e, inFlight: false, dueAt: null, stopped: true });
    case "manual":
      if (!e) return state;
      return put(state, ev.sessionId, { ...e, inFlight: false, dueAt: null, stopped: false });
    case "failed": {
      // Only our own attempt's failure schedules the next: a failed click
      // stays the reviewer's (its notice already offers Retry).
      if (!e || !e.inFlight) return state;
      if (e.attempts >= AUTO_RESUME_LIMIT)
        return put(state, ev.sessionId, { ...e, inFlight: false, stopped: true });
      return put(state, ev.sessionId, {
        ...e,
        inFlight: false,
        dueAt: ev.at + AUTO_RESUME_DELAYS_MS[e.attempts],
      });
    }
    case "settled":
      if (!e) return state;
      return put(state, ev.sessionId, { ...e, inFlight: false, dueAt: null, stopped: false });
    case "cancel":
      if (!e) return state;
      // An attempt already running finishes as the reviewer's would: its
      // failure no longer schedules another.
      return put(state, ev.sessionId, { ...e, inFlight: false, dueAt: null, stopped: false });
  }
}

/** The earliest automatic attempt due, and how long until it is. */
export function nextDue(
  state: AutoResumeState,
  now: number,
): { sessionId: string; inMs: number } | null {
  let best: { sessionId: string; dueAt: number } | null = null;
  for (const [sessionId, e] of Object.entries(state)) {
    if (e.dueAt === null || e.inFlight) continue;
    if (!best || e.dueAt < best.dueAt) best = { sessionId, dueAt: e.dueAt };
  }
  return best ? { sessionId: best.sessionId, inMs: Math.max(0, best.dueAt - now) } : null;
}

/** What one step of a plan's attempt meant: it began, or it ended. */
export function restoreOutcome(
  prev: RestoreAttempt | undefined,
  next: RestoreAttempt | undefined,
): "started" | "failed" | "succeeded" | null {
  if (prev === next) return null;
  if (prev && prev.phase !== "failed" && prev.phase !== "asking") {
    if (!next) return "succeeded";
    return next.phase === "failed" ? "failed" : null;
  }
  // From nothing, a failure or a question, to a new attempt.
  return next?.phase === "dispatching" ? "started" : null;
}

// ── The one status vocabulary ────────────────────────────────────────────

/** A session's reattach, as a row, a tab dot and the Agent pane's header say
 *  it: `working` (the shared Spinner) while one runs, `needs` (the amber
 *  pulse) once it failed and is waiting on the reviewer. Nothing when there
 *  is nothing to say. Never red. */
export interface ResumePill {
  tone: "working" | "needs";
  label: string;
  /** "attempt 2 of 3" for an automatic one; absent for a press. */
  attempt?: number;
  of?: number;
}

/** The same, as the plan's own pane says it: the button, the strip. */
export interface ReattachView {
  phase: "reattaching" | "asking" | "failed" | null;
  /** Why the last try failed. */
  failure: string | null;
  /** What to fix first, each with its control. */
  blockers: readonly ReadinessItem[];
  /** Seconds until it tries again by itself. */
  againIn: number | null;
  /** The conversation is gone from disk: this comes back without it. */
  fresh: boolean;
  /** The harness picked for a plan that never recorded one. */
  harness: RestoreHarness | null;
}

export function reattachView(
  entry: AutoResumeEntry | undefined,
  attempt: RestoreAttempt | undefined,
  harness: RestoreHarness | undefined,
): ReattachView | null {
  if (!attempt && !harness) return null;
  const phase = !attempt ? null : attempt.phase === "failed" || attempt.phase === "asking" ? attempt.phase : "reattaching";
  const failed = phase === "failed";
  return {
    phase,
    failure: failed ? attempt!.error ?? null : null,
    blockers: (failed && attempt!.blockers) || [],
    againIn: failed && entry && entry.dueAt !== null ? (AUTO_RESUME_DELAYS_MS[entry.attempts] ?? 0) / 1000 || null : null,
    fresh: attempt?.history === "missing",
    harness: harness ?? null,
  };
}

export function resumePill(entry: AutoResumeEntry | undefined, attempt: RestoreAttempt | undefined): ResumePill | null {
  if (attempt?.phase === "dispatching" || attempt?.phase === "waiting") {
    return entry?.inFlight
      ? { tone: "working", label: "Reattaching…", attempt: entry.attempts, of: AUTO_RESUME_LIMIT }
      : { tone: "working", label: "Reattaching…" };
  }
  if (attempt?.phase !== "failed") return null;
  // Waiting out the backoff, it is still on its way.
  if (entry && entry.dueAt !== null) return { tone: "working", label: "Reattaching…", attempt: entry.attempts + 1, of: AUTO_RESUME_LIMIT };
  return { tone: "needs", label: "Couldn't reattach" };
}

/** `next`, keeping `prev`'s object for every entry whose words are
 *  unchanged; `prev` itself when nothing changed at all — so a republish
 *  that moves nothing re-renders nothing. */
export function mergeStable<T>(prev: ReadonlyMap<string, T>, next: ReadonlyMap<string, T>): ReadonlyMap<string, T> {
  let changed = next.size !== prev.size;
  const out = new Map<string, T>();
  for (const [id, v] of next) {
    const old = prev.get(id);
    if (old !== undefined && JSON.stringify(old) === JSON.stringify(v)) out.set(id, old);
    else {
      out.set(id, v);
      changed = true;
    }
  }
  return changed ? out : prev;
}

/** Every session's pill and view. */
export function resumeViews(
  state: AutoResumeState,
  attempts: RestoreAttempts,
  choices: ReadonlyMap<string, RestoreHarness>,
): { pills: ReadonlyMap<string, ResumePill>; views: ReadonlyMap<string, ReattachView> } {
  const pills = new Map<string, ResumePill>();
  const views = new Map<string, ReattachView>();
  for (const id of new Set([...Object.keys(attempts), ...choices.keys()])) {
    const pill = resumePill(state[id], attempts[id]);
    const view = reattachView(state[id], attempts[id], choices.get(id));
    if (pill) pills.set(id, pill);
    if (view) views.set(id, view);
  }
  return { pills, views };
}
