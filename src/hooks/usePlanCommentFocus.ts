// SPDX-License-Identifier: Apache-2.0
import { useEffect, useRef } from "react";
import type { Editor } from "@tiptap/core";
import type { Comment } from "../types";
import { scrollPlanTarget } from "../lib/scrollPlanTarget";

export function usePlanCommentFocus(editor: Editor | null, comments: Comment[] | undefined, focusedCommentId?: string | null, focusNonce?: number) {
  const commentsRef = useRef(comments);
  commentsRef.current = comments;
  // Decoration refreshes can replace spans; refresh their focus without
  // moving the document while the reviewer is reading or composing.
  useEffect(() => {
    editor?.commands.focusCommentHighlight(focusedCommentId ?? null);
  }, [editor, comments, focusedCommentId]);
  useEffect(() => {
    if (!editor) return;

    if (!focusedCommentId) return;
    // Visible acknowledgement of the focus gesture: a brief background flash
    // on the scrolled-to element. Remove → reflow → re-add so a re-click on
    // an already-flashed element restarts the animation; a timer clears the
    // class afterwards so it can't linger on a node the effect never revisits.
    const flash = (el: HTMLElement) => {
      el.classList.remove("rl-focus-flash");
      void el.offsetWidth;
      el.classList.add("rl-focus-flash");
      window.setTimeout(() => el.classList.remove("rl-focus-flash"), 1300);
    };
    const dom = editor.view.dom.querySelector(
      `[data-comment-id="${cssEscape(focusedCommentId)}"]`,
    );
    if (dom instanceof HTMLElement) {
      scrollPlanTarget(dom);
      flash(dom);
      return;
    }
    const target = (commentsRef.current ?? []).find((c) => c.id === focusedCommentId);
    const targetBlockId = target?.blockId;
    if (!targetBlockId) return;
    let scrolled = false;
    editor.state.doc.forEach((node, pos) => {
      if (scrolled) return;
      if (node.attrs?.blockId !== targetBlockId) return;
      const dom = editor.view.nodeDOM(pos);
      if (dom instanceof HTMLElement) {
        scrollPlanTarget(dom);
        flash(dom);
        scrolled = true;
      }
    });
  }, [editor, focusedCommentId, focusNonce]);

}

/** Minimal CSS.escape polyfill — Tauri WebViews support it but TS lib defs
 *  may flag it as `any`. Comment ids are `c-NNN`, so plain concatenation is
 *  safe; this keeps the query bulletproof if the id format ever changes. */
function cssEscape(s: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
    return CSS.escape(s);
  }
  return s.replace(/["\\\n]/g, "\\$&");
}
