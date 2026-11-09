// SPDX-License-Identifier: Apache-2.0
/** Reveal within the document's scroller only. scrollIntoView also scrolls
 * overflow:hidden frame ancestors, displacing a paint-contained column and
 * leaving a blank strip beneath it. Those frames aren't document viewports. */
export function scrollPlanTarget(target: HTMLElement) {
  // Code blocks and tables can have their own overflow:auto wrappers. The
  // mark still needs revealing in the document viewport outside the article.
  const article = target.closest<HTMLElement>(".doc-article");
  for (let parent = article?.parentElement ?? target.parentElement; parent; parent = parent.parentElement) {
    if (!/^(auto|scroll)$/.test(getComputedStyle(parent).overflowY)) continue;
    const box = parent.getBoundingClientRect();
    const rect = target.getBoundingClientRect();
    parent.scrollTo({
      top: parent.scrollTop + rect.top - box.top - parent.clientTop - (parent.clientHeight - rect.height) / 2,
      behavior: "smooth",
    });
    return;
  }
}
