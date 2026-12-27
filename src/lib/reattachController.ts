// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian

// Reattach's running part: every plan's attempt, the automatic one's state and
// its one timer. Loaded on the first detach or the first press (`useReattach`
// is all the boot path carries), so a session that never loses its agent
// never pays for it. The rules are `autoResume`'s and `reattach`'s; what it
// publishes, the rows and the plan panes read (`ResumePill`'s store).

import type { DetachReason, SessionSummary } from "../types";
import {
  mergeStable,
  nextDue,
  reduceAutoResume,
  restoreOutcome,
  resumeViews,
  stillInterrupted,
  stoppedByUser,
  type AutoResumeEvent,
  type AutoResumeState,
  type ReattachView,
  type ResumePill,
} from "./autoResume";
import { createReattach, type AutoStart, type Reattach, type ReattachIo } from "./reattach";
import type { RestoreAttempts } from "./restoreAttempt";
import { userStops } from "./userStops";
import { setResume } from "../components/ResumePill";

export interface ControllerDeps {
  summaries: readonly SessionSummary[];
  /** session → the terminal its CLI runs in. */
  sessionTerminals: ReadonlyMap<string, string>;
}

/** How long a heard detach waits for a summary that has caught up with it. */
export const HEARD_WAIT_MS = 3_000;

export interface ReattachController extends Pick<Reattach, "copy" | "free" | "choose" | "closed" | "archived"> {
  /** The Reattach button; `stop` once the reviewer said to stop it. */
  press(sessionId: string, opts?: { stop?: boolean; undone?: boolean }): Promise<AutoStart>;
  /** Not now, to "Stop it and reattach?"; or what was in the way is fixed. */
  clear(sessionId: string): void;
  /** The daemon detached a plan session. */
  detached(sessionId: string, reason: DetachReason): void;
  planReceived(sessionId: string, restored: boolean): void;
  /** The summaries moved: a wait may be over. */
  sync(): void;
}

export function createController(deps: { readonly current: ControllerDeps }, io: ReattachIo): ReattachController {
  let state: AutoResumeState = {};
  let timer: number | null = null;

  const reattach = createReattach(io, (prev, next) => stepped(prev, next));
  const find = (sessionId: string) => deps.current.summaries.find((x) => x.sessionId === sessionId);

  // A `session-detached` is a FACT: the daemon persisted Detached before it
  // emitted. The summaries on hand when it arrives are older than it — App
  // only starts their refresh — and still say `held` (or `idle`, mid-
  // revision). So a heard detach is judged against the first summary that
  // has caught up: one saying `detached`; or, once HEARD_WAIT_MS has passed,
  // whatever a refresh since the event says (a reattach that fast is real);
  // or, when no refresh has landed at all, the event itself.
  const heard = new Map<string, { at: number; reason: DetachReason; summaries: readonly SessionSummary[] }>();
  /** Detaches taken on the event's word: no refresh had landed. Until one
   *  does, the summary's stale attach state is not evidence. */
  const onEventsWord = new Set<string>();
  let summariesSeen = deps.current.summaries;

  /** Is the session still interrupted, by the best evidence there is? */
  const interruptedNow = (sessionId: string): boolean => {
    const s = find(sessionId);
    if (stillInterrupted(s)) return true;
    return onEventsWord.has(sessionId) && !!s && s.status === "in_review" && !s.archivedAt;
  };

  const judge = (sessionId: string, deadline: boolean) => {
    const h = heard.get(sessionId);
    if (!h) return;
    const s = find(sessionId);
    const refreshed = deps.current.summaries !== h.summaries;
    if (s?.attachState !== "detached") {
      if (!deadline) return; // wait for the refresh to catch up
      if (refreshed) {
        heard.delete(sessionId); // a refresh since the event says it is back
        return;
      }
      onEventsWord.add(sessionId);
    }
    heard.delete(sessionId);
    const decision = s && reattach.decide(s);
    dispatch({
      type: "interrupted",
      sessionId,
      at: Date.now(),
      facts: {
        reason: h.reason,
        open: io.isOpen(sessionId),
        status: s?.status ?? null,
        archived: !!s?.archivedAt,
        // Judged at the moment the detach happened, not when we caught up.
        userStopped: stoppedByUser(userStops(), [deps.current.sessionTerminals.get(sessionId), s?.heldTerminalId], h.at),
        legacy: !!decision && decision.legacy && !decision.chosen,
      },
    });
  };

  let pills: ReadonlyMap<string, ResumePill> = new Map();
  let views: ReadonlyMap<string, ReattachView> = new Map();
  const publish = () => {
    const next = resumeViews(state, reattach.attempts(), reattach.choices());
    const p = mergeStable(pills, next.pills);
    const v = mergeStable(views, next.views);
    if (p === pills && v === views) return;
    pills = p;
    views = v;
    setResume(pills, views);
  };

  const dispatch = (ev: AutoResumeEvent) => {
    const next = reduceAutoResume(state, ev);
    if (next === state) return;
    state = next;
    publish();
    schedule();
  };

  // One timer, for the earliest attempt due, and one automatic attempt at a
  // time: a helper that died took every agent with it, and bringing them all
  // back at once is what a machine under load can't do.
  const schedule = () => {
    if (timer !== null) window.clearTimeout(timer);
    timer = null;
    if (Object.values(state).some((e) => e.inFlight)) return;
    const due = nextDue(state, Date.now());
    if (!due) return;
    timer = window.setTimeout(() => {
      timer = null;
      fire(due.sessionId);
    }, due.inMs);
  };

  const fire = (sessionId: string) => {
    // Closed or decided while it waited: nothing to bring back.
    if (!interruptedNow(sessionId) || !io.isOpen(sessionId)) {
      dispatch({ type: "settled", sessionId });
      return;
    }
    // Counted before it runs, so its steps are known to be ours.
    dispatch({ type: "started", sessionId });
    void reattach
      .run(sessionId, "auto")
      .catch((): AutoStart => "blocked")
      .then((r) => {
        if (r === "busy") dispatch({ type: "deferred", sessionId, at: Date.now() });
        else if (r === "alive") dispatch({ type: "alive", sessionId });
        else if (r === "blocked") dispatch({ type: "blocked", sessionId });
      });
  };

  /** An attempt began, moved or ended. */
  function stepped(prev: RestoreAttempts, next: RestoreAttempts) {
    for (const sessionId of new Set([...Object.keys(prev), ...Object.keys(next)])) {
      const out = restoreOutcome(prev[sessionId], next[sessionId]);
      if (out === "started" && !state[sessionId]?.inFlight) dispatch({ type: "manual", sessionId });
      else if (out === "failed") dispatch({ type: "failed", sessionId, at: Date.now() });
      else if (out === "succeeded") dispatch({ type: "settled", sessionId });
    }
    publish();
  }

  return {
    press: (sessionId, opts) => reattach.run(sessionId, opts?.stop ? "stop" : "press", opts),
    clear: (sessionId) => reattach.dispatch({ type: "drop", sessionId }),
    copy(sessionId) {
      // They're taking it from here.
      dispatch({ type: "cancel", sessionId });
      return reattach.copy(sessionId);
    },
    free: reattach.free,
    closed: reattach.closed,
    archived(sessionId, onIt) {
      dispatch({ type: "cancel", sessionId });
      return reattach.archived(sessionId, onIt);
    },
    choose: reattach.choose,
    detached(sessionId, reason) {
      if (!heard.has(sessionId)) heard.set(sessionId, { at: Date.now(), reason, summaries: deps.current.summaries });
      judge(sessionId, false);
      window.setTimeout(() => judge(sessionId, true), HEARD_WAIT_MS);
    },
    planReceived: (sessionId, restored) => reattach.dispatch({ type: "plan-received", sessionId, restored }),
    sync() {
      if (deps.current.summaries === summariesSeen) return;
      // A refresh landed: the summaries are the evidence again.
      summariesSeen = deps.current.summaries;
      onEventsWord.clear();
      for (const sessionId of [...heard.keys()]) judge(sessionId, false);
      for (const sessionId of Object.keys(reattach.attempts()))
        reattach.dispatch({ type: "attach-state", sessionId, state: find(sessionId)?.attachState ?? null });
      // A reattach or a decision ends a wait, whoever caused it.
      for (const [sessionId, e] of Object.entries(state)) {
        if (e.inFlight || (e.dueAt === null && !e.stopped)) continue;
        if (!interruptedNow(sessionId)) dispatch({ type: "settled", sessionId });
      }
    },
  };
}
