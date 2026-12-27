// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian

// A reattach in flight, as a state machine: one attempt per plan.
//
// The resume runs in a background terminal, so the plan's own pane is the
// only place the reviewer learns anything. An attempt therefore says what it
// is doing, what it is asking, and why it ended.
//
// Pure, with the clock injected — the `activeSurface.ts` / `terminalHandoff.ts`
// house pattern. Every rule that matters here is a rule about ORDER (a stale
// event arriving after the attempt moved on; a failure landing after success),
// and order is exactly what a reducer can be pinned on and a component cannot.

import type { ReadinessItem } from "./readiness";
import type { RestorePrep } from "./restoreHarness";

export type RestorePhase =
  /** Letting go of the conversation, arming, opening the terminal. */
  | "dispatching"
  /** The command is in; the model is answering. */
  | "waiting"
  /** Its agent is working: "Stop it and reattach?" is on screen. */
  | "asking"
  /** Over, badly, and still on screen. */
  | "failed";

export interface RestoreAttempt {
  sessionId: string;
  /** Which press this is. A step of an earlier one that finishes late (it
   *  timed out, and the button was pressed again) is told apart by it, and
   *  neither moves this attempt nor types anything. */
  run: number;
  /** The terminal running it — `null` until it is known, and for good when
   *  the reattach went to a Codex still running where it was
   *  (`codex_restore_live`), which needs no terminal of its own. */
  terminalId: string | null;
  startedAt: number;
  phase: RestorePhase;
  /** Why it failed, in the reviewer's words. `failed` only. */
  error?: string;
  /** What has to be fixed first, each with its own control. `failed` only. */
  blockers?: readonly ReadinessItem[];
  /** What `prepare_restore` found, once known: a missing transcript changes
   *  what the plan's pane says while it waits. */
  history?: RestorePrep["history"];
  /** A summary has said `detached` since this attempt began. Until one has,
   *  a summary saying anything else is the refresh that hadn't caught up
   *  with the detach yet, not the reattach landing. */
  sawDetached?: boolean;
}

/** Every plan's attempt, by session. */
export type RestoreAttempts = Readonly<Record<string, RestoreAttempt>>;

/** How long before an unanswered reattach is declared dead.
 *
 *  Generous: the wait is a model turn against a full transcript, measured at
 *  4-6s per handshake step on a 1.7 MB one, and the reviewer can always wait
 *  longer than we can predict. */
export const RESTORE_TIMEOUT_MS = 120_000;

export type RestoreEvent =
  /** The reviewer pressed Reattach, or the automatic one began. `detached`:
   *  the summary on hand already says so. */
  | { type: "start"; sessionId: string; run: number; at: number; detached?: boolean }
  /** Its agent is working, and only the reviewer can say to stop it. */
  | { type: "ask"; sessionId: string; run: number }
  /** It has been handed over: to a terminal, or (no terminal) to a Codex
   *  still running where it was. */
  | { type: "dispatched"; sessionId: string; run: number; terminalId: string | null; history: RestorePrep["history"] }
  | { type: "fail"; sessionId: string; run: number; error: string; blockers?: readonly ReadinessItem[] }
  /** The deadline passed. */
  | { type: "timeout"; sessionId: string; run: number; error: string }
  /** Nothing to say any more: the reviewer said no to stopping it, fixed
   *  what was in the way, or the plan is already back. */
  | { type: "drop"; sessionId: string }
  /** A plan arrived. `restored` is the daemon's own word for a
   *  re-presentation it rebound to a plan it was holding. */
  | { type: "plan-received"; sessionId: string; restored: boolean }
  /** A summary refresh: what this session's `attachState` now says. */
  | { type: "attach-state"; sessionId: string; state: string | null };

const live = (a: RestoreAttempt | undefined): a is RestoreAttempt => a?.phase === "dispatching" || a?.phase === "waiting";

function without(state: RestoreAttempts, sessionId: string): RestoreAttempts {
  if (!state[sessionId]) return state;
  const { [sessionId]: _gone, ...rest } = state;
  return rest;
}

export function reduceRestores(state: RestoreAttempts, ev: RestoreEvent): RestoreAttempts {
  const a = state[ev.sessionId];
  const put = (next: RestoreAttempt): RestoreAttempts => ({ ...state, [ev.sessionId]: next });
  switch (ev.type) {
    case "start":
      // One at a time per plan: every press resumes the SAME conversation in
      // a terminal, and each lands its own ExitPlanMode. On 08/26 three
      // clicks 40 seconds apart put two duplicate revisions on one plan and
      // left three claudes racing to hold it.
      if (live(a)) return state;
      return put({ sessionId: ev.sessionId, run: ev.run, terminalId: null, startedAt: ev.at, phase: "dispatching", ...(ev.detached ? { sawDetached: true } : {}) });
    case "ask":
      if (a?.run !== ev.run || a.phase !== "dispatching") return state;
      return put({ ...a, phase: "asking" });
    case "dispatched":
      if (a?.run !== ev.run || a.phase !== "dispatching") return state;
      return put({ ...a, terminalId: ev.terminalId, history: ev.history, phase: "waiting" });
    case "fail":
    case "timeout":
      // Already failed → keep the FIRST reason: a handoff failure and its
      // deadline can both land, and the earlier one is the one that explains.
      if (a?.run !== ev.run || !live(a)) return state;
      return put({ ...a, phase: "failed", error: ev.error, blockers: ev.type === "fail" ? ev.blockers : undefined });
    case "drop":
      return without(state, ev.sessionId);
    case "plan-received": {
      // Its own plan is here, whatever the attempt thought: a reattach that
      // was declared dead can still land.
      if (a) return ev.restored || live(a) ? without(state, ev.sessionId) : state;
      if (!ev.restored) return state;
      // A resume that forked came back under a new session id, and the marker
      // is what tied the two together. With one attempt waiting it is that
      // one's; with several, each summary settles its own.
      const waiting = Object.values(state).filter((x) => x.phase === "waiting");
      return waiting.length === 1 ? without(state, waiting[0].sessionId) : state;
    }
    case "attach-state":
      // The backstop for a summary refresh that beats the event: the session
      // is held again, so whatever we were waiting for has happened. Only
      // once a summary has shown it detached: an automatic reattach starts
      // the moment `session-detached` arrives, while the summary on hand
      // still says `held` (or `idle`, mid-revision) — that stale read must
      // not close the attempt it is about to run.
      if (!a || !ev.state) return state;
      if (ev.state === "detached") return a.sawDetached ? state : put({ ...a, sawDetached: true });
      return a.sawDetached ? without(state, ev.sessionId) : state;
  }
}

/** Is a reattach of this plan under way? One that failed, or is asking, isn't. */
export const isReattaching = (state: RestoreAttempts, sessionId: string): boolean => live(state[sessionId]);

/** Milliseconds left before this attempt should be declared dead, floored at
 *  zero. Measured from the press, not from now. */
export function restoreDeadlineIn(a: RestoreAttempt, now: number): number {
  return Math.max(0, a.startedAt + RESTORE_TIMEOUT_MS - now);
}
