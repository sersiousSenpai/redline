// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
//
// Seats a control that floats on the stage over one pane's document. The
// stage holds any split, each pane with its own rows above and below its
// text, so the control's place is measured, never a fixed inset.

import { useEffect, useLayoutEffect, type RefObject } from "react";

/** How far a document's box is in from each edge of the stage. */
export interface Insets { top: number; right: number; bottom: number; left: number }

/** Keep `ref` over the box `over` finds, `place` writing its insets, and
 *  hidden while `over` finds none. Asked again after every render, and
 *  whenever that box or the stage changes size. */
export function useSeat(ref: RefObject<HTMLElement | null>, over: (stage: Element) => Element | null | undefined, place: (el: HTMLElement, box: Insets) => void): void {
  const seat = (): Element | null => {
    const el = ref.current;
    const stage = el?.closest(".rl-surface-pane");
    if (!el || !stage) return null;
    const target = over(stage);
    el.style.visibility = target ? "" : "hidden";
    if (!target) return null;
    const a = stage.getBoundingClientRect();
    const b = target.getBoundingClientRect();
    place(el, { top: b.top - a.top, right: a.right - b.right, bottom: a.bottom - b.bottom, left: b.left - a.left });
    return target;
  };
  // Before the paint; then again once the panes, mounted after this control,
  // have handed their refs over.
  useLayoutEffect(() => void seat());
  useEffect(() => {
    const target = seat();
    const stage = target?.closest(".rl-surface-pane");
    if (!target || !stage || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => void seat());
    ro.observe(target);
    ro.observe(stage);
    return () => ro.disconnect();
  });
}

/** The document the zoom + line-width pill works on: the focused plan, else
 *  the plan or the draft beside whatever has the focus. With neither laid
 *  out yet it is the stage: the pill never hides. */
export function zoomedDocument(stage: Element): Element {
  const shown = (el: Element | null | undefined) => (el && el.getBoundingClientRect().width > 0 && getComputedStyle(el).visibility !== "hidden" ? el : null);
  const panes = [...stage.querySelectorAll(".rl-wb-tab-body:not([data-hidden]) .rl-wb-pane")].sort((a, b) => Number(b.hasAttribute("data-focused")) - Number(a.hasAttribute("data-focused")));
  for (const pane of panes) {
    const kind = pane.getAttribute("data-pane-kind");
    const doc = kind === "plan" ? shown(pane.querySelector(".doc-article")?.parentElement) : kind === "drafter" ? shown(pane) : null;
    if (doc) return doc;
  }
  return stage;
}
