// SPDX-License-Identifier: Apache-2.0
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Editor } from "@tiptap/core";
import { expect, it, vi } from "vitest";
import { usePlanCommentFocus } from "./usePlanCommentFocus";
import type { Comment } from "../types";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("refreshes highlights without scrolling on comment refresh; repeated focus gestures scroll only the plan", async () => {
  const frame = document.createElement("div");
  frame.style.overflowY = "hidden"; frame.scrollTop = 0;
  const scroller = document.createElement("div"); scroller.style.overflowY = "auto";
  frame.append(scroller); document.body.append(frame);
  const dom = document.createElement("div"); scroller.append(dom);
  dom.innerHTML = '<span data-comment-id="c1">mark</span>';
  const scroll = vi.fn(); scroller.scrollTo = scroll;
  const focus = vi.fn();
  const editor = { commands: { focusCommentHighlight: focus }, view: { dom } } as unknown as Editor;
  function Test({ comments, nonce }: { comments: Comment[]; nonce: number }) {
    usePlanCommentFocus(editor, comments, "c1", nonce); return null;
  }
  const mount = document.createElement("div"); const root = createRoot(mount);
  await act(async () => root.render(<Test comments={[]} nonce={1} />));
  expect(scroll).toHaveBeenCalledTimes(1);
  await act(async () => root.render(<Test comments={[]} nonce={1} />));
  expect(focus).toHaveBeenCalledTimes(2);
  expect(scroll).toHaveBeenCalledTimes(1);
  await act(async () => root.render(<Test comments={[]} nonce={2} />));
  expect(scroll).toHaveBeenCalledTimes(2);
  expect(frame.scrollTop).toBe(0);
  await act(async () => root.unmount()); frame.remove();
});
