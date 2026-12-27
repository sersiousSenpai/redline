// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
import { useLayoutEffect, useRef, type RefObject } from "react";

/** The height a textarea's words need, its frame included; 0 out of sight.
 *  It shrinks to be measured, so the box around it is held at its height
 *  meanwhile: let go, the thread above would grow, scroll, and take that for
 *  the reader leaving the newest line. The caller sets the height next. */
export function contentHeight(el: HTMLTextAreaElement): number {
  const box = el.parentElement;
  const held = box?.style.minHeight ?? "";
  if (box) box.style.minHeight = `${box.offsetHeight}px`;
  el.style.height = "auto";
  const height = el.scrollHeight && el.scrollHeight + el.offsetHeight - el.clientHeight;
  if (box) box.style.minHeight = held;
  return height;
}

function fit(el: HTMLTextAreaElement) {
  // Shrinking to auto can clamp a scrolled rail before we restore the height.
  // Preserve all ancestor offsets through that temporary layout, including
  // overflow:hidden frames that WebKit can scroll while revealing a caret.
  const offsets: [HTMLElement, number, number][] = [];
  for (let parent = el.parentElement; parent; parent = parent.parentElement) {
    offsets.push([parent, parent.scrollTop, parent.scrollLeft]);
  }
  // Mounted out of sight it measures 0: the stylesheet's height stands, or
  // it would be shown pinned at none.
  const height = contentHeight(el);
  el.style.height = height ? `${height}px` : "";
  for (const [parent, top, left] of offsets) {
    if (parent.scrollTop !== top) parent.scrollTop = top;
    if (parent.scrollLeft !== left) parent.scrollLeft = left;
  }
}

// Auto-grow a <textarea> to fit its content — no inner scrollbar, no manual
// resize handle. Mirror of the document sidecar composer (CommentThread): the
// box expands as the reviewer types and snaps back when the value is cleared
// on send. Pass the current text as `value` so it recomputes on every edit and
// whenever the parent resets the draft.
//
// Pair with `resize: none; overflow: hidden;` on the textarea so the measured
// scrollHeight reflects the content, not a scrolled viewport — or with
// `.rl-grow-box`, which stops at a chat's limit and scrolls from there.
//
// Measured again when its width changes: a column still opening is a few
// pixels wide, where one line of placeholder wraps into half a window.
export function useAutoGrow<T extends HTMLTextAreaElement>(value: string, externalRef?: RefObject<T | null>) {
  const ownRef = useRef<T | null>(null);
  const ref = externalRef ?? ownRef;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    fit(el);
    if (typeof ResizeObserver === "undefined") return;
    let width = el.offsetWidth;
    const seen = new ResizeObserver(() => {
      if (el.offsetWidth === width) return;
      width = el.offsetWidth;
      fit(el);
    });
    seen.observe(el);
    return () => seen.disconnect();
  }, [value, ref]);
  return ref;
}
