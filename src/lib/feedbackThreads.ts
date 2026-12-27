// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
//! How the flow Feedback tab (5a) reads a revision's comments: as threads —
//! your note, Claude's reply, then Accept / Reopen / Discuss — open ones
//! first, resolved ones collapsed after them.
//!
//! What is listed, and what folds into "v2 answered 3 comments", is
//! `reviewScope`'s to say; the counts read it too. This sorts it into piles.

import { agentLabelFor } from "./backendChoice";
import type { AnchorTarget } from "./anchorDisplay";
import { ridesSubmit } from "./planSearch";
import { computeRevisionDisplay } from "./revisionVersions";
import { isUndecidedSuggestion, isVoiceNote, reviewScope, waitsOnYou, type Placed, type ReviewScope } from "./reviewScope";
import type { Comment, ReviewSession, Revision } from "../types";

export { isUndecidedSuggestion, isVoiceNote, type Placed };

/** Resolved threads shown before "N more resolved". */
export const RESOLVED_PREVIEW = 3;

/** The revision the plan panel is showing; the latest when the version isn't
 *  one the session has. */
export function revisionAt(session: ReviewSession | null | undefined, version: number): Revision | null {
  const revisions = session?.revisions ?? [];
  return revisions.find((r) => r.versionNumber === version) ?? revisions[revisions.length - 1] ?? null;
}

/** Done with: accepted by the reviewer, or withdrawn. Everything else is an
 *  open thread — a note not sent yet, one Claude is answering, a reply
 *  waiting for Accept, a reopened one. */
export function isSettled(c: Comment): boolean {
  return c.status === "accepted" || c.status === "withdrawn";
}

/** The review's piles, each in the order the marks were made. */
export interface ReviewGroups {
  /** Waiting on you: Claude's answers to accept or reopen, and an agent's
   *  suggested edit to keep or reject (which rides the next Send meanwhile). */
  waiting: Placed[];
  /** Your marks: notes not sent yet and reopened threads, which ride the
   *  next Send. */
  marks: Placed[];
  /** Searches from the plan: a pointer to what was found, which no Send
   *  carries until you make it a change. */
  searches: Placed[];
  /** Sent, and the agent is on them. */
  withAgent: Placed[];
  /** Accepted or withdrawn. */
  settled: Placed[];
}

export function reviewGroups({ listed }: Pick<ReviewScope, "listed">): ReviewGroups {
  const groups: ReviewGroups = { waiting: [], marks: [], searches: [], withAgent: [], settled: [] };
  for (const p of [...listed].sort((a, b) => a.comment.createdAt - b.comment.createdAt)) {
    const c = p.comment;
    if (waitsOnYou(p)) groups.waiting.push(p);
    else if (ridesSubmit(c)) groups.marks.push(p);
    else if (c.status === "submitted") groups.withAgent.push(p);
    else if (isSettled(c)) groups.settled.push(p);
    else groups.searches.push(p);
  }
  return groups;
}

/** The answers one version came with. */
export interface AnsweredRound {
  /** As the header counts versions: a restore doesn't advance it. */
  version: number;
  rows: Placed[];
}

/** The folded answers by the version they came with, newest first. */
export function answeredRounds(session: ReviewSession, answered: readonly Placed[]): AnsweredRound[] {
  const display = computeRevisionDisplay(session.revisions);
  const rounds = new Map<number, Placed[]>();
  for (const p of [...answered].sort((a, b) => a.comment.createdAt - b.comment.createdAt)) {
    const at = p.comment.resolution?.appearedInVersion ?? p.version;
    const version = display.get(at)?.displayVersion ?? at;
    rounds.set(version, [...(rounds.get(version) ?? []), p]);
  }
  return [...rounds].map(([version, rows]) => ({ version, rows })).sort((a, b) => b.version - a.version);
}

/** Marks the next Send carries that an older version on screen doesn't list. */
export function marksElsewhere(session: ReviewSession, viewingVersion: number): number {
  const here = new Set(reviewScope(session, viewingVersion).listed.map((p) => p.comment.id));
  return reviewScope(session, null).listed.filter((p) => ridesSubmit(p.comment) && !here.has(p.comment.id)).length;
}

export type TypeTone = "plan" | "redline" | "build" | "muted";

/** What kind of mark it is, in classic's words and colours: an Edit (blue),
 *  Feedback (amber), a Question (green), a Question you turned into a
 *  Change request (amber), a block added, removed or moved. */
export function markType(c: Comment): { text: string; tone: TypeTone } {
  switch (c.type) {
    case "edit":
      return { text: "Edit", tone: "plan" };
    case "question":
      return c.actionable ? { text: "Change request", tone: "redline" } : { text: "Question", tone: "build" };
    case "feedback":
      return { text: c.scope === "structural" ? "Feedback · structural" : "Feedback", tone: "redline" };
    case "block-insert":
      return { text: "Block added", tone: "plan" };
    case "block-delete":
      return { text: "Block removed", tone: "plan" };
    case "block-move":
      return { text: "Block moved", tone: "plan" };
    default:
      return { text: "Note", tone: "muted" };
  }
}

/** What the anchor labeller needs from a comment: its block (a structural
 *  comment's own block when it has no other), and the selection that picks
 *  a step or a row. */
export function commentTarget(c: Comment): AnchorTarget {
  return {
    anchorId: c.anchorId,
    blockId: c.blockId ?? c.structural?.blockId ?? null,
    selection: c.selection ?? null,
  };
}

/** Open threads first, then settled ones; each in the order they were
 *  written, as the classic pane lists them (and as the board does: step 4,
 *  then releases, then §4). */
export function orderFeedback(comments: readonly Comment[]): { open: Comment[]; settled: Comment[] } {
  const sorted = [...comments].sort((a, b) => a.createdAt - b.createdAt);
  return { open: sorted.filter((c) => !isSettled(c)), settled: sorted.filter(isSettled) };
}

export type StatusTone = "build" | "redline" | "muted";

/** The right end of a card's meta line: where the thread stands. */
export function statusNote(c: Comment, backend?: string | null): { text: string; tone: StatusTone } {
  const agent = agentLabelFor(backend);
  switch (c.status) {
    case "resolved":
    case "accepted":
      return {
        text: c.resolution ? `Resolved in v${c.resolution.appearedInVersion}` : "Resolved",
        tone: "build",
      };
    case "reopened":
      return { text: c.actionable ? "Change pending" : "Reopened", tone: "redline" };
    case "submitted":
      return { text: c.reopenNote ? `Follow-up with ${agent}` : `With ${agent}`, tone: "muted" };
    case "withdrawn":
      return { text: "Withdrawn", tone: "muted" };
    case "draft":
      return { text: isUndecidedSuggestion(c) ? `Suggested by ${c.author}` : "Not sent yet", tone: "muted" };
  }
}

/** The note as one line of plain words, for a collapsed card: the body, or
 *  an edit's before → after when the body is only the edit marker. */
export function noteText(c: Comment): string {
  const body = (c.body ?? "").replace(/\s+/g, " ").trim();
  if (body && body !== "(edit)") return body;
  if (c.edit) return `"${c.edit.original}" → "${c.edit.revised}"`;
  if (c.structural) return c.structural.markdown?.replace(/\s+/g, " ").trim() || `Block ${c.structural.op}`;
  return "";
}

/** Two letters for a note's author, for the margin avatar ("Imani Moore" →
 *  "IM"). An external reviewer by their name; the owner's own notes, said
 *  or typed, by the owner's name; "Me" without one. */
export function noteInitials(c: Comment, ownerName?: string | null): string {
  return initials(c.reviewer ?? ownerName ?? "") || "Me";
}

export function initials(name: string): string {
  const words = name
    .replace(/[^\p{L}\p{N}\s'-]/gu, " ")
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return "";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[words.length - 1][0]).toUpperCase();
}
