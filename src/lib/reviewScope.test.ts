// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
//
// The list against what is really sent and accepted: reviewRounds.json's
// `sends` and `accepts` are also what lib_tests.rs holds the store's
// `drafts_and_reopens_for_payload` and `accept_all_answered` to.
import { describe, expect, it } from "vitest";

import { footerTally } from "../components/plan/PlanPanelFooter";
import { reviewRounds } from "./__fixtures__/reviewRounds";
import { ridesSubmit } from "./planSearch";
import { reviewScope, waitsOnYou, type Placed } from "./reviewScope";

const ids = (rows: readonly Placed[]) => rows.map((p) => p.comment.id).sort();
const sorted = (rows: readonly string[]) => [...rows].sort();

describe.each(reviewRounds)("$name", ({ session, sends, accepts, folded, waiting }) => {
  const { listed, answered } = reviewScope(session, null);

  it("lists every mark the next Send carries, and counts no other as riding it", () => {
    expect(ids(listed.filter((p) => ridesSubmit(p.comment)))).toEqual(sorted(sends));
    expect(answered.filter((p) => ridesSubmit(p.comment))).toEqual([]);
    expect(footerTally({ listed, answered }, false).marks).toBe(sends.length);
  });

  it("shows, listed or folded, every answer a Send or an approval accepts, and no other", () => {
    expect(ids([...listed, ...answered].filter((p) => p.comment.status === "resolved"))).toEqual(sorted(accepts));
  });

  it("folds the answers the version came with; an unread one stays out", () => {
    expect(ids(answered)).toEqual(sorted(folded));
    expect(ids(listed.filter(waitsOnYou))).toEqual(sorted(waiting));
  });

  it("nothing still open is out of sight", () => {
    const all = session.revisions.flatMap((r) => r.comments);
    const shown = new Set(ids([...listed, ...answered]));
    expect(all.filter((c) => ["draft", "submitted", "reopened"].includes(c.status) && !shown.has(c.id))).toEqual([]);
  });

  it("an older version lists its own comments, all of them, and folds nothing", () => {
    for (const r of session.revisions.slice(0, -1)) {
      const older = reviewScope(session, r.versionNumber);
      expect(ids(older.listed)).toEqual(sorted(r.comments.map((c) => c.id)));
      expect(older.answered).toEqual([]);
    }
  });
});

it("a version the session doesn't have is the latest, and no session lists nothing", () => {
  const { session } = reviewRounds[0];
  expect(reviewScope(session, 99)).toEqual(reviewScope(session, 2));
  expect(reviewScope(null, null)).toEqual({ listed: [], answered: [] });
});
