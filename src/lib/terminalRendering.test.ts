// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from "vitest";
import { recoverTerminalRendering, registerTerminalRenderer } from "./terminalRendering";

it("clears all shared atlases before repainting any terminal, coalescing wake events", async () => {
  const order: string[] = [];
  const offA = registerTerminalRenderer({ invalidate: () => order.push("clear-a"), repaint: () => order.push("paint-a") });
  const offB = registerTerminalRenderer({ invalidate: () => order.push("clear-b"), repaint: () => order.push("paint-b") });
  recoverTerminalRendering(); recoverTerminalRendering();
  await Promise.resolve();
  expect(order).toEqual(["clear-a", "clear-b", "paint-a", "paint-b"]);
  offA(); offB();
});
it("does not touch a disposed terminal when a recovery was queued", async () => {
  const invalidate = vi.fn(), repaint = vi.fn();
  const off = registerTerminalRenderer({ invalidate, repaint });
  recoverTerminalRendering(); off(); await Promise.resolve();
  expect(invalidate).not.toHaveBeenCalled(); expect(repaint).not.toHaveBeenCalled();
});
