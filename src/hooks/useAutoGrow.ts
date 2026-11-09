// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
import { useLayoutEffect, useRef, type RefObject } from "react";

// Auto-grow a <textarea> to fit its content — no inner scrollbar, no manual
// resize handle. Mirror of the document sidecar composer (CommentThread): the
// box expands as the reviewer types and snaps back when the value is cleared
// on send. Pass the current text as `value` so it recomputes on every edit and
// whenever the parent resets the draft.
//
// Pair with `resize: none; overflow: hidden;` on the textarea so the measured
// scrollHeight reflects the content, not a scrolled viewport.
export function useAutoGrow<T extends HTMLTextAreaElement>(value: string, externalRef?: RefObject<T | null>) {
  const ownRef = useRef<T | null>(null);
  const ref = externalRef ?? ownRef;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    // Shrinking to auto can clamp a scrolled rail before we restore the height.
    // Preserve all ancestor offsets through that temporary layout, including
    // overflow:hidden frames that WebKit can scroll while revealing a caret.
    const offsets: [HTMLElement, number, number][] = [];
    for (let parent = el.parentElement; parent; parent = parent.parentElement) {
      offsets.push([parent, parent.scrollTop, parent.scrollLeft]);
    }
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
    for (const [parent, top, left] of offsets) {
      if (parent.scrollTop !== top) parent.scrollTop = top;
      if (parent.scrollLeft !== left) parent.scrollLeft = left;
    }
  }, [value, ref]);
  return ref;
}
