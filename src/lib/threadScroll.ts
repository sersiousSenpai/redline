// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian

// When a chat thread moves by itself, and where it comes to rest. Pure, and
// shared by every chat: `useStickToBottom` applies it to the threads that load
// whole, `useConversationScroll` to the Agent tab's, which loads in pages.
//
// The rule: a new reply is followed until its first line would leave the top
// of the view, and the view holds there, so a long answer is read from the
// top without scrolling. "Jump to latest" follows it to the end instead, for
// the rest of that turn. A reader who scrolls is never moved.

/** How close to the end still counts as reading it, and how much of the
 *  newest text can be out of view before "Jump to latest" is offered. */
export const FOLLOW_WITHIN_PX = 48;

/** The room kept above a held reply's first line. */
export const HOLD_MARGIN_PX = 12;

/** What the view does with new text:
 *  - `read`: follow it, holding once the reply's start reaches the top;
 *  - `end`: follow it to its end ("Jump to latest", an old thread opened);
 *  - `free`: nothing, the reader has the scroll. */
export type Follow = "read" | "end" | "free";

/** Where things are, in the scroller's own coordinates. */
export interface Place {
  /** Where the view's top is. */
  top: number;
  /** Where the view's top would be with the thread's end in view: the newest
   *  text, and a composer that sits under it in the same scroller. */
  end: number;
  /** The same for the newest text alone. */
  latest: number;
  /** The furthest the scroller goes. */
  max: number;
  /** Where the view's top would be with the newest reply's first line at the
   *  top; null while the newest message has no reply. */
  start: number | null;
}

/** The reply is taller than the view has room for: following it any further
 *  would push its first line out. */
export const outgrown = (p: Place): boolean => p.start !== null && p.end > p.start;

/** Where new text leaves the view, or null to leave it alone. */
export function restAt(mode: Follow, p: Place): number | null {
  if (mode === "free") return null;
  return mode === "read" && p.start !== null ? Math.min(p.end, p.start) : p.end;
}

/** The scroll moved and nobody here moved it: the reader did, from `from`.
 *  Up always hands them the scroll. Down to the end follows again: from the
 *  reply's start while it still fits, else to its end, which is where they
 *  went. */
export function afterScroll(mode: Follow, from: number, p: Place): Follow {
  // Shorter content pulls the view up to the new end. That is not a reader.
  if (p.top < from) return p.top >= p.max - 1 ? mode : "free";
  if (p.latest - p.top >= FOLLOW_WITHIN_PX) return "free";
  return outgrown(p) ? "end" : "read";
}

/** A new turn begins. It is followed from its start again, unless the reader
 *  is elsewhere: scrolled away, or still held at the reply before it. */
export const onNewTurn = (mode: Follow, held: boolean): Follow => (mode === "free" || held ? "free" : "read");

/** The newest text is out of view. */
export const newestHidden = (p: Place): boolean => p.latest - p.top > FOLLOW_WITHIN_PX;
