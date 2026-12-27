// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
//! The Agent tab's scrolling. The rule is every chat's (`lib/threadScroll`):
//! follow a new turn, hold once its first line reaches the top of the view,
//! offer "Jump to latest", never move a reader who scrolled.
//!
//! It is a hook of its own because this thread loads in pages. Rows are added
//! above the reader (a page of earlier messages) and taken away above them
//! (the oldest falling off a long run), and a finished turn folds its steps
//! into a line. So a reader's view is tied to the row at its top, by where
//! that row sits in the thread, and is put back on it after every change. And
//! turns are counted by the caller, who knows a page's turns from new ones.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { afterScroll, HOLD_MARGIN_PX, newestHidden, onNewTurn, outgrown, restAt, type Follow, type Place } from "../../lib/threadScroll";

/** How close to the top, in px, scrolling asks for the page before. */
const PAGE_AT = 160;

interface ConversationScroll {
  ref: React.RefObject<HTMLDivElement | null>;
  /** The reader is sending: follow what comes next. */
  stick: () => void;
  /** To the newest line now, and to the end of this turn. */
  jump: () => void;
  /** The newest text is out of view. */
  away: boolean;
}

/** `id` finds it again (`data-row`) when a page redraws the turn it is in. */
interface Row {
  el: Element;
  id: string | undefined;
  y: number;
}

/** How far down the thread a row's top is, at the scroll it has now. */
function down(scroller: HTMLElement): (row: Element) => number {
  const origin = scroller.getBoundingClientRect().top + scroller.clientTop - scroller.scrollTop;
  return (row) => row.getBoundingClientRect().top - origin;
}

/** The row at the top of the view, from its block down to its paragraph: the
 *  finest one still there after a change says how far the thread moved. */
function rowAt(list: Element, top: number, y: (el: Element) => number): Row[] {
  const chain: Row[] = [];
  for (let parent: Element | undefined = list; parent; ) {
    let next: Element | undefined;
    for (const el of parent.children) {
      const box = el.getBoundingClientRect();
      if (box.height > 0 && y(el) + box.height > top + 1 && !el.classList.contains("rl-convo-older")) {
        next = el;
        break;
      }
    }
    if (next) chain.push({ el: next, id: (next as HTMLElement).dataset.row, y: y(next) });
    parent = next;
  }
  return chain.reverse();
}

export function useConversationScroll({ turn, live, onTop }: {
  /** Which turn is newest, null before the first; and whether it still runs. */
  turn: number | null;
  live: boolean;
  /** The reader is near the first row held: ask for the page before it. */
  onTop: () => void;
}): ConversationScroll {
  const ref = useRef<HTMLDivElement>(null);
  const mode = useRef<Follow>("end");
  const seen = useRef<{ at: number; held: boolean; turn: number | null; row: Row[] }>({ at: 0, held: false, turn: null, row: [] });
  const [away, setAway] = useState(false);
  const now = useRef({ turn, live, onTop });
  now.current = { turn, live, onTop };

  const read = useCallback((el: HTMLElement) => {
    const y = down(el);
    const answers = el.querySelectorAll(".rl-convo-turn"), asks = el.querySelectorAll(".rl-convo-bubble-wrap");
    const answer = answers[answers.length - 1], ask = asks[asks.length - 1];
    const waiting = !answer || (ask && answer.compareDocumentPosition(ask) & Node.DOCUMENT_POSITION_FOLLOWING);
    const max = el.scrollHeight - el.clientHeight;
    const place: Place = { top: el.scrollTop, end: max, latest: max, max, start: waiting ? null : Math.max(0, y(answer) - HOLD_MARGIN_PX) };
    return place;
  }, []);

  const note = useCallback((el: HTMLElement, place: Place) => {
    const s = seen.current;
    s.at = place.top;
    s.held = mode.current === "read" && outgrown(place);
    // Only a view nothing else places needs its row.
    s.row = mode.current === "free" && el.firstElementChild ? rowAt(el.firstElementChild, place.top, down(el)) : [];
    setAway(newestHidden(place));
  }, []);

  const arrange = useCallback(() => {
    const el = ref.current;
    if (!el?.clientHeight) return;
    const s = seen.current, { turn, live } = now.current;
    const place = read(el);
    if (turn !== s.turn) {
      // Another terminal's conversation: it opens on its newest message.
      if (turn === null) mode.current = "end";
      else if (live) mode.current = onNewTurn(mode.current, s.held);
      else if (s.held) mode.current = "free";
      // Opened on a turn already past the view: you came to see where it is.
      if (s.turn === null && mode.current === "read" && outgrown(place)) mode.current = "end";
      s.turn = turn;
    }
    let to = restAt(mode.current, place);
    if (to === null) {
      const y = down(el);
      for (const row of s.row) {
        const el = row.el.isConnected ? row.el : row.id && ref.current?.querySelector(`[data-row=${JSON.stringify(row.id)}]`);
        if (!el || !el.getClientRects().length) continue;
        to = place.top + y(el) - row.y;
        break;
      }
    }
    if (to !== null && to !== place.top) el.scrollTop = to;
    place.top = el.scrollTop;
    note(el, place);
  }, [read, note]);

  // Every render: a batch, a page and a fold all arrive as one.
  useLayoutEffect(arrange);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onScroll = () => {
      if (!el.clientHeight) return;
      if (Math.abs(el.scrollTop - seen.current.at) >= 1) {
        const place = read(el);
        mode.current = afterScroll(mode.current, seen.current.at, place);
        note(el, place);
      }
      if (el.scrollTop < PAGE_AT) now.current.onTop();
    };
    const onWheel = (e: WheelEvent) => {
      if (e.deltaY >= 0 || e.ctrlKey || Math.abs(e.deltaX) > Math.abs(e.deltaY) || el.scrollTop <= 0) return;
      for (let n = e.target as Element | null; n && n !== el; n = n.parentElement) if (n.scrollTop > 0) return;
      mode.current = "free";
      note(el, read(el));
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    el.addEventListener("wheel", onWheel, { passive: true });
    const sizes = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(arrange);
    sizes?.observe(el);
    if (el.firstElementChild) sizes?.observe(el.firstElementChild);
    return () => {
      sizes?.disconnect();
      el.removeEventListener("scroll", onScroll);
      el.removeEventListener("wheel", onWheel);
    };
  }, [arrange, note, read]);

  const stick = useCallback(() => {
    if (now.current.live) return;
    mode.current = "end";
    seen.current.held = false;
  }, []);
  const jump = useCallback(() => {
    mode.current = "end";
    arrange();
  }, [arrange]);

  return { ref, stick, jump, away };
}
