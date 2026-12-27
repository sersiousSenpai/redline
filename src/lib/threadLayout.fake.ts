// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
//! A layout for jsdom, which has none: enough of one to test a thread's
//! scrolling. Boxes stack. `data-h` is a box's height, `data-view` makes it a
//! scroller that tall, and `scrollTop` clamps as a browser's does.

const height = (el: Element): number => {
  const h = el.getAttribute("data-h") ?? el.getAttribute("data-view");
  return h !== null ? Number(h) : content(el);
};
const content = (el: Element): number => [...el.children].reduce((sum, child) => sum + height(child), 0);
const isView = (el: Element) => el.hasAttribute("data-view");

const tops = new WeakMap<Element, number>();
const scrollTop = (el: Element) => Math.max(0, Math.min(tops.get(el) ?? 0, content(el) - height(el)));

function top(el: Element): number {
  const parent = el.parentElement;
  if (!parent) return 0;
  let y = top(parent) - (isView(parent) ? scrollTop(parent) : 0);
  for (let n = el.previousElementSibling; n; n = n.previousElementSibling) y += height(n);
  return y;
}

/** Install it; returns the way to a layout pass and the way out. */
export function fakeThreadLayout() {
  const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
  const observers = new Set<{ callback: () => void; sizes: Map<Element, number> }>();
  const had = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class {
    entry: { callback: () => void; sizes: Map<Element, number> };
    constructor(callback: () => void) {
      this.entry = { callback, sizes: new Map() };
      observers.add(this.entry);
    }
    observe(el: Element) { this.entry.sizes.set(el, height(el)); }
    unobserve(el: Element) { this.entry.sizes.delete(el); }
    disconnect() { this.entry.sizes.clear(); }
  } as unknown as typeof ResizeObserver;
  Object.defineProperty(proto, "clientHeight", { configurable: true, get(this: Element) { return height(this); } });
  Object.defineProperty(proto, "scrollHeight", { configurable: true, get(this: Element) { return Math.max(height(this), content(this)); } });
  Object.defineProperty(proto, "scrollTop", { configurable: true, get(this: Element) { return isView(this) ? scrollTop(this) : 0; }, set(this: Element, to: number) { if (isView(this)) { tops.set(this, to); tops.set(this, scrollTop(this)); } } });
  Object.defineProperty(proto, "getBoundingClientRect", { configurable: true, value(this: Element) { const y = top(this), h = height(this); return { top: y, bottom: y + h, height: h, left: 0, right: 300, width: 300, x: 0, y }; } });
  Object.defineProperty(proto, "getClientRects", { configurable: true, value(this: Element) { return height(this) > 0 ? [this.getBoundingClientRect()] : []; } });
  return {
    /** The size watchers whose boxes changed hear of it, as after a layout. */
    layout() {
      for (const o of observers) {
        const changed = [...o.sizes].filter(([el, h]) => height(el) !== h);
        for (const [el] of changed) o.sizes.set(el, height(el));
        if (changed.length) o.callback();
      }
    },
    watched: () => [...observers].flatMap((o) => [...o.sizes.keys()]),
    restore() {
      globalThis.ResizeObserver = had;
      for (const key of ["clientHeight", "scrollHeight", "scrollTop", "getBoundingClientRect", "getClientRects"]) delete proto[key];
    },
  };
}
