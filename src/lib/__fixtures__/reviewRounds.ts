// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
//! reviewRounds.json as sessions: for each, what a Send carries (`sends`),
//! what it and an approval accept (`accepts`), and what the Discussion tab
//! does with the rest on the latest version (`folded`, `waiting`).
//!
//! The Rust side reads the same file (`review_case` in lib_tests.rs) and puts
//! `sends` and `accepts` to the store's own methods, so a list that stops
//! matching what is really sent fails on one side or the other.

import type { Comment, CommentStatus, CommentType, ReviewSession } from "../../types";
import cases from "./reviewRounds.json";

interface CaseComment {
  id: string;
  version: number;
  status: string;
  type?: string;
  author?: string;
  agentState?: string;
  actionable?: boolean;
  research?: boolean;
  answeredIn?: number;
  inPlace?: boolean;
}

function comment(c: CaseComment, createdAt: number): Comment {
  return {
    id: c.id,
    type: (c.type ?? "feedback") as CommentType,
    anchorId: "A",
    body: `note ${c.id}`,
    createdAt,
    status: c.status as CommentStatus,
    ...(c.type === "edit" ? { edit: { original: "a", revised: "b" } } : {}),
    ...(c.answeredIn
      ? { resolution: { body: "Done.", appearedInVersion: c.answeredIn, acceptedAt: c.status === "accepted" ? 1 : null, ...(c.inPlace ? { inPlace: true } : {}) } }
      : {}),
    ...(c.author ? { author: c.author } : {}),
    ...(c.agentState ? { agentState: c.agentState } : {}),
    ...(c.actionable ? { actionable: true } : {}),
    ...(c.research ? { research: { query: "q", browseId: "b-1" } } : {}),
  } as Comment;
}

export const reviewRounds = cases.map((c) => {
  const revisions = c.revisions as { version: number; threadStart?: boolean; restored?: boolean }[];
  const session: ReviewSession = {
    sessionId: "s1",
    projectPath: "/p",
    projectName: "p",
    createdAt: 1,
    status: "in_review",
    attachState: "idle",
    revisions: revisions.map((r) => ({
      versionNumber: r.version,
      receivedAt: r.version,
      rawPlanMarkdown: "# Plan",
      sections: [],
      threadStart: r.threadStart ?? false,
      restored: r.restored ?? false,
      comments: (c.comments as CaseComment[]).flatMap((x, i) => (x.version === r.version ? [comment(x, i)] : [])),
    })),
  };
  return { name: c.name, session, sends: c.sends as string[], accepts: c.accepts as string[], folded: c.folded as string[], waiting: c.waiting as string[] };
});
