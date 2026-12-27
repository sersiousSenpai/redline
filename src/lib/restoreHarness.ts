// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian

// Which harness reattaches a detached plan — and what the reviewer is told
// about it.
//
// There are two ways back and they must never disagree: the Reattach button
// and "Copy command". They differ only in where the command lands, so which
// binary resumes, and what is said about it, is decided HERE, once, and read
// by both. A second copy of this reasoning is how a Codex reviewer ends up
// with a clipboard command that runs `claude --resume` on a thread id: no
// error, a silently FRESH conversation, and a phantom plan showing literal
// sentinel text.
//
// Pure. No Tauri, no React, no clock — the whole point is that it can be
// pinned by a test that costs nothing to run.

import type { DetachReason } from "../types";
import { parseBackend, backendLabel, type Backend } from "./backendChoice";
export type RestoreHarness = Backend;

/** What `prepare_restore` resolved against the harness's own files.
 *
 *  Mirrors `ResumeTarget` in `src-tauri/src/lib.rs`. */
export interface RestorePrep {
  /** The cwd the resume must run from. */
  cwd: string | null;
  /** Is there a conversation on disk to resume into — and did we even look?
   *  Only the Claude arm ever answers anything but `unchecked`; see
   *  `RestoreHistory` in `src-tauri/src/lib.rs` for why this isn't a Boolean. */
  history: "available" | "missing" | "unchecked";
  /** The conversation lives somewhere other than the plan's project path. */
  relocated: boolean;
  /** Its plan file already holds the restore marker, so the resumed session has
   *  one tool call to make instead of three. Claude arm only. */
  primed: boolean;
}

export interface HarnessInput {
  /** Stored provenance, from `sessions.backend`. */
  backend?: string | null;
  /** What the reviewer picked in the detached strip. Only ever consulted for
   *  a row that has no stored provenance. */
  choice?: RestoreHarness | null;
}

export interface HarnessDecision {
  /** The harness this restore will actually use. */
  harness: RestoreHarness;
  /** Nothing was stored, so this is a guess (or the reviewer's own pick). The
   *  strip shows a harness choice when this is true — and only then, because
   *  asking a known-Codex reviewer which harness wrote their plan is asking
   *  them to confirm something Redline already knows. */
  legacy: boolean;
  /** True once a legacy row's reviewer has actually chosen. Separates "we are
   *  defaulting to Claude because we have nothing" from "they picked Claude". */
  chosen: boolean;
  /** The harness's name, for reviewer-facing copy. */
  label: string;
}

/** The full name, as a reviewer would say it. */
export function harnessLabel(h: RestoreHarness): string {
  return h === "claude-code" ? "Claude Code" : backendLabel(h);
}

/** The short name for mid-sentence use ("Codex is no longer waiting"). */
export function harnessShortLabel(h: RestoreHarness): string {
  return backendLabel(h);
}

/** Resolve the harness for a restore.
 *
 *  Stored provenance always wins: it came from the hook payload of the session
 *  that actually wrote the plan, which is the only witness there is. A reviewer
 *  cannot override it, because there is nothing to override — the conversation
 *  exists in exactly one harness's store.
 *
 *  A row with nothing stored is legacy (written before the `backend` column, or
 *  by a hook that didn't send a provider). Its id proves nothing: current Codex
 *  issues UUID session ids that are indistinguishable from Claude's, so
 *  sniffing the shape would be a coin flip dressed as a decision. So: ask, and
 *  until answered run the Claude path — which is precisely what every one of
 *  these rows did for its whole life. */
export function resolveRestoreHarness(input: HarnessInput): HarnessDecision {
  const stored = (input.backend ?? "").trim();
  if (stored) {
    const harness = parseBackend(stored);
    return {
      harness,
      legacy: false,
      chosen: false,
      label: harnessLabel(harness),
    };
  }
  const harness = input.choice ?? "claude-code";
  return {
    harness,
    legacy: true,
    chosen: !!input.choice,
    label: harnessLabel(harness),
  };
}

/** A toast: what to say and how long to leave it up. */
export interface RestoreNote {
  message: string;
  ms: number;
}

/** Said while a reattach waits on a conversation that isn't on disk: only
 *  Claude can report it, and the plan still comes back, without its history.
 *  (`unchecked` is NOT this: it means nobody looked.) */
export const FRESH_NOTE = "Its conversation is no longer saved, so the plan comes back without that history.";

/** The one thing the clipboard path owes a reviewer that the button does not.
 *
 *  Redline keeps the resume's raw terminal out of sight because a resumed
 *  session replays its earlier user turns, and Redline's own control events
 *  replayed back read as an accidental double-send. The reviewer's own
 *  terminal shows the conversation as the harness draws it, prior control
 *  events and all. Say it as what it is, a difference in what is being
 *  *shown*: nothing was removed from anyone's transcript, and claiming
 *  otherwise would be a lie about their own files. */
const EXTERNAL_PRESENTATION_NOTE =
  " Earlier Redline messages in that conversation will show there; nothing was removed from it.";

/** Told after the resume command has been put on the clipboard. `open`: a CLI
 *  still has the conversation, and pasting now would run it twice. */
export function restoreCopiedNote(d: HarnessDecision, prep: RestorePrep, open = false): RestoreNote {
  const who = harnessShortLabel(d.harness);
  const message = open
    ? `${d.label} command copied. ${who} still has this conversation open: quit it there before you paste.`
    : prep.history === "missing"
      ? `${d.label} command copied. Its conversation is no longer saved, so it starts fresh.`
      : `${d.label} command copied. Paste it into a terminal.`;
  return { message: message + EXTERNAL_PRESENTATION_NOTE, ms: 10000 };
}

/** The detached strip's few words: only why, short enough for a narrow one.
 *  It is the first thing a reviewer reads when their plan goes quiet; naming
 *  the wrong harness there turns a recoverable state into an apparent bug. */
export function detachedReason(d: HarnessDecision, reason: DetachReason | null | undefined): string {
  // Nothing stored and nothing picked: claim neither harness.
  const who = d.legacy && !d.chosen ? "Its agent" : harnessShortLabel(d.harness);
  switch (reason) {
    case "expired":
      return "The wait for your review ran out";
    case "restarted":
      return `Redline restarted, so ${lower(who)} stopped waiting`;
    case "undone":
      return "You undid the approval";
    case "archived":
      return `You archived this plan, so ${lower(who)} stopped waiting`;
    default:
      return `${who} stopped waiting`;
  }
}
const lower = (who: string) => (who === "Its agent" ? "its agent" : who);

/** The sidebar's `detached` pill tooltip. */
export function detachedPillTitle(backend?: string | null, reason?: DetachReason | null): string {
  return `${detachedReason(resolveRestoreHarness({ backend }), reason)}. Open the plan and press Reattach.`;
}
