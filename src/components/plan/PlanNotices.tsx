// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
//! What classic's plan pane says about the plan, in the flow shell: a slim
//! strip above the plan body (split and full), or at the top of the stage
//! while the plan is closed — so no notice the classic shell shows is lost
//! by switching shells, whatever the pose.
//!
//! - **Nobody is waiting on the plan** (detached): why, what stopped the last
//!   Reattach (with its fix), the harness a legacy plan was "Written in", and
//!   Copy command. The way back is the footer's one Reattach button, so there
//!   is no second one here, no terminal button, and nothing to dismiss.
//! - **Plan modified during Ask**: Claude revised when only asked.
//! - **Resolution block issue**: the revision's resolutions didn't parse or
//!   didn't match the comments sent.
//!
//! Each is ONE 28 px strip on the redlining amber (the mode tokens, so every
//! theme holds its contrast): a status mark in the one vocabulary (the amber
//! pulse when it needs you, the shared Spinner while a reattach runs), one
//! short sentence, and compact text actions at the right — the explanation
//! rides the strip's tooltip. Only why a Reattach failed may take a second
//! line: that sentence is read, never cut short.

import { ChevronDown } from "lucide-react";
import { useRef } from "react";
import "./plan.css";

import { Panel, useClickPopover } from "../popover";
import { FixControl } from "../ReadinessStrip";
import { NoticeStrip as Notice } from "./NoticeStrip";
import type { ReadinessItem } from "../../lib/readiness";
import { detachedReason, FRESH_NOTE, type HarnessDecision, type RestoreHarness } from "../../lib/restoreHarness";
import type { ReattachView } from "../../lib/autoResume";
import type { DetachReason } from "../../types";

const HARNESSES: [RestoreHarness, string][] = [
  ["claude-code", "Claude Code"],
  ["codex", "Codex"],
  ["cursor", "Cursor"],
  ["antigravity", "Antigravity"],
];

export interface PlanNoticesProps {
  /** Claude returned a revision when only asked questions. */
  askModeViolation: boolean;
  onDismissAskMode: () => void;
  /** The revision's resolution block didn't parse or match. */
  warning: { parseError: string | null; unmatchedIds: string[]; unresolvedSubmittedIds: string[] } | null;
  onDismissWarning: () => void;
  /** Nobody is waiting on the plan; null while its agent is. */
  detached: {
    reason: DetachReason | null;
    /** Which harness Reattach resumes on; a legacy plan asks. */
    decision: HarnessDecision;
    view: ReattachView | null;
    onHarness: (harness: RestoreHarness) => void;
    onFix: (item: ReadinessItem) => Promise<boolean>;
    onCopyCommand: () => void;
  } | null;
}

/** Whether there is anything to show — the stage draws no empty strip. */
export function hasNotices(p: PlanNoticesProps): boolean {
  return p.askModeViolation || !!p.warning || !!p.detached;
}

export function PlanNotices(p: PlanNoticesProps) {
  if (!hasNotices(p)) return null;
  const w = p.warning;
  return (
    <div className="rl-plan-notices" role="region" aria-label="About this plan">
      {p.detached && <Detached {...p.detached} />}
      {p.askModeViolation && (
        <Notice
          title="Plan modified during Ask"
          detail="review the diff"
          tip="You asked only questions, but it returned a revised plan anyway. This was processed as a normal revision — review the diff."
          onDismiss={p.onDismissAskMode}
        />
      )}
      {w && (
        <Notice
          title="Resolution block issue"
          detail={[
            w.parseError && `could not be parsed: ${w.parseError}`,
            w.unmatchedIds.length > 0 && `unknown comments: ${w.unmatchedIds.join(", ")}`,
            w.unresolvedSubmittedIds.length > 0 && `sent without a resolution: ${w.unresolvedSubmittedIds.join(", ")}`,
          ].filter(Boolean).join(" · ")}
          tip={[
            w.parseError && `The resolution block could not be parsed: ${w.parseError}`,
            w.unmatchedIds.length > 0 && `Resolutions for unknown comments: ${w.unmatchedIds.join(", ")}`,
            w.unresolvedSubmittedIds.length > 0 && `Sent comments without a resolution: ${w.unresolvedSubmittedIds.join(", ")}`,
          ].filter(Boolean).join("\n")}
          onDismiss={p.onDismissWarning}
        />
      )}
    </div>
  );
}

function Detached({ reason, decision, view, onHarness, onFix, onCopyCommand }: NonNullable<PlanNoticesProps["detached"]>) {
  const why = detachedReason(decision, reason);
  const running = view?.phase === "reattaching";
  const failed = view?.phase === "failed";
  return (
    <Notice
      title={failed ? "Couldn't reattach." : why}
      detail={
        failed
          ? [view.failure, view.againIn && `Trying again in ${view.againIn} seconds.`].filter(Boolean).join(" ")
          : view?.fresh
            ? FRESH_NOTE
            : null
      }
      tip={failed ? view.failure ?? undefined : `${why}. Your marks are kept, and Reattach brings the plan back as it is.`}
      mark={running ? "working" : "needs"}
      wrap={failed}
    >
      {decision.legacy && !running && (
        <span className="rl-plan-notice-group" role="radiogroup" aria-label="Written in">
          <span className="rl-plan-notice-faint">Written in</span>
          {HARNESSES.map(([value, label]) => (
            <button
              key={value}
              type="button"
              role="radio"
              className="rl-plan-notice-btn"
              aria-checked={decision.harness === value && decision.chosen}
              onClick={() => onHarness(value)}
            >
              {label}
            </button>
          ))}
        </span>
      )}
      {view?.blockers.map((item) => (
        <FixControl key={item.id} item={item} onFix={onFix} />
      ))}
      {!running && (
        <CopyCommand onCopy={onCopyCommand} title={`To reattach from a terminal of your own: copy the ${decision.label} command and paste it there.`} />
      )}
    </Notice>
  );
}

/** Copy command, in both of its places: a text action while the strip has
 *  room, and — under 480 px of strip (plan.css's container query) — the one
 *  row of a ▾ menu, so the reason always fits. */
function CopyCommand({ onCopy, title }: { onCopy: () => void; title?: string }) {
  const anchor = useRef<HTMLButtonElement>(null);
  const { open, close, toggle, panelProps } = useClickPopover(anchor, "right", "below", 220);
  return (
    <>
      <button type="button" className="rl-plan-notice-btn rl-plan-notice-wide" onClick={onCopy} title={title}>
        Copy command
      </button>
      <button
        ref={anchor}
        type="button"
        className="rl-plan-notice-x rl-plan-notice-more"
        aria-label="More ways to reattach"
        title="More ways to reattach"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={toggle}
      >
        <ChevronDown size={16} aria-hidden />
      </button>
      {open && (
        <Panel label="More ways to reattach" className="rl-plan-menu-panel" {...panelProps}>
          <div className="rl-plan-menu-list">
            <button
              type="button"
              role="menuitem"
              className="rl-plan-menu-item"
              title={title}
              onClick={() => {
                close();
                onCopy();
              }}
            >
              Copy command
            </button>
          </div>
        </Panel>
      )}
    </>
  );
}
