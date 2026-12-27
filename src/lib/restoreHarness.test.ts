// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
import { describe, expect, it } from "vitest";
import {
  detachedReason,
  detachedPillTitle,
  harnessLabel,
  resolveRestoreHarness,
  restoreCopiedNote,
  type RestorePrep,
} from "./restoreHarness";

const prep = (over: Partial<RestorePrep> = {}): RestorePrep => ({
  cwd: "/Users/me/redline",
  history: "available",
  relocated: false,
  primed: false,
  ...over,
});

describe("resolveRestoreHarness", () => {
  it("takes the stored provenance as the answer", () => {
    // It came from the hook payload of the session that actually wrote the
    // plan. That is the only witness there is.
    const codex = resolveRestoreHarness({ backend: "codex" });
    expect(codex.harness).toBe("codex");
    expect(codex.legacy).toBe(false);
    expect(codex.label).toBe("Codex");

    const claude = resolveRestoreHarness({ backend: "claude-code" });
    expect(claude.harness).toBe("claude-code");
    expect(claude.legacy).toBe(false);
    expect(claude.label).toBe("Claude Code");
  });

  it("never lets a reviewer's pick override stored provenance", () => {
    // There is nothing to override: the conversation exists in exactly one
    // harness's store. Honouring the pick here is how a known-Codex thread id
    // reaches `claude --resume`.
    expect(
      resolveRestoreHarness({ backend: "codex", choice: "claude-code" }).harness,
    ).toBe("codex");
    expect(
      resolveRestoreHarness({ backend: "claude-code", choice: "codex" }).harness,
    ).toBe("claude-code");
  });

  it("treats an unknown stored backend as Claude, not as legacy", () => {
    // Something was recorded, so there is nothing to ask about — and Claude is
    // the behaviour every row had before there was anything else to be.
    const d = resolveRestoreHarness({ backend: "gemini" });
    expect(d.harness).toBe("claude-code");
    expect(d.legacy).toBe(false);
  });

  it("asks on a legacy row, and runs Claude until it is answered", () => {
    const unasked = resolveRestoreHarness({ backend: null });
    expect(unasked.legacy).toBe(true);
    expect(unasked.chosen).toBe(false);
    expect(unasked.harness).toBe("claude-code");

    // Blank and whitespace-only are the same nothing.
    expect(resolveRestoreHarness({ backend: "" }).legacy).toBe(true);
    expect(resolveRestoreHarness({ backend: "   " }).legacy).toBe(true);
    expect(resolveRestoreHarness({}).legacy).toBe(true);
  });

  it("honours the pick once a legacy row's reviewer makes one", () => {
    const picked = resolveRestoreHarness({ backend: null, choice: "codex" });
    expect(picked.harness).toBe("codex");
    expect(picked.chosen).toBe(true);
    // Still legacy — nothing was stored, so the banner keeps offering the
    // choice rather than pretending Redline knows.
    expect(picked.legacy).toBe(true);
    expect(picked.label).toBe("Codex");
  });

  it("never infers a harness from the session id's shape", () => {
    // Current Codex issues UUID session ids, indistinguishable from Claude's.
    // The decision takes no id at all — this pins that it cannot start to.
    const uuid = "57b38664-9fa4-4b71-a5a2-fe88f70ac1b9";
    expect(resolveRestoreHarness({ backend: null }).harness).toBe(
      resolveRestoreHarness({ backend: null }).harness,
    );
    // The input type has no id field; passing one changes nothing.
    expect(
      resolveRestoreHarness({ backend: null, ...({ sessionId: uuid } as object) })
        .harness,
    ).toBe("claude-code");
  });
});

describe("Copy command's note", () => {
  const claude = resolveRestoreHarness({ backend: "claude-code" });

  it("names the harness the command actually runs", () => {
    expect(restoreCopiedNote(resolveRestoreHarness({ backend: "codex" }), prep()).message).toContain("Codex command copied");
    expect(restoreCopiedNote(claude, prep()).message).toContain("Claude Code command copied");
  });

  it("says a conversation is gone only when Claude really has nothing to resume", () => {
    expect(restoreCopiedNote(claude, prep({ history: "missing" })).message).toContain("no longer saved");
    // `unchecked`: nobody looked, so nothing is claimed.
    const codex = restoreCopiedNote(resolveRestoreHarness({ backend: "codex" }), prep({ history: "unchecked" })).message;
    expect(codex).not.toContain("no longer saved");
    expect(codex).not.toContain("Claude");
  });

  it("warns while a CLI still has the conversation open", () => {
    expect(restoreCopiedNote(claude, prep(), true).message).toContain("quit it there before you paste");
  });
});

describe("why nobody is waiting", () => {
  it("names the harness that actually left", () => {
    // A Codex reviewer told that Claude left is being pointed at a process
    // they never started.
    expect(detachedReason(resolveRestoreHarness({ backend: "codex" }), "lost")).toBe("Codex stopped waiting");
    expect(detachedReason(resolveRestoreHarness({ backend: "claude-code" }), null)).toBe("Claude stopped waiting");
  });

  it("claims neither harness on an unanswered legacy row, and names it once picked", () => {
    expect(detachedReason(resolveRestoreHarness({ backend: null }), "lost")).toBe("Its agent stopped waiting");
    expect(detachedReason(resolveRestoreHarness({ backend: null, choice: "codex" }), "lost")).toBe("Codex stopped waiting");
  });

  it("each reason in its own words", () => {
    const claude = resolveRestoreHarness({ backend: "claude-code" });
    expect(detachedReason(claude, "expired")).toBe("The wait for your review ran out");
    expect(detachedReason(claude, "restarted")).toBe("Redline restarted, so Claude stopped waiting");
    expect(detachedReason(claude, "undone")).toBe("You undid the approval");
    expect(detachedReason(claude, "archived")).toBe("You archived this plan, so Claude stopped waiting");
  });

  it("the sidebar pill says the same, and where the way back is", () => {
    expect(detachedPillTitle("codex")).toBe("Codex stopped waiting. Open the plan and press Reattach.");
    expect(detachedPillTitle("claude-code", "expired")).toBe("The wait for your review ran out. Open the plan and press Reattach.");
    expect(detachedPillTitle(null)).toContain("Its agent");
  });

  it("labels both harnesses the way the reviewer would say them", () => {
    expect(harnessLabel("codex")).toBe("Codex");
    expect(harnessLabel("claude-code")).toBe("Claude Code");
  });
});
