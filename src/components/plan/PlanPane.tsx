// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
//! The Plan tab's chrome (RLPanePlan): the 28px header — Contents, the
//! version and marks, the version pill while an older version is on screen,
//! the ⋯ with the plan's own actions — the notices strip, the plan body
//! (App's one editor, through its singleton slot), and the 44px footer with
//! the review's verbs. The same header, notices and footer the flow stage
//! drew, in the pane pose; the sources are App's bundles, handed in whole.
//!
//! Doc controls never hide: Contents lives here, and the floating zoom +
//! width pill stands above the footer (styles.css seats it).

import { useMemo, type ReactNode } from "react";

import { useReattachView } from "../ResumePill";

import { joinedSessionOf, type LiveSession } from "../../collab/liveSession";
import { reviewScope } from "../../lib/reviewScope";
import type { ReadinessItem } from "../../lib/readiness";
import { resolveRestoreHarness, type RestoreHarness } from "../../lib/restoreHarness";
import { latestDisplayVersion } from "../../lib/revisionVersions";
import type { ReviewSession, SessionSummary } from "../../types";
import { PlanNotices, hasNotices, type PlanNoticesProps } from "./PlanNotices";
import { PlanPanelFooter, footerTally, type PlanPanelFooterProps } from "./PlanPanelFooter";
import { PlanPanelHeader, type PlanMenuItem } from "./PlanPanelHeader";
import type { VersionPillProps } from "./VersionPill";
import "./plan.css";

/** The plan's own actions, each run on this session and the version shown. */
export interface PlanMenuActions {
  onExport: (sessionId: string, version: number) => void;
  onExportDocx: (sessionId: string, version: number) => void;
  onSaveObsidian: (sessionId: string, version: number) => void;
  onShare: () => void;
  /** Null when the workspace has live collaboration off. */
  onInvite: (() => void) | null;
  onMove: (sessionId: string) => void;
  /** The window's live session; null when the workspace has it off. */
  live?: LiveSession | null;
}

/** Getting a plan's agent waiting on it again: the same handlers for every
 *  plan pane, each naming its own plan. */
export type ReattachActions = {
  onReattach: (sessionId: string, stop?: boolean) => void;
  /** The question is answered "no", or what was in the way is fixed. */
  onClear: (sessionId: string) => void;
  onCopyCommand: (sessionId: string) => void;
  onHarness: (sessionId: string, harness: RestoreHarness) => void;
  onFix: (item: ReadinessItem) => Promise<boolean>;
};

export interface PlanPaneProps {
  sessionId: string | null;
  /** The plan's row: whether anyone is waiting on it, and why not. */
  summary: SessionSummary | null;
  reattach: ReattachActions;
  /** The loaded session: the footer's tally is read off it, and the menu
   *  acts on it. */
  session: ReviewSession | null;
  latestVersion: number | null;
  viewing: VersionPillProps | null;
  contents: { open: boolean; onToggle: (() => void) | null };
  footer: Omit<PlanPanelFooterProps, "pose" | "review" | "detached">;
  notices: Omit<PlanNoticesProps, "detached">;
  planMenu: PlanMenuActions;
  /** The plan body: App's singleton slot. */
  children: ReactNode;
  viewChips?: ReactNode;
}

export default function PlanPane(p: PlanPaneProps) {
  const { sessionId, session, latestVersion } = p;
  const review = useMemo(() => reviewScope(session, null), [session]);
  const marks = footerTally(review, p.footer.waiting).marks;
  const shownVersion = p.viewing ? p.viewing.viewing : latestVersion;
  const displayVersion = session && latestVersion !== null ? latestDisplayVersion(session.revisions, latestVersion) : latestVersion;
  // The live session, on the plan it is about: the owner's while shared, a
  // guest's while joined (who has no session of their own behind it, so these
  // are the whole menu).
  const room = p.planMenu.live;
  const owner = !!room && room.sharing !== null && room.sharing === sessionId;
  const guest = !owner && !!room?.joined && joinedSessionOf(room.joined.key) === sessionId;
  const live = room && (owner || guest) ? { handle: owner ? room.sharedRoom : room.joinedRoom, owner, onRevokePeer: room.onRevokePeer } : null;
  const liveItems: PlanMenuItem[] = !room
    ? []
    : guest
      ? [{ id: "leave-live", label: "Leave live session", detail: "The plan closes here; its owner keeps it", onPick: room.onLeave }]
      : room.sharing !== null
        ? [
            { id: "manage-live", label: "Manage live session…", detail: owner ? "Invite someone, or take an invite back" : "You are sharing another plan", onPick: room.onInvite },
            { id: "stop-live", label: "Stop sharing", detail: "Everyone else leaves the session", onPick: room.onStop },
          ]
        : [];
  const menu: PlanMenuItem[] = guest ? liveItems :
    sessionId && session && shownVersion !== null
      ? [
          ...liveItems,
          { id: "md", label: "Download as Markdown", detail: `v${shownVersion} as a .md file`, onPick: () => p.planMenu.onExport(sessionId, shownVersion) },
          { id: "docx", label: "Download as Word", detail: `v${shownVersion} as a .docx file`, onPick: () => p.planMenu.onExportDocx(sessionId, shownVersion) },
          { id: "obsidian", label: "Save to Obsidian", detail: "A note in your vault", onPick: () => p.planMenu.onSaveObsidian(sessionId, shownVersion) },
          { id: "share", label: "Share a snapshot…", detail: "Someone reviews it and sends comments back", onPick: p.planMenu.onShare },
          ...(p.planMenu.onInvite && !liveItems.length ? [{ id: "invite", label: "Invite to a live session…", detail: "Review it together, live", onPick: p.planMenu.onInvite }] : []),
          { id: "move", label: "Move to repo…", detail: "The project it belongs to", onPick: () => p.planMenu.onMove(sessionId) },
        ]
      : liveItems;
  const view = useReattachView(sessionId);
  const row = p.summary;
  const gone = row && sessionId === row.sessionId && row.attachState === "detached" && row.status === "in_review" ? row : null;
  const { reattach } = p;
  const notices: PlanNoticesProps = {
    ...p.notices,
    detached: gone && {
      reason: gone.detachReason ?? null,
      decision: resolveRestoreHarness({ backend: gone.backend, choice: view?.harness }),
      view,
      onHarness: (harness) => reattach.onHarness(gone.sessionId, harness),
      onFix: async (item) => {
        const fixed = await reattach.onFix(item);
        if (fixed) reattach.onClear(gone.sessionId);
        return fixed;
      },
      onCopyCommand: () => reattach.onCopyCommand(gone.sessionId),
    },
  };
  return (
    <section className="rl-plan-pane" aria-label="Plan" data-plan-pane>
      {p.viewChips}
      <PlanPanelHeader
        pose="pane"
        version={displayVersion}
        marks={marks}
        viewing={p.viewing}
        onToggleContents={p.contents.onToggle}
        contentsOpen={p.contents.open}
        menu={menu}
        live={live}
      />
      {hasNotices(notices) && <PlanNotices {...notices} />}
      <div className="rl-plan-pane-body">{p.children}</div>
      <PlanPanelFooter
        pose="pane"
        {...p.footer}
        review={review}
        detached={gone && { phase: view?.phase ?? null, onReattach: (stop) => reattach.onReattach(gone.sessionId, stop), onNotNow: () => reattach.onClear(gone.sessionId) }}
      />
    </section>
  );
}
