// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from "vitest";
import { scrollPlanTarget } from "./scrollPlanTarget";
it("centres a scrolled mark in its document viewport without displacing clipped frames", () => {
  const frame = document.createElement("div"); frame.style.overflowY = "hidden";
  const scroller = document.createElement("div"); scroller.style.overflowY = "auto";
  const mark = document.createElement("span"); scroller.append(mark); frame.append(scroller); document.body.append(frame);
  scroller.scrollTop = 900;
  Object.defineProperty(scroller, "clientHeight", { value: 326 });
  scroller.getBoundingClientRect = () => ({ top: 100 } as DOMRect);
  mark.getBoundingClientRect = () => ({ top: 500, height: 20 } as DOMRect);
  const scroll = vi.fn(); scroller.scrollTo = scroll; frame.scrollTo = vi.fn();
  scrollPlanTarget(mark);
  expect(scroll).toHaveBeenCalledWith({ top: 1147, behavior: "smooth" });
  expect(frame.scrollTo).not.toHaveBeenCalled(); expect(frame.scrollTop).toBe(0);
  frame.remove();
});
it("reveals code-block marks in the plan, not their inner overflow wrapper", () => {
  const scroller = document.createElement("div"); scroller.style.overflowY = "auto";
  const article = document.createElement("article"); article.className = "doc-article";
  const code = document.createElement("pre"); code.style.overflowY = "auto";
  const mark = document.createElement("span"); code.append(mark); article.append(code); scroller.append(article);
  document.body.append(scroller); scroller.scrollTo = vi.fn(); code.scrollTo = vi.fn();
  scrollPlanTarget(mark);
  expect(scroller.scrollTo).toHaveBeenCalledOnce(); expect(code.scrollTo).not.toHaveBeenCalled();
  scroller.remove();
});
