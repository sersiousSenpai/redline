// SPDX-License-Identifier: Apache-2.0
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { feedbackDraftKey, useFeedbackDraft } from "./useFeedbackDraft";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
it("a delayed save clears only its submitted snapshot, never later edits or another identity", async () => {
  const root = createRoot(document.createElement("div"));
  let draft!: ReturnType<typeof useFeedbackDraft<string>>;
  function Test({ id }: { id: string }) { draft = useFeedbackDraft(feedbackDraftKey("race", id), "seed"); return null; }
  await act(async () => root.render(<Test id="a" />));
  await act(async () => draft[1]("submitted"));
  const finish = draft[2];
  await act(async () => draft[1]("new unsent words"));
  await act(async () => root.render(<Test id="b" />));
  await act(async () => draft[1]("other identity"));
  await act(async () => finish());
  expect(draft[0]).toBe("other identity");
  await act(async () => root.render(<Test id="a" />));
  expect(draft[0]).toBe("new unsent words");
  await act(async () => draft[2]());
  expect(draft[0]).toBe("seed");
  await act(async () => root.unmount());
});
