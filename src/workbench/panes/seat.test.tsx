// @vitest-environment jsdom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSeat, zoomedDocument, type Insets } from "./seat";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Box = [x: number, y: number, w: number, h: number];
/** jsdom lays nothing out: each element's box is its `data-box`. */
const boxOf = (el: Element): Box => (el.getAttribute("data-box") ?? "0,0,0,0").split(",").map(Number) as Box;

let host: HTMLElement;
let root: Root;
beforeEach(() => {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    return new DOMRect(...boxOf(this));
  });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

function Control({ over, seen }: { over: (stage: Element) => Element | null; seen: (box: Insets) => void }) {
  const ref = useRef<HTMLDivElement | null>(null);
  useSeat(ref, over, (_, box) => seen(box));
  return <div ref={ref} data-control />;
}
const control = () => host.querySelector<HTMLElement>("[data-control]")!;

/** The stage at (240, 38), 900 × 800: a plan and a door side by side. */
function Stage({ planFocused = true, plan = true, over = zoomedDocument, seen }: { planFocused?: boolean; plan?: boolean; over?: (stage: Element) => Element | null; seen: (box: Insets) => void }) {
  return (
    <div className="rl-surface-pane" data-box="240,38,900,800">
      <Control over={over} seen={seen} />
      <div className="rl-wb-tab-body">
        {plan && (
          <div className="rl-wb-pane" data-pane-kind="plan" data-focused={planFocused ? "" : undefined} data-box="240,72,450,766">
            <div data-scroller data-box="240,139,450,655"><article className="doc-article" /></div>
          </div>
        )}
        <div className="rl-wb-pane" data-pane-kind="door" data-focused={planFocused ? undefined : ""} data-box="690,72,450,766" />
      </div>
    </div>
  );
}

describe("a control seated over a pane's document", () => {
  it("measures the zoom pill's insets from the plan's own text, whichever pane has the focus", () => {
    for (const planFocused of [true, false]) {
      const seen = vi.fn();
      act(() => root.render(<Stage planFocused={planFocused} seen={seen} />));
      expect(seen).toHaveBeenLastCalledWith({ top: 101, right: 450, bottom: 44, left: 0 });
      expect(control().style.visibility).toBe("");
    }
  });

  it("never hides the zoom pill: with no document laid out it takes the stage's corner", () => {
    const seen = vi.fn();
    act(() => root.render(<Stage plan={false} seen={seen} />));
    expect(seen).toHaveBeenLastCalledWith({ top: 0, right: 0, bottom: 0, left: 0 });
    expect(control().style.visibility).toBe("");
  });

  it("puts the outline away while no plan has the focus, and back when one does", () => {
    const seen = vi.fn();
    const scroller = () => host.querySelector(".rl-wb-pane[data-pane-kind=plan][data-focused] [data-scroller]");
    act(() => root.render(<Stage planFocused={false} over={scroller} seen={seen} />));
    expect(control().style.visibility).toBe("hidden");
    act(() => root.render(<Stage over={scroller} seen={seen} />));
    expect(control().style.visibility).toBe("");
    expect(seen).toHaveBeenLastCalledWith({ top: 101, right: 450, bottom: 44, left: 0 });
  });
});
