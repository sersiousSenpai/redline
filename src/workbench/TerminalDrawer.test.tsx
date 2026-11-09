// SPDX-License-Identifier: Apache-2.0
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TerminalDrawer } from "./TerminalDrawer";
import { emptyWorkbench } from "./model";
import { reduce } from "./reducer";
import { createWorkbenchStore, useWorkbench } from "./store";
import { selectStageView } from "./view";
import { isResizing } from "../lib/resizeSession";

vi.mock("./TerminalLayer", () => ({ TerminalWallSlot: () => <div /> }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: Root;
const frames = new Map<number, FrameRequestCallback>();
let nextFrame = 0;
beforeEach(() => {
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  frames.clear(); nextFrame = 0;
  vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => { frames.set(++nextFrame, fn); return nextFrame; });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
});
afterEach(() => {
  act(() => root.unmount()); host.remove(); vi.unstubAllGlobals();
  expect(isResizing()).toBe(false);
});
function pointer(handle: Element, type: string, clientY: number) {
  handle.dispatchEvent(new MouseEvent(type, { bubbles: true, clientY }));
}
async function mount() {
  const store = createWorkbenchStore(reduce(emptyWorkbench(), { type: "ensureDefaults", key: "home" }), reduce);
  store.dispatch({ type: "revealTerminal", ptyId: "shell" });
  let appRenders = 0;
  function AppView() { useWorkbench(store, selectStageView); appRenders++; return null; }
  await act(async () => root.render(<><AppView /><TerminalDrawer store={store} /></>));
  const handle = host.querySelector('[role="separator"]') as HTMLElement;
  handle.setPointerCapture = vi.fn();
  const dispatch = vi.spyOn(store, "dispatch");
  return { store, handle, dispatch, appRenders: () => appRenders };
}
it("paints a burst of pointer moves once per frame and commits the workspace once on release", async () => {
  const { store, handle, dispatch, appRenders } = await mount();
  const before = store.getState();
  const section = host.querySelector("section")!;
  await act(async () => {
    pointer(handle, "pointerdown", 500);
    for (let y = 499; y >= 400; y--) pointer(handle, "pointermove", y);
  });
  expect(isResizing()).toBe(true);
  expect(dispatch).not.toHaveBeenCalled();
  expect(store.getState()).toBe(before);
  expect(frames.size).toBe(1);
  act(() => { const pending = [...frames.values()]; frames.clear(); pending.forEach(fn => fn(0)); });
  expect(section.style.height).toBe("380px");
  await act(async () => { pointer(handle, "pointermove", 380); pointer(handle, "pointerup", 380); });
  expect(dispatch).toHaveBeenCalledTimes(1);
  expect(dispatch).toHaveBeenCalledWith({ type: "drawer", height: 400 });
  expect(store.getState().drawer?.height).toBe(400);
  expect(section.style.height).toBe("400px");
  expect(frames.size).toBe(0);
  expect(isResizing()).toBe(false);
  expect(appRenders()).toBe(1);
});
it("ends a drag when pointer capture is lost, and cancels pending work when hidden", async () => {
  const { store, handle, dispatch } = await mount();
  await act(async () => { pointer(handle, "pointerdown", 500); pointer(handle, "pointermove", 470); pointer(handle, "lostpointercapture", 470); });
  expect(store.getState().drawer?.height).toBe(310);
  expect(isResizing()).toBe(false);
  dispatch.mockClear();
  await act(async () => { pointer(handle, "pointerdown", 500); pointer(handle, "pointermove", 400); });
  await act(async () => store.dispatch({ type: "drawer", open: false }));
  expect(dispatch).toHaveBeenCalledTimes(1);
  expect(store.getState().drawer?.height).toBe(310);
  expect(frames.size).toBe(0);
  expect(isResizing()).toBe(false);
});
