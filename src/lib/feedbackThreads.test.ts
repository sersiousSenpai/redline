// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
import { describe, expect, it } from "vitest";

import type { Comment, ReviewSession, Revision } from "../types";
import {
  answeredRounds,
  commentTarget,
  initials,
  isUndecidedSuggestion,
  isVoiceNote,
  noteInitials,
  noteText,
  orderFeedback,
  revisionAt,
  statusNote,
  marksElsewhere,
  markType,
  reviewGroups,
} from "./feedbackThreads";
import { reviewScope } from "./reviewScope";

const comment = (over: Partial<Comment>): Comment => ({
  id: "c-001",
  type: "feedback",
  anchorId: "A.1",
  body: "note",
  createdAt: 1,
  status: "draft",
  ...over,
});

const resolution = (v: number) => ({ body: "Done.", appearedInVersion: v, acceptedAt: null });

const revision = (versionNumber: number, comments: Comment[]): Revision => ({
  versionNumber,
  receivedAt: versionNumber,
  rawPlanMarkdown: "",
  sections: [
    {
      anchorId: "A",
      blockId: "b-a",
      level: 1,
      title: "Plan",
      bodyMarkdown: "",
      paragraphs: [],
      children: [
        { anchorId: "A.1", blockId: "b-1", level: 2, title: "Context", bodyMarkdown: "", paragraphs: [{ anchorId: "A.1.p1", blockId: "b-1p1", markdown: "One.", text: "One." }], children: [] },
        { anchorId: "A.2", blockId: "b-2", level: 2, title: "4. Releases", bodyMarkdown: "", paragraphs: [], children: [] },
      ],
    },
  ],
  comments,
  threadStart: versionNumber === 1,
  restored: false,
});

const session = (revisions: Revision[]): ReviewSession => ({
  sessionId: "s-1",
  projectPath: "/p",
  projectName: "p",
  createdAt: 1,
  revisions,
  status: "in_review",
  attachState: "idle",
});

describe("the revision shown", () => {
  const s = session([revision(1, []), revision(2, [])]);
  it("is the version asked for", () => expect(revisionAt(s, 1)?.versionNumber).toBe(1));
  it("is the latest when the version is unknown", () => expect(revisionAt(s, 9)?.versionNumber).toBe(2));
  it("is nothing without a session", () => expect(revisionAt(null, 1)).toBeNull());
});

describe("the review's piles", () => {
  const ids = (rows: { comment: { id: string }; version: number }[]) => rows.map((p) => `${p.comment.id}@v${p.version}`);
  it("waiting on you, your marks, searches, with the agent, resolved; each in the order written, each with its version", () => {
    const s = session([
      revision(1, [
        comment({ id: "folded", status: "resolved", resolution: resolution(2), createdAt: 1 }),
        comment({ id: "unsent", status: "draft", createdAt: 2 }),
      ]),
      revision(2, [
        comment({ id: "answered", type: "question", status: "resolved", resolution: resolution(2), createdAt: 2 }),
        comment({ id: "kept", status: "accepted", resolution: resolution(2), createdAt: 2 }),
        comment({ id: "suggested", type: "edit", author: "agent-x", status: "draft", edit: { original: "a", revised: "b" }, createdAt: 3 }),
        comment({ id: "mine", status: "draft", createdAt: 4 }),
        comment({ id: "again", status: "reopened", createdAt: 5 }),
        comment({ id: "sent", status: "submitted", createdAt: 6 }),
        comment({ id: "search", type: "question", status: "draft", research: { query: "q", browseId: "b-1" }, createdAt: 7 }),
      ]),
    ]);
    const g = reviewGroups(reviewScope(s, 2));
    expect([ids(g.waiting), ids(g.marks), ids(g.searches), ids(g.withAgent), ids(g.settled)]).toEqual([
      ["answered@v2", "suggested@v2"],
      ["unsent@v1", "mine@v2", "again@v2"],
      ["search@v2"],
      ["sent@v2"],
      ["kept@v2"],
    ]);
  });

  it("answers fold by the version they came with, newest first, counted as the header counts versions", () => {
    const answeredIn = (id: string, v: number) => comment({ id, status: "resolved", resolution: resolution(v) });
    const s = session([
      revision(1, [answeredIn("a", 2), answeredIn("b", 4)]),
      revision(2, [answeredIn("c", 4)]),
      // v3 is v2 presented again, so the fourth revision is the header's v3.
      { ...revision(3, []), restored: true },
      revision(4, []),
    ]);
    const rounds = answeredRounds(s, reviewScope(s, 4).answered);
    expect(rounds.map((r) => [r.version, ids(r.rows)])).toEqual([[3, ["b@v1", "c@v2"]], [2, ["a@v1"]]]);
  });

  it("an older version on screen knows how many marks ride the Send from elsewhere", () => {
    const s = session([revision(1, [comment({ id: "old" })]), revision(2, [comment({ id: "new" }), comment({ id: "again", status: "reopened" })])]);
    expect([marksElsewhere(s, 1), marksElsewhere(s, 2)]).toEqual([2, 0]);
  });

  it.each([
    [{ type: "edit" as const }, "Edit", "plan"],
    [{ type: "feedback" as const }, "Feedback", "redline"],
    [{ type: "feedback" as const, scope: "structural" as const }, "Feedback · structural", "redline"],
    [{ type: "question" as const }, "Question", "build"],
    [{ type: "question" as const, actionable: true }, "Change request", "redline"],
    [{ type: "block-move" as const }, "Block moved", "plan"],
  ])("%j reads as %s", (over, text, tone) => {
    expect(markType(comment(over))).toEqual({ text, tone });
  });
});

describe("order", () => {
  it("open threads first, then resolved; each in the order they were written", () => {
    const { open, settled } = orderFeedback([
      comment({ id: "late", anchorId: "A.2", status: "resolved", createdAt: 5 }),
      comment({ id: "done-late", anchorId: "A.1", status: "accepted", createdAt: 7 }),
      comment({ id: "done-early", anchorId: "A.2", status: "accepted", createdAt: 3 }),
      comment({ id: "early", anchorId: "A.1.p1", status: "draft", createdAt: 1 }),
      comment({ id: "withdrawn", anchorId: "Z.9", status: "withdrawn", createdAt: 1 }),
    ]);
    expect(open.map((c) => c.id)).toEqual(["early", "late"]);
    expect(settled.map((c) => c.id)).toEqual(["withdrawn", "done-early", "done-late"]);
  });

  it("labels a structural comment by its own block when it names no other", () => {
    expect(commentTarget(comment({ structural: { op: "delete", blockId: "b-x" } })).blockId).toBe("b-x");
    expect(commentTarget(comment({ blockId: "b-y", structural: { op: "delete", blockId: "b-x" } })).blockId).toBe("b-y");
  });
});

describe("status line", () => {
  it.each([
    [{ status: "resolved", resolution: resolution(2) }, "Resolved in v2", "build"],
    [{ status: "accepted", resolution: resolution(3) }, "Resolved in v3", "build"],
    [{ status: "reopened" }, "Reopened", "redline"],
    [{ status: "reopened", type: "question", actionable: true }, "Change pending", "redline"],
    [{ status: "submitted" }, "With Claude", "muted"],
    [{ status: "submitted", reopenNote: "again" }, "Follow-up with Claude", "muted"],
    [{ status: "draft" }, "Not sent yet", "muted"],
    [{ status: "withdrawn" }, "Withdrawn", "muted"],
  ] as const)("%j reads %s", (over, text, tone) => {
    expect(statusNote(comment(over as Partial<Comment>))).toEqual({ text, tone });
  });

  it("names the plan's own harness", () => {
    expect(statusNote(comment({ status: "submitted" }), "codex").text).toBe("With Codex");
  });

  it("an agent's undecided suggestion says whose it is", () => {
    const c = comment({ type: "edit", author: "agent-1", status: "draft", edit: { original: "a", revised: "b" } });
    expect(isUndecidedSuggestion(c)).toBe(true);
    expect(statusNote(c).text).toBe("Suggested by agent-1");
  });
});

describe("provenance and text", () => {
  it("a voice note is one the voice agent wrote", () => {
    expect(isVoiceNote(comment({ author: "voice" }))).toBe(true);
    expect(isVoiceNote(comment({}))).toBe(false);
    // Voice captures are never mistaken for an agent's suggested edit.
    expect(isUndecidedSuggestion(comment({ author: "voice", type: "edit", edit: { original: "a", revised: "b" } }))).toBe(false);
  });

  it("the note is the body, or the edit, or the structural change", () => {
    expect(noteText(comment({ body: "  two\n words " }))).toBe("two words");
    expect(noteText(comment({ body: "(edit)", edit: { original: "a", revised: "b" } }))).toBe('"a" → "b"');
    expect(noteText(comment({ body: "", structural: { op: "delete", blockId: "b", markdown: "Gone\nblock" } }))).toBe("Gone block");
    expect(noteText(comment({ body: "", structural: { op: "move", blockId: "b" } }))).toBe("Block move");
  });

  it.each([
    ["Imani Moore", "IM"],
    ["imani", "IM"],
    ["Ana María de la Cruz", "AC"],
    ["  ", ""],
  ])("initials of %j are %j", (name, expected) => {
    expect(initials(name)).toBe(expected);
  });

  it("a note's initials: the external reviewer, else the owner, else Me", () => {
    expect(noteInitials(comment({ reviewer: "John Doe" }), "Imani Moore")).toBe("JD");
    expect(noteInitials(comment({}), "Imani Moore")).toBe("IM");
    expect(noteInitials(comment({}))).toBe("Me");
  });
});
