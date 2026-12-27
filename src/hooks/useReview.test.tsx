// SPDX-License-Identifier: Apache-2.0
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { invoke, listeners } = vi.hoisted(() => ({ invoke: vi.fn(), listeners: new Map<string, (e: { payload: unknown }) => void>() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async (name: string, fn: (e: { payload: unknown }) => void) => { listeners.set(name, fn); return () => {}; } }));
import { useReview, type UseReview } from "./useReview";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
let review: UseReview;
let fingerprint = "fp-1";
let held: unknown[] = [];
let visibility: DocumentVisibilityState;

function Probe() {
  review = useReview();
  return null;
}
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const checks = () => invoke.mock.calls.filter(([cmd]) => cmd === "review_fingerprint").length;
const show = (state: DocumentVisibilityState) =>
  act(async () => {
    visibility = state;
    document.dispatchEvent(new Event("visibilitychange"));
  });

beforeEach(async () => {
  vi.useFakeTimers();
  visibility = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
  fingerprint = "fp-1";
  held = [];
  localStorage.clear();
  localStorage.setItem("redline.review.repo", JSON.stringify("/repo"));
  invoke.mockReset().mockImplementation(async (command: string) => {
    if (command === "review_diff") return [];
    if (command === "review_fingerprint") return fingerprint;
    if (command === "review_commits") return [];
    if (command === "held_reviews") return held;
    return null;
  });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root.render(<Probe />));
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("useReview's staleness poll", () => {
  it("checks every five seconds while a diff shows, and flags the diff once the tree drifts", async () => {
    const loaded = checks();
    await advance(10_000);
    expect(checks()).toBe(loaded + 2);
    expect(review.stale).toBe(false);
    fingerprint = "fp-2";
    await advance(5000);
    expect(review.stale).toBe(true);
    // Stale is terminal until a refresh: the poll stops.
    const stopped = checks();
    await advance(20_000);
    expect(checks()).toBe(stopped);
  });

  it("runs no git while the window is hidden, and checks the moment it is shown", async () => {
    await show("hidden");
    const hidden = checks();
    await advance(60_000);
    expect(checks()).toBe(hidden);
    fingerprint = "fp-2";
    await show("visible");
    expect(checks()).toBe(hidden + 1);
    expect(review.stale).toBe(true);
  });
});

describe("the reviews agents are waiting on", () => {
  const ask = (id: string) => ({ reviewId: id, repoPath: `/${id}`, source: "uncommitted", round: 1, terminalId: `t-${id}` });
  const emit = (name: string, payload: unknown) => act(async () => { listeners.get(name)!({ payload }); await Promise.resolve(); });

  it("a request is adopted; one asked from elsewhere meanwhile stays waiting, and can be gone back to", async () => {
    expect(review.holdActive).toBe(false);
    held = [ask("a")];
    await emit("review-requested", ask("a"));
    expect(review.repo).toBe("/a");
    expect(review.holdActive).toBe(true);
    held = [ask("a"), ask("b")];
    await emit("review-requested", ask("b"));
    expect(review.repo).toBe("/b");
    expect(review.held.map((h) => h.reviewId)).toEqual(["a", "b"]);
    await act(async () => review.adoptReview(review.held[0]));
    expect(review.repo).toBe("/a");
    expect(review.holdActive).toBe(true);
  });

  it("looking at another repo leaves hold mode there, and the agent still waiting", async () => {
    held = [ask("a")];
    await emit("review-requested", ask("a"));
    invoke.mockImplementationOnce(async () => ({ reviewId: "mine", repoPath: "/mine", source: "uncommitted", round: 1, createdAt: 0 }));
    await act(async () => { await review.openReview("/mine"); });
    expect(review.activeReviewId).toBe("mine");
    expect(review.holdActive).toBe(false);
    expect(review.held).toHaveLength(1);
  });

  it("an older curl letting go of a review a newer one holds does not end the hold", async () => {
    held = [ask("a")];
    await emit("review-requested", ask("a"));
    await emit("review-released", { reviewId: "a" });
    expect(review.holdActive).toBe(true);
    held = [];
    await emit("review-released", { reviewId: "a" });
    expect(review.holdActive).toBe(false);
  });
});
