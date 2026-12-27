import { beforeEach, expect, it, vi } from "vitest";
import { memoryTrouble, readMemoryStatus, relativeTime, type MemoryStatus } from "./memoryStatus";
const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
// A block, not an arrow's value: a hook that returns a function has it run as
// its teardown, and `mockReset` returns the mock itself.
beforeEach(() => {
  invoke.mockReset();
});

it("shares one read between callers that arrive while it is out", async () => {
  let resolve: (v: unknown) => void = () => {};
  invoke.mockImplementation(() => new Promise((r) => (resolve = r)));
  const chip = readMemoryStatus<{ itemCount: number }>();
  const surface = readMemoryStatus<{ itemCount: number }>();
  resolve({ itemCount: 7 });
  expect(await chip).toEqual({ itemCount: 7 });
  expect(await surface).toBe(await chip);
  expect(invoke.mock.calls).toEqual([["memory_status"]]);
});

it("reads afresh once the last read landed, failed reads included", async () => {
  invoke.mockImplementationOnce(async () => {
    throw new Error("busy");
  });
  let failed = "";
  try {
    await readMemoryStatus();
  } catch (e) {
    failed = (e as Error).message;
  }
  expect(failed).toBe("busy");
  invoke.mockImplementationOnce(async () => ({ itemCount: 1 }));
  expect(await readMemoryStatus()).toEqual({ itemCount: 1 });
  expect(invoke).toHaveBeenCalledTimes(2);
});

const NOW = 1_000_000_000_000;

it("relativeTime reads coarse buckets, and a future or missing time", () => {
  expect(relativeTime(null, NOW)).toBe("not yet");
  expect(relativeTime(NOW - 5_000, NOW)).toBe("just now");
  expect(relativeTime(NOW - 5 * 60_000, NOW)).toBe("5m ago");
  expect(relativeTime(NOW - 3 * 3600_000, NOW)).toBe("3h ago");
  expect(relativeTime(NOW - 2 * 86_400_000, NOW)).toBe("2d ago");
  expect(relativeTime(NOW + 10_000, NOW)).toBe("just now");
});

it("memoryTrouble names the event either check failed on, and is silent once both pass", () => {
  const good = { chainOk: true, chainFirstBadSeq: null, deepCheck: { ok: true, checked: 9, firstBadSeq: null, at: NOW } } as unknown as MemoryStatus;
  expect(memoryTrouble(null, NOW)).toBeNull();
  expect(memoryTrouble(good, NOW)).toBeNull();
  // Before the first full walk there is nothing to report.
  expect(memoryTrouble({ ...good, deepCheck: null }, NOW)).toBeNull();
  expect(memoryTrouble({ ...good, chainOk: false, chainFirstBadSeq: 1204 }, NOW)).toMatch(/^Event 1.204 doesn’t match its recorded hash/);
  // The live check alone would call this one fine.
  const deep = memoryTrouble({ ...good, deepCheck: { ok: false, checked: 11, firstBadSeq: 12, at: NOW - 3 * 3600_000 } }, NOW)!;
  expect(deep).toContain("Event 12 ");
  expect(deep).toContain("Found by the full check, 3h ago.");
});
