// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
import { describe, expect, it, vi } from "vitest";

import { stoppedRetry } from "./chat";

// LAST2 walk: the stopped strip of a plan's agent killed in review had no
// Retry, and a launch killed before its plan had no strip at all.
describe("every stopped strip has a way on", () => {
  const handlers = () => ({ onRetryBuild: vi.fn(), onResume: vi.fn(), onRetryLaunch: vi.fn() });

  it("a launch stopped before its plan types its command again, in its own terminal", () => {
    const h = handlers();
    stoppedRetry({ launch: { stopped: true }, own: false, inReview: false, building: false, terminalId: "T1", handlers: h })!();
    expect(h.onRetryLaunch).toHaveBeenCalledWith("T1");
  });

  it("a plan's agent: building resumes the build, else the conversation; in review its way back is Reattach, not a Retry", () => {
    const h = handlers();
    stoppedRetry({ launch: null, own: true, inReview: false, building: true, terminalId: "T1", handlers: h })!();
    expect(h.onRetryBuild).toHaveBeenCalledOnce();
    stoppedRetry({ launch: null, own: true, inReview: false, building: false, terminalId: "T1", handlers: h })!();
    expect(h.onResume).toHaveBeenCalledOnce();
    expect(stoppedRetry({ launch: null, own: true, inReview: true, building: false, terminalId: "T1", handlers: h })).toBeNull();
  });

  it("an agent tab that is not the session's has nothing of its own to retry", () => {
    expect(stoppedRetry({ launch: null, own: false, inReview: false, building: false, terminalId: "T1", handlers: handlers() })).toBeNull();
  });
});
