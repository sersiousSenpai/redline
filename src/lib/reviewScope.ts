// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
//! What a plan's Discussion tab reads for the version on screen, and what
//! every count of it reads: the rail's badge, the plan's footer, Approve's
//! check. One function, so none of them can say something the list doesn't.
//!
//! **The latest version** starts empty. It lists:
//!
//! - its own comments;
//! - every mark from any earlier version that isn't settled: not sent yet
//!   (an agent's suggestion too), reopened, or with the agent. A Send carries
//!   all of the unsent ones (`ReviewSession::marks_to_send` in state.rs), so
//!   none of them is out of sight;
//! - an answer to an earlier comment that came back without a new version (a
//!   round of questions): it is still to be read.
//!
//! The answers that came with a version fold into one line (`answered`),
//! accepted or not. Only this review's: a fresh plan in the same terminal
//! (`threadStart`) leaves the older plan's answers on the older plan. Sending
//! changes or approving accepts exactly the answers here
//! (`accept_all_answered` in state.rs); reviewRounds.json holds the two to it.
//!
//! **An older version** lists its own comments, and nothing folds.
//!
//! App reads this at startup, so it stays small.

import type { Comment, ReviewSession } from "../types";

/** A comment and the version it was made on. */
export interface Placed {
  comment: Comment;
  version: number;
}

export interface ReviewScope {
  listed: Placed[];
  answered: Placed[];
}

/** `version` is the one on screen; null, or one the session doesn't have, is
 *  the latest. */
export function reviewScope(session: ReviewSession | null | undefined, version: number | null): ReviewScope {
  const revisions = session?.revisions ?? [];
  const listed: Placed[] = [];
  const answered: Placed[] = [];
  const shown = revisions.findIndex((r) => r.versionNumber === version);
  const older = shown >= 0 && shown < revisions.length - 1;
  // Where this review started, and where the version on screen did: a restore
  // presents the same version again, so its comments are still this one's.
  let start = 0;
  let current = 0;
  revisions.forEach((r, i) => {
    if (r.threadStart) start = r.versionNumber;
    if (!r.restored) current = i;
  });
  revisions.forEach((r, i) => {
    for (const comment of r.comments) {
      const { status, resolution } = comment;
      const at = resolution?.appearedInVersion ?? r.versionNumber;
      const settled = status === "resolved" || status === "accepted";
      const open = !settled && status !== "withdrawn";
      const unread = status === "resolved" && resolution?.inPlace && at >= revisions[current].versionNumber;
      const placed = { comment, version: r.versionNumber };
      if (older ? i === shown : i >= current || open || unread) listed.push(placed);
      else if (!older && settled && at >= start) answered.push(placed);
    }
  });
  return { listed, answered };
}

/** Said by voice: the voice agent writes every comment it captures with
 *  this author (voice.rs `VOICE_AGENT_ID`). */
export function isVoiceNote(c: Comment): boolean {
  return c.author === "voice";
}

/** An agent's suggested edit nobody has decided on yet (M4). It rides the
 *  next Send like any draft edit, decided or not (agent.rs). */
export function isUndecidedSuggestion(c: Comment): boolean {
  return !!c.author && !isVoiceNote(c) && c.type === "edit" && c.status === "draft" && !c.agentState;
}

/** A decision for you: an answer to accept or reopen, a suggestion to keep or
 *  reject. */
export function waitsOnYou({ comment: c }: Placed): boolean {
  return c.status === "resolved" || isUndecidedSuggestion(c);
}
