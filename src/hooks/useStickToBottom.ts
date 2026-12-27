// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
//! The scroll rule every chat thread shares (`lib/threadScroll`): follow a
//! new reply, hold once its first line reaches the top of the view, offer
//! "Jump to latest" while the newest text is out of view, and never move a
//! reader who scrolled.
//!
//! It reads the thread as `ReplyBlock` and `UserTurn` draw it (`data-reply`,
//! `data-user-turn`), so a surface wires up a ref and nothing about its turns.
//!
//! A `deps` change is not the only thing that moves the text. The viewport
//! shrinks under a composer or a notice, a diagram or a picture is drawn late
//! and grows its row, and a reply settles from its live block into a row that
//! may sit elsewhere. Sizes are watched and the settle is matched, in the same
//! frame, so none of them shows as a jump.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { afterScroll, HOLD_MARGIN_PX, newestHidden, onNewTurn, outgrown, restAt, type Follow, type Place } from "../lib/threadScroll";

export interface StickToBottom<E extends HTMLElement> {
  /** Attach to the scrolling container, or with `nested` to the thread. */
  ref: React.RefObject<E | null>;
  /** The reader is sending: follow what comes next. A message queued behind a
   *  running reply adds nothing to the thread, so it moves nothing. */
  stick: () => void;
  /** "Jump to latest": to the newest line now, and to the end of this turn. */
  jump: () => void;
  /** The newest text is out of view: show "Jump to latest". */
  away: boolean;
}

export interface StickOptions {
  /** The thread grows inside a scroller it shares (a card in a list of them),
   *  its composer included. It moves that scroller only after a send of its
   *  own, and only ever down. */
  nested?: boolean;
}

/** A thread and the scroller it moves, with the listeners on them. */
interface Bound {
  root: HTMLElement;
  scroller: HTMLElement;
  nested: boolean;
  sizes: ResizeObserver | null;
  /** What stays above a held reply: a margin, and under a header stuck to
   *  the scroller's top, that header (its `scroll-padding-top`). */
  above: number;
  seen: WeakSet<Element>;
  rows: number;
  last: Element | null;
  release: () => void;
}

function scrollingAncestor(el: HTMLElement): HTMLElement | null {
  for (let n = el.parentElement; n; n = n.parentElement) if (/auto|scroll/.test(getComputedStyle(n).overflowY)) return n;
  return null;
}

/**
 * @param deps values whose change may have moved the thread's end (the
 *        message list and the streaming text). Passed as an array, spread into
 *        the effect's dependency list.
 */
export function useStickToBottom<E extends HTMLElement = HTMLDivElement>(
  deps: readonly unknown[],
  { nested = false }: StickOptions = {},
): StickToBottom<E> {
  const ref = useRef<E | null>(null);
  const bound = useRef<Bound | null>(null);
  const mode = useRef<Follow>("end");
  /** The thread as it was last left: where the view was put, and the turn. */
  const seen = useRef({ at: 0, held: false, live: false, liveY: 0, replies: 0, asked: 0 });
  const [away, setAway] = useState(false);

  const read = useCallback(({ root, scroller, nested, above }: Bound) => {
    const replies = root.querySelectorAll<HTMLElement>("[data-reply]");
    const turns = root.querySelectorAll("[data-user-turn]");
    const last = replies[replies.length - 1], question = turns[turns.length - 1];
    // The newest reply, unless a question is still waiting for its own.
    const reply = last && !(question && last.compareDocumentPosition(question) & Node.DOCUMENT_POSITION_FOLLOWING) ? last : null;
    const top = scroller.scrollTop;
    const origin = scroller.getBoundingClientRect().top + scroller.clientTop - top;
    const max = scroller.scrollHeight - scroller.clientHeight;
    const replyY = reply ? reply.getBoundingClientRect().top - origin : 0;
    const under = (el: Element | undefined) => (el ? Math.min(max, el.getBoundingClientRect().bottom - origin + HOLD_MARGIN_PX - scroller.clientHeight) : top);
    const end = nested ? under(root) : max;
    const place: Place = { top, end, max, latest: nested ? under(reply ?? question) : max, start: reply ? Math.max(0, replyY - above) : null };
    return { place, replyY, live: reply?.dataset.reply === "live", replies: replies.length, asked: turns.length, settled: !!reply };
  }, []);

  /** The thread changed: put the view where the rule says. */
  const arrange = useCallback(() => {
    const b = bound.current;
    // Hidden, or between two hosts: nothing to measure, and nothing to move.
    if (!b || !b.scroller.clientHeight) return;
    const was = seen.current;
    const now = read(b);
    if (now.live && (!was.live || now.asked > was.asked)) mode.current = onNewTurn(mode.current, was.held);
    // A reply that no turn here streamed: the one being read keeps the view.
    else if (was.held && now.replies > was.replies) mode.current = "free";
    const { place } = now;
    let to = restAt(mode.current, place);
    if (b.nested && to !== null && to < place.top) to = null;
    // The reply settled into a row above or below where it streamed: the
    // reader keeps the line they were on.
    if (to === null && was.live && !now.live && now.settled && now.replies >= was.replies && was.liveY < place.top + b.scroller.clientHeight) to = place.top + now.replyY - was.liveY;
    if (to !== null && to !== place.top) b.scroller.scrollTop = to;
    // Read back: the browser clamps and rounds.
    place.top = b.scroller.scrollTop;
    seen.current = {
      at: place.top,
      held: mode.current === "read" && outgrown(place),
      live: now.live, liveY: now.replyY, replies: now.replies, asked: now.asked,
    };
    setAway(newestHidden(place));
  }, [read]);

  const release = useCallback(() => {
    bound.current?.release();
    bound.current = null;
  }, []);

  // Every render, because the scroller comes and goes with the surface's own
  // views (Talk's settings, a folded thread). Two compares when it hasn't.
  useLayoutEffect(() => {
    const root = ref.current, was = bound.current;
    if (was?.root === root && was?.nested === nested) return;
    release();
    const scroller = root && (nested ? scrollingAncestor(root) : root);
    if (!root || !scroller) return;
    // An old thread opens on its newest message; one inside a shared scroller
    // leaves it where the reader has it. Enlarged mid-reply, it carries on.
    if (was?.root !== root || !seen.current.live) mode.current = nested ? "free" : "end";
    if (was?.root !== root) seen.current = { at: scroller.scrollTop, held: false, live: false, liveY: 0, replies: 0, asked: 0 };
    seen.current.at = scroller.scrollTop;
    const onScroll = () => {
      const b = bound.current;
      if (!b || !scroller.clientHeight || Math.abs(scroller.scrollTop - seen.current.at) < 1) return;
      const { place } = read(b);
      mode.current = afterScroll(mode.current, seen.current.at, place);
      seen.current.at = place.top;
      seen.current.held = mode.current === "read" && outgrown(place);
      setAway(newestHidden(place));
    };
    // The first notch up hands over the scroll at once. Waiting for its scroll
    // event would let a fast reply pin the view back before it arrives.
    const onWheel = (e: WheelEvent) => {
      if (e.deltaY >= 0 || e.ctrlKey || Math.abs(e.deltaX) > Math.abs(e.deltaY) || scroller.scrollTop <= 0) return;
      for (let n = e.target as Element | null; n && n !== scroller; n = n.parentElement) if (n.scrollTop > 0) return;
      mode.current = "free";
      seen.current.held = false;
    };
    // In a shared scroller, a press on something else is the reader moving on.
    const onPress = (e: Event) => {
      if (!root.contains(e.target as Node)) mode.current = "free";
    };
    if (nested) scroller.addEventListener("pointerdown", onPress, { passive: true });
    scroller.addEventListener("scroll", onScroll, { passive: true });
    scroller.addEventListener("wheel", onWheel, { passive: true });
    const sizes = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(arrange);
    sizes?.observe(scroller);
    if (nested) sizes?.observe(root);
    bound.current = {
      root, scroller, nested, sizes, above: HOLD_MARGIN_PX + (parseFloat(getComputedStyle(scroller).scrollPaddingTop) || 0), seen: new WeakSet(), rows: -1, last: null,
      release: () => {
        sizes?.disconnect();
        scroller.removeEventListener("pointerdown", onPress);
        scroller.removeEventListener("scroll", onScroll);
        scroller.removeEventListener("wheel", onWheel);
      },
    };
  });
  useEffect(() => release, [release]);

  // Layout, not passive: the view is right before the frame paints, so a frame
  // never shows the thread somewhere it won't be.
  useLayoutEffect(() => {
    arrange();
    const b = bound.current;
    if (!b || !b.sizes || b.nested) return;
    // Every row, since a picture anywhere above moves what is below it. Looked
    // over only when a row came or went — once a turn, never once a token.
    const { childElementCount: rows, lastElementChild: last, children } = b.root;
    if (b.rows === rows && b.last === last) return;
    b.rows = rows;
    b.last = last;
    for (const row of children) if (!b.seen.has(row)) {
      b.seen.add(row);
      b.sizes.observe(row);
    }
    // The caller owns what "changed" means; this hook owns the rule.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nested, ...deps]);

  const stick = useCallback(() => {
    if (seen.current.live) return;
    mode.current = "end";
    seen.current.held = false;
  }, []);

  const jump = useCallback(() => {
    mode.current = "end";
    arrange();
  }, [arrange]);

  return { ref, stick, jump, away };
}
