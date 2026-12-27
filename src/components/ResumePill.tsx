// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
//! "Reattaching…": a plan session getting its agent back (lib/reattach), said
//! where the session is — its sidebar row and its Agent pane's header; the
//! Plan tab's dot and the plan's own button and strip read the same store.
//! The one status vocabulary: the shared Spinner while it runs or is about
//! to, the amber opacity pulse on an HTML element once it failed and needs
//! you. No red.
//!
//! A tiny external store rather than props: the rows and the header are
//! memoized and live far from App, and only the row whose pill changed
//! should re-render. The controller (lib/reattachController, loaded on the
//! first detach) publishes; until it has, every session says nothing. Only
//! types come from lib/autoResume, so the boot path carries none of it —
//! this file is the store and the pill, nothing else.

import { useSyncExternalStore } from "react";

import { Spinner } from "./Spinner";
import type { ReattachView, ResumePill as Pill } from "../lib/autoResume";

let pills: ReadonlyMap<string, Pill> = new Map();
let views: ReadonlyMap<string, ReattachView> = new Map();
const subscribers = new Set<() => void>();

/** Replace every session's pill and view. The controller keeps the objects of
 *  unchanged entries (`mergeStable`), so only the sessions whose state moved
 *  re-render. */
export function setResume(nextPills: ReadonlyMap<string, Pill>, nextViews: ReadonlyMap<string, ReattachView>): void {
  pills = nextPills;
  views = nextViews;
  for (const notify of subscribers) notify();
}

const subscribe = (notify: () => void) => {
  subscribers.add(notify);
  return () => {
    subscribers.delete(notify);
  };
};

export function useResumePill(sessionId: string | null | undefined): Pill | null {
  return useSyncExternalStore(subscribe, () => (sessionId ? pills.get(sessionId) ?? null : null));
}

/** Every session's pill, for a reader that shows several (the tab strip's
 *  dots). Re-renders only when some pill changed. */
export function useResumePills(): ReadonlyMap<string, Pill> {
  return useSyncExternalStore(subscribe, () => pills);
}

/** Where a plan's reattach stands, for its own pane. */
export function useReattachView(sessionId: string | null | undefined): ReattachView | null {
  return useSyncExternalStore(subscribe, () => (sessionId ? views.get(sessionId) ?? null : null));
}

/** The pill itself; draws nothing while the session has nothing to say. */
export function ResumePill({ sessionId, className }: { sessionId: string | null | undefined; className?: string }) {
  const pill = useResumePill(sessionId);
  if (!pill) return null;
  const text = pill.attempt ? `${pill.label} attempt ${pill.attempt} of ${pill.of}` : pill.label;
  return (
    <span className={className ? `rl-resume ${className}` : "rl-resume"} data-tone={pill.tone} role="status" title={text} aria-label={text}>
      {pill.tone === "working" ? <Spinner size={10} /> : <i className="rl-resume-dot" aria-hidden />}
      <span className="rl-resume-word">{pill.label}</span>
      {pill.attempt ? <span className="rl-resume-attempt">attempt {pill.attempt} of {pill.of}</span> : null}
    </span>
  );
}
