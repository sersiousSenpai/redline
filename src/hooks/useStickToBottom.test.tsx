// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
//
// The scroll rule every chat thread shares, on a thread with a layout: a
// reply is followed, held once its first line reaches the top, never chased
// unless asked, and a reader who scrolls is left alone — through the settle,
// a late diagram, a queued turn and a shrinking view.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fakeThreadLayout } from "../lib/threadLayout.fake";
import { useStickToBottom } from "./useStickToBottom";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Row = { id: string; who: "you" | "live" | "settled" | "card"; h: number };
const you = (id: string, h = 40): Row => ({ id, who: "you", h });
const live = (h: number): Row => ({ id: "live", who: "live", h });
const said = (id: string, h: number): Row => ({ id, who: "settled", h });

let fake: ReturnType<typeof fakeThreadLayout>;
let host: HTMLDivElement;
let root: Root;
let api: ReturnType<typeof useStickToBottom<HTMLDivElement>>;

beforeEach(() => {
  fake = fakeThreadLayout();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  fake.restore();
});

const rowsOf = (rows: Row[]) => rows.map((r) => (
  <div key={r.id} data-id={r.id} data-h={r.h} {...(r.who === "you" ? { "data-user-turn": "" } : r.who === "card" ? {} : { "data-reply": r.who })} />
));
function Thread({ rows, view }: { rows: Row[]; view: number }) {
  api = useStickToBottom<HTMLDivElement>([rows]);
  return <div data-scroller data-view={view} ref={api.ref}>{rowsOf(rows)}</div>;
}
const scroller = () => host.querySelector("[data-scroller]") as HTMLDivElement;
const top = () => scroller().scrollTop;
const VIEW = 300;
const render = (rows: Row[], view = VIEW) => act(async () => root.render(<Thread rows={rows} view={view} />));
const layout = () => act(async () => fake.layout());
/** The reader's own scroll: the box moves, then its event arrives. */
const scroll = (to: number, el: HTMLElement = scroller()) => act(async () => { el.scrollTop = to; el.dispatchEvent(new Event("scroll")); });
/** A box's height changes with no render: a picture loads, a diagram draws. */
const grow = async (id: string, h: number) => { host.querySelector(`[data-id="${id}"]`)!.setAttribute("data-h", String(h)); await layout(); };
/** Where a row's top sits in the view. */
const at = (id: string) => host.querySelector(`[data-id="${id}"]`)!.getBoundingClientRect().top - scroller().getBoundingClientRect().top;

const OLD = [you("q1"), said("a1", 500)];
/** One question in flight, its reply `h` px so far. */
const asking = (h: number) => [...OLD, you("q2"), live(h)];
const settled = (h: number) => [...OLD, you("q2"), said("a2", h)];
/** The send, as a surface makes it. */
const send = async () => { await act(async () => api.stick()); await render(asking(20)); };

describe("useStickToBottom", () => {
  it("opens an old thread on its newest message, however long the reply above it", async () => {
    await render(OLD);
    expect(top()).toBe(540 - VIEW);
    expect(api.away).toBe(false);
  });

  it("BC-38 follows a new reply, then holds it at its start once it outgrows the view", async () => {
    await render(OLD);
    await send();
    expect(top()).toBe(600 - VIEW);
    await render(asking(200));
    expect(top()).toBe(780 - VIEW);
    expect(api.away).toBe(false);
    // 580 is where the reply starts; 12 px stay above it.
    await render(asking(400));
    expect(at("live")).toBe(12);
    await render(asking(2000));
    expect(at("live")).toBe(12);
    expect(api.away).toBe(true);
  });

  it("holds without a step back or forward as the reply crosses the view's height", async () => {
    await render(OLD);
    await send();
    const tops: number[] = [];
    for (let h = 280; h <= 296; h += 2) { await render(asking(h)); tops.push(top()); }
    expect(tops).toEqual([560, 562, 564, 566, 568, 568, 568, 568, 568]);
  });

  it("BC-38 a held reply settles without moving", async () => {
    await render(OLD);
    await send();
    await render(asking(900));
    const before = top();
    await render(settled(916));
    expect(top()).toBe(before);
    expect(at("a2")).toBe(12);
    expect(api.away).toBe(true);
  });

  it("a reply that never outgrows the view stays at the end through its settle", async () => {
    await render(OLD);
    await send();
    await render(asking(150));
    await render(settled(150));
    expect(top()).toBe(730 - VIEW);
    expect(api.away).toBe(false);
  });

  it("BC-38 a diagram drawn after the settle holds the reply's start, rather than chasing its end", async () => {
    await render(OLD);
    await send();
    await render(asking(150));
    await render(settled(150));
    await grow("a2", 900);
    expect(at("a2")).toBe(12);
    expect(api.away).toBe(true);
  });

  it("a picture that loads above a held reply leaves it where it is", async () => {
    await render(OLD);
    await send();
    await render(asking(900));
    await grow("a1", 760);
    expect(at("live")).toBe(12);
  });

  it("BC-38 “Jump to latest” follows to the end for the rest of the turn, and the next turn is held again", async () => {
    await render(OLD);
    await send();
    await render(asking(900));
    await act(async () => api.jump());
    expect(top()).toBe(1480 - VIEW);
    expect(api.away).toBe(false);
    await render(asking(1400));
    expect(top()).toBe(1980 - VIEW);
    await render(settled(1400));
    expect(top()).toBe(1980 - VIEW);
    // The queue moves on by itself: a new turn, followed from its start.
    const next = [...settled(1400), you("q3")];
    await render([...next, live(20)]);
    await render([...next, live(900)]);
    expect(at("live")).toBe(12);
  });

  it("BC-38 a reader who scrolls up a little is left there by every token, the settle and the next turn", async () => {
    await render(OLD);
    await send();
    await render(asking(200));
    await scroll(top() - 5);
    const mine = top();
    await render(asking(260));
    await render(asking(800));
    expect(top()).toBe(mine);
    expect(api.away).toBe(true);
    await render(settled(800));
    await render([...settled(800), you("q3"), live(20)]);
    expect(top()).toBe(mine);
  });

  it("the first notch of a wheel hands over the scroll before its scroll event arrives", async () => {
    await render(OLD);
    await send();
    await render(asking(200));
    await act(async () => void scroller().dispatchEvent(new WheelEvent("wheel", { deltaY: -4, bubbles: true })));
    const mine = top();
    await render(asking(260));
    expect(top()).toBe(mine);
    // Down again, to the end: followed again, and still held at its start.
    await scroll(1000);
    await render(asking(900));
    expect(at("live")).toBe(12);
  });

  it("BC-38 a reader who scrolls a held reply down to its end gets its end", async () => {
    await render(OLD);
    await send();
    await render(asking(900));
    await scroll(900);
    await render(asking(1000));
    expect(top()).toBe(900);
    await scroll(9999);
    await render(asking(1300));
    expect(top()).toBe(1880 - VIEW);
  });

  it("a message queued behind the reply being read doesn't move it, nor does its turn", async () => {
    await render(OLD);
    await send();
    await render(asking(900));
    const mine = top();
    await act(async () => api.stick());
    await render(asking(950));
    expect(top()).toBe(mine);
    await render([...settled(950), you("q3"), live(20)]);
    expect(top()).toBe(mine);
    expect(api.away).toBe(true);
  });

  it("a stopped reply that leaves nothing moves nothing, and its row is held where it streamed", async () => {
    await render(OLD);
    await send();
    await render(asking(900));
    await render([...OLD, you("q2")]);
    expect(top()).toBe(580 - VIEW);
    await render(settled(880));
    expect(at("a2")).toBe(12);
  });

  it("a reply that settles above the cards it streamed under takes its reader with it", async () => {
    const card: Row = { id: "card", who: "card", h: 80 };
    const before = [...OLD, you("q2"), card];
    await render([...before, live(900)]);
    await act(async () => api.jump());
    await scroll(1000);
    const line = at("live");
    await render([...OLD, you("q2"), said("a2", 900), card]);
    expect(at("a2")).toBe(line);
  });

  it("the end stays in view as the composer or a notice takes height from the thread", async () => {
    await render(OLD);
    await send();
    await render(asking(100));
    scroller().setAttribute("data-view", "240");
    await layout();
    expect(top()).toBe(680 - 240);
    // Taken from under a reply that no longer fits, its start is what stays.
    scroller().setAttribute("data-view", "80");
    await layout();
    expect(at("live")).toBe(12);
  });

  it("keeps its place while hidden", async () => {
    await render(OLD);
    await send();
    await render(asking(900));
    scroller().setAttribute("data-view", "0");
    await render(asking(1200), 0);
    await render(asking(1300), VIEW);
    expect(at("live")).toBe(12);
  });

  it("watches every row once, and stops when the thread goes", async () => {
    await render(OLD);
    const first = fake.watched();
    expect(first).toHaveLength(3);
    await send();
    expect(fake.watched()).toHaveLength(5);
    // A token is not a row.
    await render(asking(60));
    expect(fake.watched()).toHaveLength(5);
    await act(async () => root.unmount());
    expect(fake.watched()).toEqual([]);
    root = createRoot(host);
  });
});

describe("a thread inside a scroller it shares", () => {
  function Card({ rows, before = 200 }: { rows: Row[]; before?: number }) {
    api = useStickToBottom<HTMLDivElement>([rows], { nested: true });
    return (
      <div data-scroller data-view={VIEW} style={{ overflowY: "auto" }}>
        <div data-id="above" data-h={before} />
        <div ref={api.ref}>{rowsOf(rows)}<div data-id="composer" data-h={30} /></div>
        <div data-id="below" data-h={600} />
      </div>
    );
  }
  const card = (rows: Row[]) => act(async () => root.render(<Card rows={rows} />));

  it("opens, and grows, without moving the list", async () => {
    await card(OLD);
    expect(top()).toBe(0);
    await card([...OLD, you("q2"), live(400)]);
    expect(top()).toBe(0);
    expect(api.away).toBe(true);
  });

  it("BC-38 after a send keeps its reply box in view, then holds the reply at its start", async () => {
    await card(OLD);
    await scroll(500);
    await act(async () => api.stick());
    await card([...OLD, you("q2"), live(20)]);
    // The box's foot, with 12 px under it.
    expect(at("composer") + 30).toBe(VIEW - 12);
    await card([...OLD, you("q2"), live(900)]);
    expect(at("live")).toBe(12);
    expect(api.away).toBe(true);
    await card([...OLD, you("q2"), said("a2", 900)]);
    expect(at("a2")).toBe(12);
  });

  it("never scrolls the list back up, and lets go when the reader presses something else in it", async () => {
    await card(OLD);
    await scroll(700);
    await act(async () => api.stick());
    await card([...OLD, you("q2"), live(20)]);
    expect(top()).toBe(700);
    await act(async () => void host.querySelector('[data-id="below"]')!.dispatchEvent(new Event("pointerdown", { bubbles: true })));
    await card([...OLD, you("q2"), live(900)]);
    expect(top()).toBe(700);
  });
});
