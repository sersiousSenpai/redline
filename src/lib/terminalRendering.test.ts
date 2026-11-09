// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { recoverTerminalRendering, registerTerminalRenderer } from "./terminalRendering";

let frames: FrameRequestCallback[];
beforeEach(() => {
  frames = [];
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback));
});
afterEach(() => { frames.splice(0).forEach(fn => fn(0)); vi.unstubAllGlobals(); });
function paint() { frames.splice(0).forEach(fn => fn(0)); }

it("clears all shared atlases before repainting any terminal, coalescing wake events", async () => {
  const order: string[] = [];
  const offA = registerTerminalRenderer({ invalidate: () => order.push("clear-a"), repaint: () => order.push("paint-a") });
  const offB = registerTerminalRenderer({ invalidate: () => order.push("clear-b"), repaint: () => order.push("paint-b") });
  recoverTerminalRendering(); recoverTerminalRendering();
  await Promise.resolve();
  recoverTerminalRendering();
  await Promise.resolve();
  expect(order).toEqual([]);
  expect(frames).toHaveLength(1);
  paint();
  expect(order).toEqual(["clear-a", "clear-b", "paint-a", "paint-b"]);
  offA(); offB();
});
it("does not touch a disposed terminal when a recovery was queued", async () => {
  const invalidate = vi.fn(), repaint = vi.fn();
  const off = registerTerminalRenderer({ invalidate, repaint });
  recoverTerminalRendering(); off(); await Promise.resolve();
  paint();
  expect(invalidate).not.toHaveBeenCalled(); expect(repaint).not.toHaveBeenCalled();
});

it("does not perpetuate recovery when invalidation or repaint asks for another recovery", () => {
  const invalidate = vi.fn(recoverTerminalRendering), repaint = vi.fn(recoverTerminalRendering);
  const off = registerTerminalRenderer({ invalidate, repaint });
  recoverTerminalRendering(); paint();
  expect(invalidate).toHaveBeenCalledTimes(1);
  expect(repaint).toHaveBeenCalledTimes(1);
  expect(frames).toHaveLength(0);
  recoverTerminalRendering(); paint();
  expect(repaint).toHaveBeenCalledTimes(2);
  off();
});
