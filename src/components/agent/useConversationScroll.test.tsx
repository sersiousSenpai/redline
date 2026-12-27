// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
//
// The Agent tab's scrolling, on a thread with a layout: every chat's rule,
// and the reader's own row kept where it is through what only this thread
// does — pages of older turns above it, the oldest rows falling off, a
// finished turn folding its steps.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeThreadLayout } from "../../lib/threadLayout.fake";
import { useConversationScroll } from "./useConversationScroll";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** A turn: its question, and its rows by height. */
type Turn = { id: string; key?: string; rows: number[] };
const VIEW = 300;
let fake: ReturnType<typeof fakeThreadLayout>;
let host: HTMLDivElement;
let root: Root;
let api: ReturnType<typeof useConversationScroll>;
const onTop = vi.fn();

function Convo({ turns, turn, live, older }: { turns: Turn[]; turn: number | null; live: boolean; older: boolean }) {
  api = useConversationScroll({ turn, live, onTop });
  return <div data-scroller data-view={VIEW} ref={api.ref}><div className="rl-convo-list">
    {older && <div className="rl-convo-older" data-h={30} />}
    {turns.map(({ id, key = id, rows }) => [
      <div key={`${key}:ask`} className="rl-convo-bubble-wrap" data-row={`${id}-ask`} data-h={40} />,
      rows.length > 0 && <div key={key} className="rl-convo-turn">{rows.map((h, i) => <div key={i} data-row={`${id}-${i}`} data-h={h} />)}</div>,
    ])}
  </div></div>;
}
const render = (turns: Turn[], over: Partial<{ turn: number | null; live: boolean; older: boolean }> = {}) =>
  act(async () => root.render(<Convo turns={turns} turn={1} live={false} older={false} {...over} />));
const scroller = () => host.querySelector("[data-scroller]") as HTMLDivElement;
const scroll = (to: number) => act(async () => { scroller().scrollTop = to; scroller().dispatchEvent(new Event("scroll")); });
const at = (row: string) => host.querySelector(`[data-row="${row}"]`)!.getBoundingClientRect().top;
const gap = () => scroller().scrollHeight - scroller().scrollTop - VIEW;

beforeEach(() => {
  onTop.mockClear();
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

const A: Turn = { id: "a", rows: [200, 200, 200] }, B: Turn = { id: "b", rows: [100, 300, 100] };
const c = (...rows: number[]): Turn => ({ id: "c", rows });
/** A and B are over; the reader sends C. */
async function sendC() {
  await render([A, B]);
  await act(async () => api.stick());
  await render([A, B, c()], { turn: 2, live: true });
}

describe("useConversationScroll", () => {
  it("opens on the newest message, and on the end of a turn already running past the view", async () => {
    await render([], { turn: null });
    await render([A, B]);
    expect(gap()).toBe(0);
    await act(async () => root.unmount());
    root = createRoot(host);
    await render([], { turn: null });
    await render([A, B], { live: true });
    expect(gap()).toBe(0);
    await render([A, { id: "b", rows: [100, 300, 100, 80] }], { live: true });
    expect(gap()).toBe(0);
  });

  it("follows a new turn, then holds it at its start; Jump follows its end, through the fold at its close", async () => {
    await sendC();
    await render([A, B, c(120)], { turn: 2, live: true });
    expect(gap()).toBe(0);
    await render([A, B, c(120, 400)], { turn: 2, live: true });
    expect(at("c-0")).toBe(12);
    await render([A, B, c(120, 400, 300)], { turn: 2, live: true });
    expect(at("c-0")).toBe(12);
    expect(api.away).toBe(true);
    await act(async () => api.jump());
    expect(gap()).toBe(0);
    await render([A, B, c(120, 400, 300, 90)], { turn: 2, live: true });
    expect(gap()).toBe(0);
    // Over: its steps fold into a line and the answer is left.
    await render([A, B, c(20, 300)], { turn: 2 });
    expect(gap()).toBe(0);
    expect(api.away).toBe(false);
  });

  it("a held turn stays put as it ends and folds", async () => {
    await sendC();
    await render([A, B, c(120, 400, 300)], { turn: 2, live: true });
    await render([A, B, c(20, 400, 300)], { turn: 2 });
    expect(at("c-0")).toBe(12);
  });

  it("a page of older turns moves neither a reader, nor a held turn, nor the live end", async () => {
    const page: Turn[] = [{ id: "x", rows: [500] }, { id: "y", rows: [90, 90] }];
    await render([A, B], { older: true });
    await scroll(150);
    const mine = at("a-0");
    await render([...page, A, B], { older: true });
    expect(at("a-0")).toBe(mine);
    // The last page takes the "earlier messages" line with it.
    await render([{ id: "w", rows: [70] }, ...page, A, B]);
    expect(at("a-0")).toBe(mine);
    expect(api.away).toBe(true);
    // Back at the end, the next turn is followed as ever.
    await scroll(99999);
    await render([...page, A, B, c(400)], { turn: 2, live: true });
    expect(at("c-0")).toBe(12);
    await render([{ id: "w", rows: [70] }, ...page, A, B, c(400, 50)], { turn: 2, live: true });
    expect(at("c-0")).toBe(12);
  });

  it("a page that completes the turn being read, drawing it again, keeps its line", async () => {
    await render([{ id: "b", key: "part", rows: [100, 300, 300] }], { older: true });
    await scroll(200);
    const mine = at("b-1");
    await render([A, { id: "b", rows: [100, 300, 300] }]);
    expect(at("b-1")).toBe(mine);
  });

  it("the oldest rows falling off, and a fold above, leave the reader's row where it is", async () => {
    await render([A, B, c(100, 600)], { live: true });
    await scroll(980);
    const mine = at("b-1");
    await render([B, c(100, 600)], { live: true });
    expect(at("b-1")).toBe(mine);
    await render([{ id: "b", rows: [20, 300, 100] }, c(100, 600, 90)], { live: true });
    expect(at("b-1")).toBe(mine);
  });

  it("never moves a reader who scrolled up: not a token, not the turn's end, not the next turn", async () => {
    await sendC();
    await render([A, B, c(120)], { turn: 2, live: true });
    await scroll(scroller().scrollTop - 6);
    const mine = scroller().scrollTop;
    await render([A, B, c(120, 500)], { turn: 2, live: true });
    await render([A, B, c(120, 500)], { turn: 2 });
    await render([A, B, c(120, 500), { id: "d", rows: [50] }], { turn: 3, live: true });
    expect(scroller().scrollTop).toBe(mine);
    expect(api.away).toBe(true);
  });

  it("asks for the page before near the top, and not elsewhere", async () => {
    await render([A, B], { older: true });
    await scroll(400);
    expect(onTop).not.toHaveBeenCalled();
    await scroll(100);
    expect(onTop).toHaveBeenCalledTimes(1);
  });

  it("another terminal's conversation opens on its newest message", async () => {
    await sendC();
    await render([A, B, c(120, 400, 300)], { turn: 2, live: true });
    await render([], { turn: null });
    await render([A, B]);
    expect(gap()).toBe(0);
  });
});
