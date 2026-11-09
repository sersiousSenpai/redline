// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
import { feedbackDraftKey, useFeedbackDraft } from "../hooks/useFeedbackDraft";
import { researchStatus } from "../lib/planSearch";
import { memo, useEffect, useRef, useState } from "react";
import type { Comment, CommentStatus, UpdateCommentRequest } from "../types";
import { buildDraftCommentUpdate } from "../lib/draftCommentUpdate";
import { compactEditPreview } from "../editor/wordDiff";
import { AnchorPill } from "./AnchorPill";
import { AttachmentChips } from "./AttachmentChips";
import { CommentThread } from "./CommentThread";
import { MarkdownView } from "./MarkdownView";

interface CommentCardProps {
  comment: Comment;
  /** The review session id — passed through to the comment's fork thread. */
  sessionId: string;
  /** Which harness authored the plan (`sessions.backend`). Passed straight
   *  through to the discussion thread, which forks that same conversation and
   *  names its agent accordingly. */
  backend?: string | null;
  /** True when this card is the currently focused one (driven by the in-doc
   *  highlight click bridge or a direct click on the card). Surfaces a
   *  focused outline. */
  focused?: boolean;
  /** True once, when a voice-authored comment was just created: force the card
   *  open and expand its discussion sidecar so the reviewer sees it. */
  autoOpen?: boolean;
  /** Called after `autoOpen` has been honored, so the parent can clear it and
   *  stop fighting a later manual collapse. */
  onAutoOpenConsumed?: () => void;
  /** True once, right after the composer's Send: open the card and start the
   *  discussion with the comment as its first message. */
  autoDiscuss?: boolean;
  /** Called once the discussion has been started, so the parent clears it. */
  onAutoDiscussConsumed?: () => void;
  /** A research comment's "View result →": open its browser tab + chat. */
  onViewResearch?: (comment: Comment) => void;
  /** Click anywhere on the card to mirror focus over to the editor's
   *  matching highlight or block. Behaves as a toggle in the parent. Always
   *  active — PlanEditor's focus effect falls back to scrolling the comment's
   *  block when no in-doc highlight exists (orphaned blockId, non-selection
   *  comment types). */
  onSelect?: (id: string) => void;
  onDelete: (id: string) => void;
  /** Edit a still-draft comment's text before it rides a Submit. Only the
   *  body (and, for edit-kind, the revised text) can change — the anchor
   *  (selection/blockId) is fixed by the original selection. Resolving false
   *  means the update did not land. */
  onUpdate?: (id: string, update: UpdateCommentRequest) => void | Promise<boolean>;
  onAccept: (id: string) => void;
  /** M4: accept a still-draft agent suggestion in place — the editor settles
   *  the marks, the backend records agentState. Reject reuses onDelete. */
  onAcceptSuggestion?: (comment: Comment) => void;
  /** Reopen this resolution, optionally attaching a follow-up note that rides
   *  back to Claude (as continuity) on the next Submit. */
  onReopen: (id: string, note?: string) => unknown;
  /** Promote a question into a plan-driving directive — the reviewer resolved
   *  their question into a decision Claude must apply. */
  onPromote: (id: string, directive: string) => unknown;
  /** True while a submit_review / approve_plan invoke is mid-flight. The only
   *  state that should disable Accept/Reopen — outside of this brief window,
   *  including the entire "Claude is revising" wait, resolution is always
   *  available. */
  submitInFlight?: boolean;
  /** The anchor's human label (lib/anchorDisplay), shown in place of the
   *  positional id in the flow shell. Absent: the id, as before. */
  anchorLabel?: string;
}

const TYPE_COLORS: Record<Comment["type"], string> = {
  edit: "var(--color-info)",
  feedback: "var(--color-warning)",
  question: "var(--color-success)",
  "block-insert": "var(--color-success)",
  "block-delete": "var(--color-ink-muted)",
  "block-move": "var(--color-info)",
};

const TYPE_LABELS: Record<Comment["type"], string> = {
  edit: "Edit",
  feedback: "Feedback",
  question: "Question",
  "block-insert": "Block inserted",
  "block-delete": "Block deleted",
  "block-move": "Block moved",
};

const STATUS_LABELS: Record<CommentStatus, string> = {
  draft: "draft",
  submitted: "submitted",
  resolved: "resolved",
  accepted: "accepted",
  reopened: "reopened",
  withdrawn: "withdrawn",
};

const STATUS_COLORS: Record<CommentStatus, string> = {
  draft: "var(--color-ink-muted)",
  submitted: "var(--color-warning)",
  resolved: "var(--color-info)",
  accepted: "var(--color-success)",
  reopened: "var(--color-warning)",
  withdrawn: "var(--color-ink-muted)",
};

// Memoized: with the callbacks above kept identity-stable by App and the
// markdown bodies memoized inside MarkdownView, an unrelated App re-render (a
// focus flip on another card, a divider drag, a zoom change) no longer re-renders
// this card or its discussion thread. Only a change to *this* comment, its
// focus, or the in-flight flag re-renders it.
export const CommentCard = memo(function CommentCard({
  comment,
  sessionId,
  backend = null,
  focused = false,
  autoOpen = false,
  onAutoOpenConsumed,
  autoDiscuss = false,
  onAutoDiscussConsumed,
  onViewResearch,
  onSelect,
  onDelete,
  onUpdate,
  onAccept,
  onAcceptSuggestion,
  onReopen,
  onPromote,
  submitInFlight = false,
  anchorLabel,
}: CommentCardProps) {
  // M4: an agent-authored suggestion. While draft + undecided it shows
  // Accept/Reject; once accepted in place it carries the settled chip (the
  // comment stays draft and rides the next submit as a normal edit).
  const agentUndecided =
    !!comment.author &&
    comment.type === "edit" &&
    comment.status === "draft" &&
    !comment.agentState;
  // A promoted question reads as a change request: relabel + recolor so it's
  // visibly a plan driver, not an answer-only question.
  const isPromoted = comment.type === "question" && !!comment.actionable;
  const color = isPromoted ? "var(--color-warning)" : TYPE_COLORS[comment.type];
  const typeLabel = isPromoted ? "Change request" : TYPE_LABELS[comment.type];
  // A point-anchored sticky-note from the HTML redline surface: a feedback
  // comment whose selection is a zero-width caret point. Demarcated in the pane
  // so it reads as a pinned note rather than a span-anchored feedback.
  const isPinnedNote =
    comment.type === "feedback" &&
    !!comment.selection &&
    comment.selection.charEnd === comment.selection.charStart;
  const canDelete = comment.status === "draft";
  // Session-local collapse state — gives the reviewer an escape hatch when a
  // huge pasted body or a long discussion thread overruns the pane. Accepted
  // cards start collapsed (the reviewer is done with them — keep the pane
  // focused on what's still open); everything else starts expanded so nothing
  // is hidden by surprise.
  const [hasDiscussion, setHasDiscussion] = useState(false);
  const [collapsed, setCollapsed] = useState(comment.status === "accepted");
  // Auto-collapse the moment a resolution is accepted. Guarded on the status
  // *transition* into "accepted" so a reviewer who manually re-expands an
  // accepted card isn't fought on the next revision reload (status stays
  // "accepted", so the effect never re-fires).
  const prevStatusRef = useRef(comment.status);
  useEffect(() => {
    if (prevStatusRef.current !== "accepted" && comment.status === "accepted") {
      setCollapsed(true);
    }
    prevStatusRef.current = comment.status;
  }, [comment.status]);

  // A just-captured voice comment: make sure the card is open so its discussion
  // sidecar (which only mounts when expanded) can auto-expand below.
  useEffect(() => {
    if (autoOpen || autoDiscuss) setCollapsed(false);
  }, [autoOpen, autoDiscuss]);

  // Inline edit of a still-draft, user-authored comment — fix a typo or
  // sharpen the wording before it rides a Submit. Agent suggestions keep
  // Accept/Reject instead (gated on `!comment.author`). Body is always
  // editable; for edit-kind the revised text too, while the original stays
  // read-only — it anchors the selection and must not change.
  const canEditDraft =
    !!onUpdate && comment.status === "draft" && !comment.author;
  const draftKey = feedbackDraftKey("comment", sessionId, comment.id);
  const [editOpen, setEditOpen] = useFeedbackDraft(`${draftKey}.editOpen`, false);
  const [bodyDraft, setBodyDraft, clearBodyDraft] = useFeedbackDraft(`${draftKey}.body`, comment.body === "(edit)" ? "" : comment.body);
  const [revisedDraft, setRevisedDraft, clearRevisedDraft] = useFeedbackDraft(`${draftKey}.revised`, comment.edit?.revised ?? "");
  // The text just saved here, shown until the `comment` prop catches up: the
  // comments-changed reload lands a beat after Save, and the old text used to
  // flash back in between. Any change to the prop's text clears it (by value —
  // every reload hands over a fresh `edit` object), and so does a failed save.
  const [pendingEdit, setPendingEdit] = useState<UpdateCommentRequest | null>(null);
  useEffect(() => {
    setPendingEdit(null);
  }, [comment.body, comment.edit?.original, comment.edit?.revised]);
  const body = pendingEdit?.body ?? comment.body;
  const edit = pendingEdit?.edit ?? comment.edit;
  const openEdit = () => {
    setCollapsed(false);
    setEditOpen(true);
  };
  const confirmEdit = () => {
    const update = buildDraftCommentUpdate(
      { ...comment, body, edit },
      bodyDraft,
      comment.edit ? revisedDraft : undefined,
    );
    setPendingEdit(update);
    setEditOpen(false);
    void Promise.resolve(onUpdate?.(comment.id, update)).then((landed) => {
      if (landed === false) setPendingEdit(null);
      else { clearBodyDraft(); clearRevisedDraft(); }
    }).catch(err => { setPendingEdit(null); console.error("failed to edit feedback", err); });
  };
  // Edit-kind: the revised text is the payload, the note is optional.
  // Everything else: the body is the payload.
  const editSaveDisabled = comment.edit
    ? !revisedDraft.trim()
    : !bodyDraft.trim();

  // Inline "reopen with a follow-up note" composer. Seeded from any pending
  // note so reopening an already-reopened card edits the same note.
  const [reopenOpen, setReopenOpen] = useFeedbackDraft(`${draftKey}.reopenOpen`, false);
  const [noteDraft, setNoteDraft, clearNoteDraft] = useFeedbackDraft(`${draftKey}.noteDraft`, comment.reopenNote ?? "");
  // Collapsed-by-default trail of earlier reopen rounds.
  const [historyOpen, setHistoryOpen] = useState(false);
  const openReopen = () => {
    setCollapsed(false);
    setReopenOpen(true);
  };
  const confirmReopen = async () => {
    try {
      if (await onReopen(comment.id, noteDraft.trim() || undefined) === false) return;
      clearNoteDraft(); setReopenOpen(false);
    } catch (err) { console.error("failed to reopen feedback", err); }
  };

  // "Make this a change" — promote a question into a directive. Seeded from any
  // pending note (e.g. a decision escalated from the Discuss thread) so the
  // reviewer just confirms. Unlike a reopen note, the directive is required.
  const [promoteOpen, setPromoteOpen] = useFeedbackDraft(`${draftKey}.promoteOpen`, false);
  const [directiveDraft, setDirectiveDraft, clearDirectiveDraft] = useFeedbackDraft(`${draftKey}.directiveDraft`, comment.reopenNote ?? "");
  const openPromote = () => {
    setCollapsed(false);
    setPromoteOpen(true);
  };
  const confirmPromote = async () => {
    const directive = directiveDraft.trim();
    if (!directive) return;
    try {
      if (await onPromote(comment.id, directive) === false) return;
      clearDirectiveDraft(); setPromoteOpen(false);
    } catch (err) { console.error("failed to promote feedback", err); }
  };
  useEffect(() => {
    if (editOpen || reopenOpen || promoteOpen) setCollapsed(false);
  }, [editOpen, reopenOpen, promoteOpen]);
  // Edit comments default to a compact one-line word-diff; the full
  // before/after is one click away. Keeps a flurry of small edits from
  // flooding the pane.
  const [showFullEdit, setShowFullEdit] = useState(false);
  const bodyPreview = (() => {
    const text = (body ?? "").replace(/\s+/g, " ").trim();
    if (text && text !== "(edit)") return text.slice(0, 90);
    if (edit) {
      return `"${edit.original}" → "${edit.revised}"`.slice(0, 90);
    }
    return "";
  })();
  // A reopened follow-up rides back to Claude on Submit, which flips the comment
  // reopened→submitted — but the note is preserved. Keep showing it (pulsing)
  // through that wait so the continuation never vanishes the instant the
  // reviewer hits Continue Revising, and so there's a visible "awaiting Claude"
  // cue per item.
  const pendingReopen =
    comment.status === "submitted" && !!comment.reopenNote;
  const reopenedView = comment.status === "reopened" || pendingReopen;
  const latestHistory =
    comment.reopenHistory && comment.reopenHistory.length > 0
      ? comment.reopenHistory[comment.reopenHistory.length - 1]
      : null;
  const historyPreview = latestHistory
    ? (latestHistory.reopenNote || latestHistory.resolutionBody || "")
        .replace(/\s+/g, " ")
        .trim()
    : "";

  return (
    <div
      data-comment-id={comment.id}
      className="rl-comment-card rounded-md border p-3"
      onClick={onSelect ? () => onSelect(comment.id) : undefined}
      style={{
        borderColor: focused ? color : "var(--color-rule)",
        background: "var(--color-bg-elevated)",
        // Mirror the prominence of `.rl-comment-highlight--focused`: a 2px
        // accent ring on the type-color so both sides of the bridge feel like
        // one motion.
        boxShadow: focused ? `inset 0 0 0 2px ${color}` : undefined,
        cursor: onSelect ? "pointer" : undefined,
        transition: "border-color 120ms ease, box-shadow 120ms ease",
      }}
    >
      <div className="flex items-center justify-between mb-2 gap-2">
        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            aria-label={collapsed ? "Expand comment" : "Collapse comment"}
            title={collapsed ? "Expand comment" : "Collapse comment"}
            onClick={(e) => {
              e.stopPropagation();
              setCollapsed((c) => !c);
            }}
            style={{
              fontSize: "10px",
              lineHeight: 1,
              color: "var(--color-ink-muted)",
              cursor: "pointer",
              padding: "0 2px",
            }}
          >
            {collapsed ? "▸" : "▾"}
          </button>
          <span
            style={{
              fontSize: "10px",
              fontWeight: 600,
              color,
              textTransform: "uppercase",
              letterSpacing: "0.06em",
            }}
          >
            {isPinnedNote ? "💬 Note" : typeLabel}
            {comment.scope && (
              <span
                className="ml-1 font-mono normal-case"
                style={{ color: "var(--color-ink-muted)" }}
              >
                · {comment.scope}
              </span>
            )}
          </span>
          <AnchorPill anchorId={comment.anchorId} label={anchorLabel} />
          <StatusChip status={comment.status} />
          {comment.author && (
            <span
              className="rounded px-1 font-mono"
              title={`Suggested by ${comment.author}`}
              style={{
                fontSize: "10px",
                color: "var(--color-info)",
                background: "var(--color-anchor-bg)",
              }}
            >
              ✦ {comment.author}
            </span>
          )}
          {comment.reviewer && (
            <span
              className="rounded px-1 font-mono"
              title={`External feedback from ${comment.reviewer}${
                comment.externalCreatedAt
                  ? ` · ${new Date(comment.externalCreatedAt).toLocaleString()}`
                  : ""
              }${
                comment.shareRequestId
                  ? ` · share ${comment.shareRequestId.slice(0, 8)}`
                  : ""
              }`}
              style={{
                fontSize: "10px",
                color: "var(--color-warning)",
                background: "var(--color-anchor-bg)",
              }}
            >
              👤 {comment.reviewer} · external
            </span>
          )}
          {comment.agentState === "accepted" && (
            <span
              className="rounded px-1 font-mono"
              title="You accepted this suggestion — it rides the next submit as a normal edit"
              style={{
                fontSize: "10px",
                color: "var(--color-success)",
                background: "var(--color-anchor-bg)",
              }}
            >
              accepted
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          {/* The id is a resolution key the agent's resolutions name. */}
          {(
            <span
              className="font-mono"
              style={{ fontSize: "10px", color: "var(--color-ink-muted)" }}
            >
              {comment.id}
            </span>
          )}
          {canEditDraft && !editOpen && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                openEdit();
              }}
              title="Edit draft comment"
              className="opacity-50 hover:opacity-100"
              style={{
                fontSize: "12px",
                color: "var(--color-ink-muted)",
              }}
            >
              ✎
            </button>
          )}
          {canDelete && (
            <button
              type="button"
              onClick={() => onDelete(comment.id)}
              title="Delete comment"
              className="opacity-50 hover:opacity-100"
              style={{
                fontSize: "12px",
                color: "var(--color-ink-muted)",
              }}
            >
              ✕
            </button>
          )}
        </div>
      </div>

      {collapsed && bodyPreview && (
        <div
          className="truncate"
          style={{ fontSize: "12px", color: "var(--color-ink-muted)" }}
        >
          {bodyPreview}
        </div>
      )}

      {/* Inline draft-edit composer — replaces the body/edit display while
          open. Same visual pattern as the reopen composer below. */}
      {!collapsed && editOpen && (
        <div
          className="mb-2 flex flex-col gap-1.5"
          onClick={(e) => e.stopPropagation()}
        >
          {comment.edit && (
            <>
              <div
                style={{
                  fontSize: "10px",
                  fontWeight: 600,
                  textTransform: "uppercase",
                  letterSpacing: "0.06em",
                  color: "var(--color-ink-muted)",
                }}
                title="The original text anchors this comment's highlight — it can't change here"
              >
                Original · fixed
              </div>
              <div
                className="line-through rounded px-2 py-1"
                style={{
                  fontSize: "12px",
                  color: "var(--color-ink-muted)",
                  background: "var(--color-paper)",
                  border: "1px solid var(--color-rule)",
                }}
              >
                {comment.edit.original}
              </div>
              <div
                style={{
                  fontSize: "10px",
                  fontWeight: 600,
                  textTransform: "uppercase",
                  letterSpacing: "0.06em",
                  color: "var(--color-info)",
                }}
              >
                Revised
              </div>
              <textarea
                value={revisedDraft}
                onChange={(e) => setRevisedDraft(e.target.value)}
                autoFocus
                placeholder="Replacement text…"
                rows={3}
                className="rounded px-2 py-1"
                style={{
                  fontSize: "12px",
                  border: "1px solid var(--color-rule)",
                  background: "var(--color-paper)",
                  color: "var(--color-ink)",
                  fontFamily: "inherit",
                  resize: "vertical",
                  maxHeight: "200px",
                }}
              />
            </>
          )}
          <textarea
            value={bodyDraft}
            onChange={(e) => setBodyDraft(e.target.value)}
            autoFocus={!comment.edit}
            placeholder={
              comment.edit ? "Optional note for Claude…" : "Comment text…"
            }
            rows={3}
            className="rounded px-2 py-1"
            style={{
              fontSize: "12px",
              border: "1px solid var(--color-rule)",
              background: "var(--color-paper)",
              color: "var(--color-ink)",
              fontFamily: "inherit",
              resize: "vertical",
              maxHeight: "200px",
            }}
          />
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={confirmEdit}
              disabled={editSaveDisabled}
              className="rounded px-2 py-0.5 font-medium disabled:opacity-40"
              style={{
                background: "var(--color-info)",
                color: "var(--color-on-accent)",
                fontSize: "11px",
              }}
            >
              Save
            </button>
            <button
              type="button"
              onClick={() => setEditOpen(false)}
              className="rounded px-2 py-0.5"
              style={{
                color: "var(--color-ink-muted)",
                fontSize: "11px",
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {!collapsed && !editOpen && edit && (
        <div className="mb-2 font-serif" style={{ fontSize: "13px" }}>
          {showFullEdit ? (
            <>
              <div
                className="line-through"
                style={{ color: "var(--color-ink-muted)" }}
              >
                {edit.original}
              </div>
              <div style={{ color: "var(--color-info)" }}>
                {edit.revised}
              </div>
            </>
          ) : (
            <div style={{ lineHeight: 1.5 }}>
              <span
                style={{
                  fontWeight: 600,
                  fontSize: "10px",
                  textTransform: "uppercase",
                  letterSpacing: "0.06em",
                  color: "var(--color-ink-muted)",
                  marginRight: "6px",
                }}
              >
                Edited
              </span>
              {compactEditPreview(edit.original, edit.revised).map((part, i) =>
                part.kind === "delete" ? (
                  <span
                    key={i}
                    className="line-through"
                    style={{ color: "var(--color-ink-muted)" }}
                  >
                    {part.text}
                  </span>
                ) : part.kind === "insert" ? (
                  <span key={i} style={{ color: "var(--color-info)" }}>
                    {part.text}
                  </span>
                ) : (
                  <span key={i} style={{ color: "var(--color-ink-muted)" }}>
                    {part.text}
                  </span>
                ),
              )}
            </div>
          )}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setShowFullEdit((s) => !s);
            }}
            style={{
              fontSize: "10px",
              color: "var(--color-ink-muted)",
              marginTop: "2px",
              cursor: "pointer",
            }}
          >
            {showFullEdit ? "show less" : "show full"}
          </button>
        </div>
      )}

      {/* Search from the plan: where the answer lives. Not feedback — it
          never rides a Send until promoted ("Make this a change"). */}
      {comment.research && (
        <div
          className="flex items-center gap-2 mt-1"
          style={{ fontSize: "11px", color: "var(--color-ink-muted)" }}
          title={comment.research.answerHash ? `Answer ${comment.research.answerHash.slice(0, 12)} — stays with the plan for follow-ups` : "The tab's agent is still researching"}
        >
          <span>{researchStatus(comment.research)}</span>
          {onViewResearch && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onViewResearch(comment);
              }}
              style={{ color: "var(--color-info)", textDecoration: "underline", textUnderlineOffset: 3, cursor: "pointer" }}
            >
              View result →
            </button>
          )}
        </div>
      )}
      {!collapsed && !editOpen && body && body.trim() !== "(edit)" && (
        <div className="rl-comment-body-scroll">
          <MarkdownView body={body} />
        </div>
      )}

      {/* Attached files, read-only once saved — the reviewer sees what rides
          the payload without being able to detach it out from under a comment
          Claude may already have been sent. */}
      {!collapsed && comment.attachments && comment.attachments.length > 0 && (
        <AttachmentChips attachments={comment.attachments} />
      )}

      {/* A draft's attached Discuss-thread rider is flagged inside the
          Discussion section itself (CommentThread) — the rider IS that
          transcript, so rendering its body here would duplicate the thread
          right above it. */}
      {!collapsed && comment.resolution && (
        <div
          className="mt-3 pt-3 border-t"
          style={{ borderColor: "var(--color-rule)" }}
        >
          <div
            style={{
              fontSize: "10px",
              fontWeight: 600,
              textTransform: "uppercase",
              letterSpacing: "0.06em",
              color: reopenedView
                ? "var(--color-ink-muted)"
                : "var(--color-info)",
              marginBottom: "4px",
            }}
          >
            {reopenedView ? "Previous resolution" : "Claude's resolution"}
            <span
              className="ml-2 font-mono normal-case"
              style={{ color: "var(--color-ink-muted)" }}
            >
              · v{comment.resolution.appearedInVersion}
            </span>
          </div>
          {/* When reopened, the prior resolution is superseded context — mute
              it so the eye lands on the pending follow-up instead. */}
          <div style={{ opacity: reopenedView ? 0.55 : 1 }}>
            <MarkdownView body={comment.resolution.body} />
          </div>

          {/* Earlier reopen rounds — collapsed by default, one click to the
              full trail. Keeps the card focused while never hiding history. */}
          {comment.reopenHistory && comment.reopenHistory.length > 0 && (
            <div className="mt-2">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setHistoryOpen((h) => !h);
                }}
                style={{
                  fontSize: "10px",
                  fontWeight: 600,
                  textTransform: "uppercase",
                  letterSpacing: "0.06em",
                  color: "var(--color-ink-muted)",
                  cursor: "pointer",
                }}
              >
                ⟲ {comment.reopenHistory.length} earlier round
                {comment.reopenHistory.length === 1 ? "" : "s"}
                {historyPreview && !historyOpen && (
                  <span
                    className="normal-case"
                    style={{
                      fontWeight: 400,
                      color: "var(--color-ink-muted)",
                    }}
                  >
                    {" "}· “{historyPreview.slice(0, 60)}
                    {historyPreview.length > 60 ? "…" : ""}”
                  </span>
                )}{" "}
                {historyOpen ? "▾" : "▸"}
              </button>
              {historyOpen && (
                <div className="mt-1 flex flex-col gap-2">
                  {comment.reopenHistory.map((h, i) => (
                    <div
                      key={i}
                      className="rounded px-2 py-1"
                      style={{
                        background: "var(--color-paper)",
                        border: "1px solid var(--color-rule)",
                        opacity: 0.7,
                      }}
                    >
                      <div
                        className="font-mono"
                        style={{
                          fontSize: "9px",
                          color: "var(--color-ink-muted)",
                          marginBottom: "2px",
                        }}
                      >
                        v{h.version} resolution
                      </div>
                      <MarkdownView body={h.resolutionBody} compact />
                      {h.reopenNote && (
                        <div className="mt-1">
                          <span
                            style={{
                              fontSize: "9px",
                              fontWeight: 600,
                              textTransform: "uppercase",
                              letterSpacing: "0.06em",
                              color: "var(--color-ink-muted)",
                            }}
                          >
                            Your note
                          </span>
                          <MarkdownView body={h.reopenNote} compact />
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Pending follow-up / decision. Shown while reopened AND through the
              submitted wait (pulsing) so the continuation Claude is responding
              to stays visible instead of vanishing on Continue Revising. */}
          {reopenedView &&
            comment.reopenNote &&
            !reopenOpen &&
            !promoteOpen && (
              <div
                className={`mt-2 rounded px-2 py-1${
                  pendingReopen ? " rl-pulse" : ""
                }`}
                style={{
                  background: "var(--color-anchor-bg)",
                  border: "1px solid var(--color-rule)",
                }}
              >
                <div
                  style={{
                    fontSize: "10px",
                    fontWeight: 600,
                    textTransform: "uppercase",
                    letterSpacing: "0.06em",
                    color: "var(--color-warning)",
                    marginBottom: "2px",
                  }}
                >
                  {pendingReopen
                    ? isPromoted
                      ? "Decision sent · Claude is applying…"
                      : "Follow-up sent · Claude is responding…"
                    : isPromoted
                      ? "Your decision"
                      : "Pending follow-up"}
                </div>
                <MarkdownView body={comment.reopenNote} compact />
              </div>
            )}

          {/* For an answered question that hasn't been promoted, make the
              answer-only nature explicit — and offer the escape hatch. */}
          {comment.type === "question" &&
            !comment.actionable &&
            (comment.status === "resolved" ||
              comment.status === "accepted") &&
            !reopenOpen &&
            !promoteOpen && (
              <div
                className="mt-2 italic"
                style={{ fontSize: "11px", color: "var(--color-ink-muted)" }}
              >
                Asking only — this won't change the plan unless you make it a
                change.
              </div>
            )}

          {/* Action buttons (hidden while a composer is open). */}
          {!reopenOpen && !promoteOpen && (
            <div className="mt-2 flex items-center gap-2 flex-wrap">
              {/* M4: in-place resolution of an undecided agent suggestion. */}
              {agentUndecided && onAcceptSuggestion && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onAcceptSuggestion(comment);
                  }}
                  title="Keep this suggestion — the text settles in place"
                  className="rounded px-2 py-0.5 font-medium"
                  style={{
                    background: "var(--color-success)",
                    color: "var(--color-on-accent)",
                    fontSize: "11px",
                  }}
                >
                  Accept suggestion
                </button>
              )}
              {agentUndecided && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onDelete(comment.id);
                  }}
                  title="Reject this suggestion — the block reverts in place"
                  className="rounded px-2 py-0.5 font-medium"
                  style={{
                    background: "var(--color-bg-elevated)",
                    border: "1px solid var(--color-rule)",
                    color: "var(--color-ink)",
                    fontSize: "11px",
                  }}
                >
                  Reject
                </button>
              )}
              {comment.status === "resolved" && (
                <button
                  type="button"
                  onClick={() => onAccept(comment.id)}
                  disabled={submitInFlight}
                  title={
                    submitInFlight
                      ? "A submit is in flight — wait a moment."
                      : "Accept this resolution"
                  }
                  className="rounded px-2 py-0.5 font-medium disabled:opacity-40"
                  style={{
                    background: "var(--color-success)",
                    color: "var(--color-on-accent)",
                    fontSize: "11px",
                  }}
                >
                  Accept
                </button>
              )}
              {(comment.status === "resolved" ||
                comment.status === "accepted") && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    openReopen();
                  }}
                  disabled={submitInFlight}
                  title={
                    submitInFlight
                      ? "A submit is in flight — wait a moment."
                      : "Reopen with a follow-up for Claude"
                  }
                  className="rounded px-2 py-0.5 font-medium disabled:opacity-40"
                  style={{
                    background: "var(--color-bg-elevated)",
                    border: "1px solid var(--color-rule)",
                    color: "var(--color-ink)",
                    fontSize: "11px",
                  }}
                >
                  Reopen
                </button>
              )}
              {/* Promote a question into a plan-driving change. */}
              {comment.type === "question" &&
                !hasDiscussion &&
                !comment.actionable &&
                (comment.status === "resolved" ||
                  comment.status === "accepted" ||
                  comment.status === "reopened") && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      openPromote();
                    }}
                    disabled={submitInFlight}
                    title={
                      submitInFlight
                        ? "A submit is in flight — wait a moment."
                        : "Turn your decision into a plan change for Claude"
                    }
                    className="rounded px-2 py-0.5 font-medium disabled:opacity-40"
                    style={{
                      background: "var(--color-warning)",
                      color: "var(--color-on-accent)",
                      fontSize: "11px",
                    }}
                  >
                    Make this a change
                  </button>
                )}
              {comment.status === "reopened" && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    comment.actionable ? openPromote() : openReopen();
                  }}
                  disabled={submitInFlight}
                  className="rounded px-2 py-0.5 font-medium disabled:opacity-40"
                  style={{
                    background: "var(--color-bg-elevated)",
                    border: "1px solid var(--color-rule)",
                    color: "var(--color-ink)",
                    fontSize: "11px",
                  }}
                >
                  {comment.actionable
                    ? "Edit decision"
                    : comment.reopenNote
                      ? "Edit note"
                      : "Add note"}
                </button>
              )}
            </div>
          )}

          {/* Inline reopen composer. */}
          {reopenOpen && (
            <div
              className="mt-2 flex flex-col gap-1.5"
              onClick={(e) => e.stopPropagation()}
            >
              <textarea
                value={noteDraft}
                onChange={(e) => setNoteDraft(e.target.value)}
                autoFocus
                placeholder="What's still off, or extra context for Claude? (optional)"
                rows={3}
                className="rounded px-2 py-1"
                style={{
                  fontSize: "12px",
                  border: "1px solid var(--color-rule)",
                  background: "var(--color-paper)",
                  color: "var(--color-ink)",
                  fontFamily: "inherit",
                  resize: "vertical",
                  maxHeight: "200px",
                }}
              />
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={confirmReopen}
                  disabled={submitInFlight}
                  className="rounded px-2 py-0.5 font-medium disabled:opacity-40"
                  style={{
                    background: "var(--color-warning)",
                    color: "var(--color-on-accent)",
                    fontSize: "11px",
                  }}
                >
                  {comment.status === "reopened" ? "Update note" : "Reopen"}
                </button>
                <button
                  type="button"
                  onClick={() => setReopenOpen(false)}
                  className="rounded px-2 py-0.5"
                  style={{
                    color: "var(--color-ink-muted)",
                    fontSize: "11px",
                  }}
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {/* Inline "make this a change" composer — directive is required. */}
          {promoteOpen && (
            <div
              className="mt-2 flex flex-col gap-1.5"
              onClick={(e) => e.stopPropagation()}
            >
              <div
                style={{
                  fontSize: "10px",
                  fontWeight: 600,
                  textTransform: "uppercase",
                  letterSpacing: "0.06em",
                  color: "var(--color-warning)",
                }}
              >
                Turn into a plan change
              </div>
              <textarea
                value={directiveDraft}
                onChange={(e) => setDirectiveDraft(e.target.value)}
                autoFocus
                placeholder="What should change? e.g. “Use a modern style instead.”"
                rows={3}
                className="rounded px-2 py-1"
                style={{
                  fontSize: "12px",
                  border: "1px solid var(--color-rule)",
                  background: "var(--color-paper)",
                  color: "var(--color-ink)",
                  fontFamily: "inherit",
                  resize: "vertical",
                  maxHeight: "200px",
                }}
              />
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={confirmPromote}
                  disabled={submitInFlight || !directiveDraft.trim()}
                  className="rounded px-2 py-0.5 font-medium disabled:opacity-40"
                  style={{
                    background: "var(--color-warning)",
                    color: "var(--color-on-accent)",
                    fontSize: "11px",
                  }}
                >
                  {comment.actionable ? "Update change" : "Make this a change"}
                </button>
                <button
                  type="button"
                  onClick={() => setPromoteOpen(false)}
                  className="rounded px-2 py-0.5"
                  style={{
                    color: "var(--color-ink-muted)",
                    fontSize: "11px",
                  }}
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {comment.status === "reopened" && !reopenOpen && !promoteOpen && (
            <div
              className="mt-2 italic"
              style={{ fontSize: "11px", color: "var(--color-ink-muted)" }}
            >
              {isPromoted
                ? "Applied as a plan change on your next Submit."
                : "Re-sent to Claude with your next Submit."}
            </div>
          )}
        </div>
      )}

      {!collapsed && (
        <CommentThread
          sessionId={sessionId}
          comment={comment}
          backend={backend}
          autoOpen={autoOpen}
          onAutoOpenConsumed={onAutoOpenConsumed}
          autoDiscuss={autoDiscuss}
          onAutoDiscussConsumed={onAutoDiscussConsumed}
          onHasDiscussion={setHasDiscussion}
        />
      )}
    </div>
  );
});

function StatusChip({ status }: { status: CommentStatus }) {
  if (status === "draft") return null;
  return (
    <span
      className="font-mono rounded-sm px-1.5 py-0.5"
      style={{
        background: "var(--color-anchor-bg)",
        color: STATUS_COLORS[status],
        fontSize: "10px",
      }}
    >
      {STATUS_LABELS[status]}
    </span>
  );
}
