// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
//! The plan panel's footer: everything classic's bottom bar did for the open
//! plan, in the one place it is about (board 4c's 64px, 5a's 60px). The
//! window footer is gone in flow; its plan actions live here and its "needs
//! you" in the top bar.
//!
//! On the left, one status line, first match wins:
//! 1. nobody is waiting on the plan (detached) — the marks it keeps, if any;
//!    the strip above the plan says why;
//! 2. the author is answering a Send — a press shows its terminal;
//! 3. the plan is approved — "Building v4 · 1 terminal" while its agent builds
//!    it, else its state (and PlanStateMenu, as classic wore it);
//! 4. the version came with answers — "Approving accepts them" — or every
//!    resolution is handled: "approve, or add another round";
//! 5. "Select text to mark it." — the hint, and the manual state menu.
//!
//! With marks to send, the hint's place carries classic's tally ("2 marks to
//! send · 1 edit · 1 question — requests a revision"), as Send's tooltip does.
//!
//! On the right, the review's two verbs — "Send marks to Claude" and
//! "🔨 Approve & build" (its ▾ keeps "build later" one click away) — or, once
//! approved, "Undo approval" and "Build ▾". While nobody is waiting on the plan
//! those give their place to one button, Reattach, which can't be dismissed:
//! nothing else could reach the agent. When the agent turns out to be working
//! it asks, there, before stopping it.
//!
//! Every handler is App's own (submitReview, approvePlan, approvePlanLater,
//! buildApproved, reopenApproved, setPlanState): this decides
//! what shows, never what happens.

import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { ChevronDown, Hammer } from "lucide-react";

import { ridesSubmit } from "../../lib/planSearch";
import { waitsOnYou, type ReviewScope } from "../../lib/reviewScope";
import type { ReattachView } from "../../lib/autoResume";
import type { Comment } from "../../types";
import type { ManualPlanState, PlanStateTarget } from "../PlanStateMenu";
import { MenuSurface } from "../ui/MenuSurface";
import { Spinner as Ring } from "../Spinner";
import { ContextHint } from "./ContextHint";
import "./plan.css";

const PlanStateMenu = lazy(() =>
  import("../PlanStateMenu").then((m) => ({ default: m.PlanStateMenu })),
);

export interface PlanFooterApproval {
  version: number;
  /** NULL is "approved · not built" — or being built by the agent that
   *  wrote it, which `building` says. */
  runState: string | null;
  /** Something is building it right now: the plan's own agent at work in
   *  its terminal after Approve & build. */
  building: boolean;
}

export interface PlanFooterBuildTarget {
  id: string;
  label: string;
  detail?: string;
}

export interface PlanPanelFooterProps {
  /** The flow stage's two poses, or the workbench's Plan tab (44px, 28px
   *  verbs). */
  pose: "split" | "full" | "pane";
  /** Who wrote the plan and answers a Send ("Claude", "Codex"). */
  author: string;
  /** What the Discussion tab lists on the latest version: what the next Send
   *  carries, and what is still open, are read off it. */
  review: ReviewScope;
  canSubmit: boolean;
  canApprove: boolean;
  waiting: boolean;
  waitingAsk: boolean;
  onSubmit: () => void;
  onApprove: () => void;
  onApproveLater: () => void;
  approval: PlanFooterApproval | null;
  buildTargets: PlanFooterBuildTarget[];
  onBuild?: (targetId: string) => void;
  onReopen?: () => void;
  planState?: PlanStateTarget;
  onSetPlanState?: (state: ManualPlanState) => void;
  onMoveProject?: () => void;
  /** Terminals working on this plan — the faint "· 1 terminal". */
  terminals: number;
  onShowTerminal?: () => void;
  /** Nobody is waiting on the plan. */
  detached?: {
    phase: ReattachView["phase"];
    /** `stop`: end the agent that is working, first. */
    onReattach: (stop?: boolean) => void;
    onNotNow: () => void;
  } | null;
}

/** What the next Send carries, classic's tally, whether everything answered
 *  has been dealt with, and how many answers an approval would accept. */
export function footerTally({ listed, answered }: ReviewScope, waiting: boolean) {
  const pending = listed.map((p) => p.comment).filter(ridesSubmit);
  const count = (type: Comment["type"]) => pending.filter((c) => c.type === type).length;
  const tally = [
    `${pending.length} mark${pending.length === 1 ? "" : "s"} to send`,
    count("edit") ? `${count("edit")} edit` : null,
    count("feedback") ? `${count("feedback")} feedback` : null,
    count("question") ? `${count("question")} question${count("question") === 1 ? "" : "s"}` : null,
  ].filter(Boolean).join(" · ");
  return {
    marks: pending.length,
    askOnly: pending.length > 0 && pending.every((c) => c.type === "question" && !c.actionable),
    tally,
    allHandled:
      pending.length === 0 &&
      !waiting &&
      !listed.some(waitsOnYou) &&
      (answered.length > 0 || listed.some(({ comment: c }) => c.status === "accepted" || c.status === "withdrawn")),
    toAccept: answered.filter(({ comment: c }) => c.status === "resolved").length,
  };
}

export function PlanPanelFooter(p: PlanPanelFooterProps) {
  return (
    <footer className="rl-plan-foot" data-pose={p.pose} data-plan-panel-footer>
      <span className="rl-plan-foot-status">
        <Status {...p} />
      </span>
      <span className="rl-plan-foot-spacer" />
      <span className="rl-plan-foot-actions" data-tour="plan-verbs">
        {p.detached ? (
          <ReattachAction author={p.author} {...p.detached} />
        ) : p.approval ? (
          <ApprovedActions {...p} approval={p.approval} />
        ) : (
          <ReviewActions {...p} />
        )}
      </span>
    </footer>
  );
}

function Spinner({ tone }: { tone: "plan" | "build" }) {
  return <Ring size={12} className="rl-stage-spin" tone={tone} />;
}

function Status(p: PlanPanelFooterProps) {
  if (p.detached) {
    // Asking, the question has the line to itself.
    const { marks } = footerTally(p.review, false);
    return p.detached.phase !== "asking" && marks > 0 ? (
      <span className="rl-plan-foot-line">{marks} mark{marks === 1 ? "" : "s"} kept</span>
    ) : null;
  }
  if (p.waiting) {
    const text = p.waitingAsk ? `${p.author} is answering your questions…` : `${p.author} is revising the plan…`;
    return (
      <span className="rl-plan-foot-line" role="status">
        <Spinner tone="plan" />
        {p.onShowTerminal ? (
          <button type="button" className="rl-plan-foot-terminals" onClick={p.onShowTerminal} title="Watch it in the terminal">
            {text}
          </button>
        ) : (
          text
        )}
      </span>
    );
  }
  if (p.approval) {
    const a = p.approval;
    const text = a.building
      ? `Building v${a.version}`
      : `Approved v${a.version} · ${a.runState === null ? "not built" : a.runState.replace(/_/g, " ")}`;
    const line = (
      <>
        {a.building && <Spinner tone="build" />}
        {text}
      </>
    );
    return (
      <span className="rl-plan-foot-line">
        {p.planState && p.onSetPlanState ? (
          <Suspense fallback={line}>
            <PlanStateMenu session={p.planState} onState={p.onSetPlanState} onMove={p.onMoveProject}>
              <span className="rl-plan-foot-line">{line}</span>
            </PlanStateMenu>
          </Suspense>
        ) : (
          line
        )}
        {a.building && p.terminals > 0 && (
          <button type="button" className="rl-plan-foot-faint rl-plan-foot-terminals" onClick={p.onShowTerminal} disabled={!p.onShowTerminal} title="Show the terminal">
            · {p.terminals} terminal{p.terminals === 1 ? "" : "s"}
          </button>
        )}
      </span>
    );
  }
  const { allHandled, marks, askOnly, tally, toAccept } = footerTally(p.review, p.waiting);
  return (
    <span className="rl-plan-foot-line">
      <ContextHint>
        {marks > 0
          ? `${tally} — ${askOnly ? "asks questions only" : "requests a revision"}`
          : allHandled
            ? toAccept > 0
              ? `${p.author} answered ${toAccept} comment${toAccept === 1 ? "" : "s"}. Approving accepts ${toAccept === 1 ? "it" : "them"}.`
              : "All resolutions handled — approve, or add another round of marks."
            : "Select text to mark it."}
      </ContextHint>
      {p.planState && !p.planState.held && p.onSetPlanState && (
        <Suspense fallback={null}>
          <span className="rl-plan-foot-state">
            <PlanStateMenu session={p.planState} onState={p.onSetPlanState} onMove={p.onMoveProject} />
          </span>
        </Suspense>
      )}
    </span>
  );
}

/** The one button of a plan nobody is waiting on, in the place of Send and
 *  Approve. */
function ReattachAction({ author, phase, onReattach, onNotNow }: NonNullable<PlanPanelFooterProps["detached"]> & { author: string }) {
  if (phase === "asking")
    return (
      <span className="rl-plan-foot-confirm" role="group" aria-label="Confirm reattach">
        <span role="status">{author} is working. Stop it and reattach?</span>
        <button type="button" className="rl-plan-btn rl-plan-btn--primary" onClick={() => onReattach(true)}>
          Stop and reattach
        </button>
        <button type="button" className="rl-plan-btn rl-plan-btn--quiet" onClick={onNotNow}>
          Cancel
        </button>
      </span>
    );
  const running = phase === "reattaching";
  return (
    <button
      type="button"
      className="rl-plan-btn rl-plan-btn--primary"
      onClick={() => onReattach()}
      disabled={running}
      aria-live="polite"
      title={running ? `The plan comes back when ${author} answers` : `Get ${author} waiting on this plan again, with your marks as they are`}
    >
      {running && <Spinner tone="plan" />}
      {running ? "Reattaching…" : "Reattach"}
    </button>
  );
}

function ReviewActions(p: PlanPanelFooterProps) {
  const { marks, askOnly, tally } = footerTally(p.review, p.waiting);
  const caption = marks === 0 ? "Mark something in the plan first" : `${tally} — ${askOnly ? "asks questions only" : "requests a revision"}`;
  return (
    <>
      <button
        type="button"
        className="rl-plan-btn"
        onClick={p.onSubmit}
        disabled={!p.canSubmit || p.waiting}
        title={caption}
      >
        Send marks to {p.author}
      </button>
      <SplitAction
        label={
          <>
            <Hammer aria-hidden size={13} strokeWidth={2} />
            Approve &amp; build
          </>
        }
        title={`Approve, and ${p.author} builds it now`}
        disabled={!p.canApprove || p.waiting}
        onPrimary={p.onApprove}
        menuLabel="More approve options"
        items={[
          { id: "later", label: "Approve, build later", detail: "the agent stands down; build from here when ready" },
        ]}
        onItem={() => p.onApproveLater()}
      />
    </>
  );
}

function ApprovedActions(p: PlanPanelFooterProps & { approval: PlanFooterApproval }) {
  const [confirming, setConfirming] = useState(false);
  const built = p.approval.runState !== null;
  return (
    <>
      {p.onReopen && (confirming ? (
        <span className="rl-plan-foot-confirm" role="group" aria-label="Confirm undo">
          <span className="rl-plan-foot-faint">The agent may already have made changes.</span>
          <button type="button" className="rl-plan-btn" onClick={() => { setConfirming(false); p.onReopen?.(); }}>Undo anyway</button>
          <button type="button" className="rl-plan-btn rl-plan-btn--quiet" onClick={() => setConfirming(false)}>Cancel</button>
        </span>
      ) : (
        <button
          type="button"
          className="rl-plan-btn"
          onClick={() => (built ? setConfirming(true) : p.onReopen?.())}
          title="Take the approval back and bring the plan into review, with its comments"
        >
          Undo approval
        </button>
      ))}
      {!built && p.buildTargets.length > 0 && p.onBuild && (
        <SplitAction
          label={
            <>
              <Hammer aria-hidden size={13} strokeWidth={2} />
              Build
            </>
          }
          title={`Build ${p.buildTargets[0].label}`}
          onPrimary={() => p.onBuild?.(p.buildTargets[0].id)}
          menuLabel="Build with"
          items={p.buildTargets}
          onItem={(id) => p.onBuild?.(id)}
        />
      )}
    </>
  );
}

/** The filled primary with a ▾ beside it that opens upward — the footer
 *  sits on the panel's bottom edge, so the menu grows into the plan. */
function SplitAction({
  label,
  title,
  disabled = false,
  onPrimary,
  menuLabel,
  items,
  onItem,
}: {
  label: React.ReactNode;
  title?: string;
  disabled?: boolean;
  onPrimary: () => void;
  menuLabel: string;
  items: PlanFooterBuildTarget[];
  onItem: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);
  return (
    <span ref={wrap} className="rl-plan-split" data-disabled={disabled || undefined}>
      <button type="button" className="rl-plan-btn rl-plan-btn--primary" onClick={onPrimary} disabled={disabled} title={title}>
        {label}
      </button>
      {items.length > 0 && (
        <button
          type="button"
          className="rl-plan-btn rl-plan-btn--primary rl-plan-split-more"
          aria-label={menuLabel}
          aria-haspopup="menu"
          aria-expanded={open}
          disabled={disabled}
          onClick={() => setOpen((o) => !o)}
        >
          <ChevronDown aria-hidden size={13} strokeWidth={2} />
        </button>
      )}
      {open && (
        <MenuSurface ariaLabel={menuLabel} className="rl-plan-split-menu">
          {items.map((item) => (
            <button
              key={item.id}
              type="button"
              role="menuitem"
              className="rl-plan-split-item"
              onClick={() => {
                setOpen(false);
                onItem(item.id);
              }}
            >
              {item.label}
              {item.detail && <span className="rl-plan-split-detail">{item.detail}</span>}
            </button>
          ))}
        </MenuSurface>
      )}
    </span>
  );
}

export default PlanPanelFooter;
