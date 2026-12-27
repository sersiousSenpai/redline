// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
import { feedbackDraftKey, useFeedbackDraft } from "../../hooks/useFeedbackDraft";
import { useAutoGrow } from "../../hooks/useAutoGrow";
//! The plan's **Feedback** tab (board 5a), beside the plan in split and in
//! full: the plan's comments read as threads — your note, Claude's reply
//! behind a rule, then ✓ Accept · Reopen … 💬 Discuss — with human anchors
//! ("§4 · step 4") in place of the positional ids, in piles
//! (lib/feedbackThreads `reviewGroups`):
//!
//! - **Waiting on you**: Claude's answers to accept or reopen, and agents'
//!   suggestions;
//! - **Your marks**, which ride the next Send;
//! - **Searches**, which don't;
//! - **With Claude**;
//! - **Resolved**, collapsed to two lines after the first three.
//!
//! Each version starts empty but for one line, "v2 answered 3 comments ·
//! Review": the comments the version came back with answers to, which open
//! in place. What is listed and what folds is lib/reviewScope's.
//!
//! Three pieces, because the stage owns where they sit:
//!
//! - `FeedbackPanel` (default export, lazy): the list, with the bottom
//!   composer slot.
//! - `FeedbackTabs`: the 48px header row — "Chat" / "Feedback 16" … "All
//!   resolved". The stage renders it above whichever tab is showing.
//! - `FeedbackComposer`: "Select text in the plan, or type feedback…", which
//!   the stage hands the panel as `composer` (or places itself).
//!
//! Nothing here invents a resolution model. Accept, Reopen (with a note),
//! "Make it a change", Edit and Delete are the existing commands the classic
//! comment pane calls — `accept_resolution`, `reopen_resolution`,
//! `update_comment`, `delete_comment` — and Discuss opens the same per-comment
//! discussion fork (`CommentThread`). Every change comes back the usual way:
//! the backend emits `comments-changed`, App reloads the session, and the new
//! `session` prop re-renders the threads.

import "./feedback.css";

import { invoke } from "@tauri-apps/api/core";
import { ArrowUp, Check, ChevronRight, MessageCircle, Mic, RotateCcw } from "lucide-react";
import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";

import { AttachmentChips } from "../AttachmentChips";
import { CommentThread } from "../CommentThread";
import { MarkdownView } from "../MarkdownView";
import { compactEditPreview } from "../../editor/wordDiff";
import { blockIdByAnchorId } from "../../editor/sectionMaps";
import type { SelectionState } from "../../hooks/useTextSelection";
import { createAnchorDisplay } from "../../lib/anchorDisplay";
import { agentLabelFor } from "../../lib/backendChoice";
import { useDictationComposer } from "../../lib/dictationComposer";
import { buildDraftCommentUpdate } from "../../lib/draftCommentUpdate";
import {
  answeredRounds,
  commentTarget,
  isSettled,
  isUndecidedSuggestion,
  isVoiceNote,
  marksElsewhere,
  markType,
  noteText,
  RESOLVED_PREVIEW,
  reviewGroups,
  statusNote,
  type Placed,
} from "../../lib/feedbackThreads";
import { shortModel } from "../../lib/modelInfo";
import { researchStatus } from "../../lib/planSearch";
import { reviewScope } from "../../lib/reviewScope";
import { computeRevisionDisplay } from "../../lib/revisionVersions";
import type { Comment, NewCommentRequest, ReviewSession, UpdateCommentRequest } from "../../types";

/** The comment actions a thread offers. By default each is the Tauri command
 *  App's own handlers call; the stage may pass App's handlers instead. */
export interface FeedbackActions {
  accept: (commentId: string) => unknown;
  reopen: (commentId: string, note?: string) => unknown;
  /** A question resolved into a decision Claude must apply. */
  promote: (commentId: string, directive: string) => unknown;
  remove: (commentId: string) => unknown;
  /** Resolves false when the update did not land. */
  update: (commentId: string, update: UpdateCommentRequest) => boolean | Promise<boolean> | void;
  /** An agent's suggested edit, kept in place. It settles marks in the
   *  editor, which only App can reach — without it the thread offers Reject
   *  alone and the suggestion is accepted in the plan. */
  acceptSuggestion?: (comment: Comment) => unknown;
}

export interface FeedbackPanelProps {
  /** The plan session (App's `session`). */
  session: ReviewSession;
  /** The version the plan panel shows: its comments are the threads. */
  viewingVersion: number;
  /** A thread was clicked: bring its anchor into view. `commentId` lets the
   *  stage also light the comment's highlight (App's `focusComment`). */
  onJumpToAnchor: (anchorId: string, commentId?: string) => void;
  /** The bottom composer, from the stage. Absent: a `FeedbackComposer` for
   *  this session; `null`: none. */
  composer?: ReactNode;
  /** The comment focused from the plan (a highlight click): its thread is
   *  the current one, shown and scrolled to. */
  focusedCommentId?: string | null;
  /** A Send / Approve is mid-flight: Accept and Reopen wait (App's `busy`). */
  submitInFlight?: boolean;
  /** Replace any of the default actions. */
  actions?: Partial<FeedbackActions>;
  /** A research comment's "View result →" (App's `viewResearch`). */
  onViewResearch?: (comment: Comment) => void;
  /** Put another version on screen: a thread made on an earlier one can be
   *  read where it was written ("Made on v1 · Show"). */
  onOpenVersion?: (version: number) => void;
  /** A mark the composer just sent (saved + discuss): its thread starts once.
   *  And a voice note just made: its thread opens once. */
  autoDiscussId?: string | null;
  onAutoDiscussConsumed?: () => void;
  autoOpenId?: string | null;
  onAutoOpenConsumed?: () => void;
  /** The rail's Discussion tab (W4): each thread drawn by the host — the
   *  classic comment card with App's own handlers — inside these piles.
   *  `current` is the board's focus rim: the thread you're on. Absent, the
   *  panel draws its own cards. */
  renderCard?: (placed: Placed, current: boolean) => ReactNode;
  /** Above the piles: the host's composer, notices and action chips. */
  lead?: ReactNode;
  /** In place of the panel's own empty line when nothing is marked, and no
   *  version answered anything. */
  empty?: ReactNode;
}

/** The default actions: the same commands, with the same arguments, App's
 *  comment handlers send. */
function commandActions(sessionId: string): FeedbackActions {
  const run = (label: string, command: string, args: Record<string, unknown>) =>
    invoke(command, { sessionId, ...args }).catch((err) => { console.error(`${label} failed`, err); return false; });
  return {
    accept: (commentId) => run("accept_resolution", "accept_resolution", { commentId }),
    reopen: (commentId, note) => run("reopen_resolution", "reopen_resolution", { commentId, note: note ?? null }),
    promote: (commentId, directive) =>
      run("promote-to-change", "reopen_resolution", { commentId, note: directive, asChange: true }),
    remove: (commentId) => run("delete comment", "delete_comment", { commentId }),
    update: (commentId, update) =>
      invoke("update_comment", { sessionId, commentId, update }).then(
        () => true,
        (err) => {
          console.error("failed to update comment", err);
          return false;
        },
      ),
  };
}

export default function FeedbackPanel({
  session,
  viewingVersion,
  onJumpToAnchor,
  composer,
  focusedCommentId = null,
  submitInFlight = false,
  actions,
  onViewResearch,
  onOpenVersion,
  autoDiscussId = null,
  onAutoDiscussConsumed,
  autoOpenId = null,
  onAutoOpenConsumed,
  renderCard,
  lead,
  empty,
}: FeedbackPanelProps) {
  // Labels are read against the revision each comment was made on, so a
  // thread keeps the words it was written against.
  const displays = useMemo(
    () => new Map(session.revisions.map((r) => [r.versionNumber, createAnchorDisplay(r.sections ?? [])])),
    [session.revisions],
  );
  const scope = useMemo(() => reviewScope(session, viewingVersion), [session, viewingVersion]);
  const groups = useMemo(() => reviewGroups(scope), [scope]);
  const rounds = useMemo(() => answeredRounds(session, scope.answered), [session, scope]);
  const versions = useMemo(() => computeRevisionDisplay(session.revisions), [session.revisions]);
  const versionLabel = (v: number) => versions.get(v)?.displayVersion ?? v;
  const elsewhere = useMemo(() => marksElsewhere(session, viewingVersion), [session, viewingVersion]);
  const latest = session.revisions[session.revisions.length - 1]?.versionNumber ?? viewingVersion;
  const settled = groups.settled;
  const open = [...groups.waiting, ...groups.marks, ...groups.searches, ...groups.withAgent];
  // The answered line starts folded on every version; what was opened is
  // remembered against the one it was opened on.
  const foldKey = `${session.sessionId}@${latest}`;
  const [fold, setFold] = useState<{ key: string; earlier: boolean } | null>(null);
  const foldOpen = fold?.key === foldKey;
  const earlierOpen = foldOpen && fold.earlier;
  // The stage's handlers where it gives them; an absent one keeps the command.
  const act = useMemo<FeedbackActions>(
    () => ({
      ...commandActions(session.sessionId),
      ...Object.fromEntries(Object.entries(actions ?? {}).filter(([, handler]) => !!handler)),
    }),
    [session.sessionId, actions],
  );
  const [showAll, setShowAll] = useState(false);
  // A highlight clicked in the plan whose thread sits behind "N more
  // resolved", or in the answered line, brings it out, so the thread it names
  // is on screen.
  useEffect(() => {
    if (!focusedCommentId) return;
    const at = settled.findIndex((p) => p.comment.id === focusedCommentId);
    if (at >= RESOLVED_PREVIEW) setShowAll(true);
    const round = rounds.findIndex((r) => r.rows.some((p) => p.comment.id === focusedCommentId));
    if (round >= 0) setFold((f) => ({ key: foldKey, earlier: round > 0 || (f?.key === foldKey && f.earlier) }));
  }, [focusedCommentId, settled, rounds, foldKey]);
  const listRef = useRef<HTMLDivElement>(null);
  const reveal = (id: string) => {
    const cards = listRef.current?.querySelectorAll<HTMLElement>("[data-comment-id]") ?? [];
    [...cards].find((el) => el.dataset.commentId === id)?.scrollIntoView?.({ block: "nearest" });
  };
  useLayoutEffect(() => {
    if (focusedCommentId) reveal(focusedCommentId);
  }, [focusedCommentId, showAll, foldOpen, earlierOpen]);
  // Reopened from the answered line, a thread is one of your marks again: it
  // comes into view there, as the one you're on.
  const folded = useRef({ session: "", ids: new Set<string>() });
  const [reopened, setReopened] = useState<string | null>(null);
  useLayoutEffect(() => {
    const was = folded.current;
    folded.current = { session: session.sessionId, ids: new Set(scope.answered.map((p) => p.comment.id)) };
    const back = was.session === session.sessionId ? groups.marks.find((p) => was.ids.has(p.comment.id))?.comment.id : null;
    if (!back) return;
    setReopened(back);
    reveal(back);
  }, [session.sessionId, scope, groups]);

  // The thread you're on: the one focused from the plan or just reopened,
  // else the first that still needs something — the board's one card with the
  // focus rim.
  const current =
    [focusedCommentId, reopened].find((id) => id && open.some((p) => p.comment.id === id)) ?? open[0]?.comment.id ?? null;
  const shown = showAll ? settled : settled.slice(0, RESOLVED_PREVIEW);
  const more = settled.length - shown.length;
  // A thread made on an earlier version, read where it was written: that
  // version comes on screen first, then its comment is found there.
  const jump = useCallback(
    (c: Comment, version: number) => {
      if (version !== viewingVersion) onOpenVersion?.(version);
      onJumpToAnchor(c.anchorId, c.id);
    },
    [onJumpToAnchor, onOpenVersion, viewingVersion],
  );
  const agent = agentLabelFor(session.backend);
  const card = (p: Placed, isCurrent: boolean) => renderCard ? (
    <div key={p.comment.id} data-comment-id={p.comment.id} className="rl-fb-hosted" data-current={isCurrent ? "" : undefined}>
      {renderCard(p, isCurrent)}
      {onOpenVersion && versionLabel(p.version) !== versionLabel(viewingVersion) && (
        <button type="button" className="rl-fb-more" onClick={() => jump(p.comment, p.version)}>
          Made on v{versionLabel(p.version)} · Show
        </button>
      )}
    </div>
  ) : (
    <FeedbackCard
      key={p.comment.id}
      comment={p.comment}
      version={p.version}
      elsewhere={p.version !== viewingVersion}
      label={(displays.get(p.version) ?? displays.get(viewingVersion))?.label(commentTarget(p.comment)) ?? p.comment.anchorId}
      current={isCurrent}
      focused={p.comment.id === focusedCommentId}
      sessionId={session.sessionId}
      backend={session.backend ?? null}
      act={act}
      busy={submitInFlight}
      onJump={jump}
      onViewResearch={onViewResearch}
      autoDiscuss={p.comment.id === autoDiscussId}
      onAutoDiscussConsumed={onAutoDiscussConsumed}
      autoOpen={p.comment.id === autoOpenId}
      onAutoOpenConsumed={onAutoOpenConsumed}
    />
  );
  const pile = (label: string, hint: string | null, rows: Placed[]) =>
    rows.length > 0 && (
      <section className="rl-fb-pile" aria-label={label}>
        <h3 className="rl-fb-pile-label">
          {label} <span>{rows.length}</span>
          {hint && <em>{hint}</em>}
        </h3>
        {rows.map((p) => card(p, p.comment.id === current))}
      </section>
    );
  const [newest, ...earlier] = rounds;
  const earlierCount = earlier.reduce((n, r) => n + r.rows.length, 0);

  return (
    <div className="rl-fb-panel" data-feedback-panel>
      <div ref={listRef} className="rl-fb-list rl-thin-scroll-y">
        {lead}
        {newest && (
          <section className="rl-fb-pile" aria-label="Answered">
            <button
              type="button"
              className="rl-fb-answered"
              aria-expanded={foldOpen}
              onClick={() => setFold(foldOpen ? null : { key: foldKey, earlier: false })}
            >
              v{newest.version} answered {newest.rows.length} comment{newest.rows.length === 1 ? "" : "s"} · <b>{foldOpen ? "Hide" : "Review"}</b>
            </button>
            {foldOpen && (
              <>
                {session.status === "in_review" && scope.answered.some((p) => p.comment.status === "resolved") && (
                  <p className="rl-fb-hint">Sending changes or approving accepts these. Reopen any that still need work.</p>
                )}
                {newest.rows.map((p) => card(p, false))}
                {earlierCount > 0 && (
                  <button type="button" className="rl-fb-more" aria-expanded={earlierOpen} onClick={() => setFold({ key: foldKey, earlier: !earlierOpen })}>
                    {earlierOpen ? "Hide earlier answers" : `${earlierCount} answered earlier`}
                  </button>
                )}
                {earlierOpen && earlier.map((r) => (
                  <Fragment key={r.version}>
                    <h3 className="rl-fb-pile-label">
                      Answered in v{r.version} <span>{r.rows.length}</span>
                    </h3>
                    {r.rows.map((p) => card(p, false))}
                  </Fragment>
                ))}
              </>
            )}
          </section>
        )}
        {elsewhere > 0 && (
          <button type="button" className="rl-fb-more" disabled={!onOpenVersion} onClick={() => onOpenVersion?.(latest)}>
            {elsewhere} more mark{elsewhere === 1 ? "" : "s"} ride{elsewhere === 1 ? "s" : ""} your next Send · Show
          </button>
        )}
        {!newest && open.length === 0 && settled.length === 0 && (empty !== undefined ? empty : (
          <p className="rl-fb-empty">
            Nothing marked yet. Select text in the plan to mark it (an edit, feedback, or a question), or type feedback below.
          </p>
        ))}
        {pile(
          "Waiting on you",
          // An undecided suggestion goes with the next Send, as a draft edit does.
          groups.waiting.some((p) => isUndecidedSuggestion(p.comment)) ? "Edits ride your next Send" : `Accept ${agent}'s answer, or reopen it`,
          groups.waiting,
        )}
        {pile("Your marks", "Ride your next Send", groups.marks)}
        {pile("Searches", "Not sent with your marks", groups.searches)}
        {pile(`With ${agent}`, null, groups.withAgent)}
        {settled.length > 0 && (
          <section className="rl-fb-pile" aria-label="Resolved">
            <h3 className="rl-fb-pile-label">
              Resolved <span>{settled.length}</span>
            </h3>
            {shown.map((p) => card(p, false))}
            {more > 0 && (
              <button type="button" className="rl-fb-more" onClick={() => setShowAll(true)}>
                {more} more resolved
              </button>
            )}
            {showAll && settled.length > RESOLVED_PREVIEW && (
              <button type="button" className="rl-fb-more" onClick={() => setShowAll(false)}>
                Show fewer
              </button>
            )}
          </section>
        )}
      </div>
      {composer === undefined ? (
        <div className="rl-fb-composer-wrap">
          <FeedbackComposer session={session} />
        </div>
      ) : composer === null ? null : (
        <div className="rl-fb-composer-wrap">{composer}</div>
      )}
    </div>
  );
}

interface FeedbackCardProps {
  comment: Comment;
  /** The version it lives on, and whether that is not the one on screen. */
  version: number;
  elsewhere: boolean;
  label: string;
  /** The board's focus rim: the thread you're on. */
  current: boolean;
  /** Focused from the plan: a resolved thread opens. */
  focused: boolean;
  sessionId: string;
  backend: string | null;
  act: FeedbackActions;
  busy: boolean;
  onJump: (c: Comment, version: number) => void;
  onViewResearch?: (c: Comment) => void;
  autoDiscuss: boolean;
  onAutoDiscussConsumed?: () => void;
  autoOpen: boolean;
  onAutoOpenConsumed?: () => void;
}

type Form = "reopen" | "promote" | "edit" | null;

/** Interactive pieces inside a card: a click there is theirs, not a jump. */
const OWN_CLICK = "button, a, textarea, input, select, label, [data-no-jump]";

function FeedbackCard({
  comment: c,
  version,
  elsewhere,
  label,
  current,
  focused,
  sessionId,
  backend,
  act,
  busy,
  onJump,
  onViewResearch,
  autoDiscuss,
  onAutoDiscussConsumed,
  autoOpen,
  onAutoOpenConsumed,
}: FeedbackCardProps) {
  const settled = isSettled(c);
  const [expanded, setExpanded] = useState(false);
  const [roundsOpen, setRoundsOpen] = useState(false);
  useEffect(() => {
    if ((focused || autoOpen || autoDiscuss) && settled) setExpanded(true);
  }, [focused, autoOpen, autoDiscuss, settled]);
  const type = markType(c);
  const rounds = c.reopenHistory ?? [];
  const collapsed = settled && !expanded;
  const status = statusNote(c, backend);
  const agent = agentLabelFor(backend);
  const suggestion = isUndecidedSuggestion(c);
  // A reopened follow-up rides back on the next Send, which flips it to
  // submitted with the note kept: show it through that wait too.
  const pendingReopen = c.status === "submitted" && !!c.reopenNote;
  const reopenedView = c.status === "reopened" || pendingReopen;

  const key = feedbackDraftKey("card", sessionId, c.id);
  const [form, setForm] = useFeedbackDraft<Form>(`${key}.form`, null);
  const [draft, setDraft, clearDraft] = useFeedbackDraft(`${key}.${form}.body`, form === "edit" ? (c.body === "(edit)" ? "" : c.body) : c.reopenNote ?? "");
  const [revised, setRevised, clearRevised] = useFeedbackDraft(`${key}.${form}.revised`, c.edit?.revised ?? "");
  useEffect(() => { if (form) setExpanded(true); }, [form]);
  const openForm = (next: Exclude<Form, null>) => {
    setForm(next);
  };
  const confirm = async () => {
    const text = draft.trim();
    try {
      let result: unknown;
      if (form === "reopen") result = await act.reopen(c.id, text || undefined);
      else if (form === "promote") {
        if (!text) return;
        result = await act.promote(c.id, text);
      } else if (form === "edit") {
        result = await act.update(c.id, buildDraftCommentUpdate(c, draft, c.edit ? revised : undefined));
      }
      if (result === false) return;
      clearDraft(); clearRevised(); setForm(null);
    } catch (err) { console.error("failed to save feedback", err); }
  };
  // Reopen and the change wait out a Send in flight; an edit's text is the
  // payload, so it needs some.
  const confirmDisabled =
    form === "promote"
      ? busy || !draft.trim()
      : form === "edit"
        ? !(c.edit ? revised : draft).trim()
        : busy;

  // Discuss: the host's way into the comment's discussion fork. Each press
  // opens the thread, starting it when there is none yet.
  const [discussNonce, setDiscussNonce] = useState(0);
  const [hasDiscussion, setHasDiscussion] = useState(false);

  const onCardClick = (e: MouseEvent) => {
    if ((e.target as Element).closest(OWN_CLICK)) return;
    if (settled) setExpanded((x) => !x);
    onJump(c, version);
  };

  const className = [
    "rl-fb-card",
    collapsed ? "is-settled" : "rl-glass rl-glass-sheet",
    current && !collapsed ? "is-current" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <article data-comment-id={c.id} className={className} onClick={onCardClick}>
      <div className="rl-fb-meta">
        <span className="rl-fb-type" data-tone={type.tone}>{type.text}</span>
        <span aria-hidden>·</span>
        <button
          type="button"
          className="rl-fb-anchor"
          title={elsewhere ? `Show it on v${version}, where it was made` : "Show in the plan"}
          onClick={() => {
            if (settled) setExpanded(true);
            onJump(c, version);
          }}
        >
          {label}
          {elsewhere && <span className="rl-fb-elsewhere">v{version}</span>}
        </button>
        {isVoiceNote(c) && (
          <>
            <span aria-hidden>·</span>
            <span className="rl-fb-voice">
              <Mic size={11} aria-hidden />
              voice note
            </span>
          </>
        )}
        {c.reviewer && (
          <>
            <span aria-hidden>·</span>
            <span className="rl-fb-voice">{c.reviewer}</span>
          </>
        )}
        <span className="rl-fb-status" data-tone={status.tone}>
          {status.text}
        </span>
      </div>

      {collapsed ? (
        <div className="rl-fb-note">{noteText(c)}</div>
      ) : (
        <>
          {form === "edit" ? null : <Note comment={c} />}
          {c.attachments && c.attachments.length > 0 && <AttachmentChips attachments={c.attachments} />}
          {c.research && (
            <div className="rl-fb-meta" data-no-jump>
              <span>{researchStatus(c.research)}</span>
              {onViewResearch && (
                <button type="button" className="rl-fb-anchor" onClick={() => onViewResearch(c)}>
                  View result →
                </button>
              )}
            </div>
          )}
          {rounds.length > 0 && (
            <div className="rl-fb-rounds" data-no-jump>
              <button type="button" className="rl-fb-rounds-toggle" aria-expanded={roundsOpen} onClick={() => setRoundsOpen((v) => !v)}>
                <RotateCcw size={11} aria-hidden />
                {rounds.length} earlier round{rounds.length === 1 ? "" : "s"}
                <ChevronRight size={11} aria-hidden data-open={roundsOpen || undefined} />
              </button>
              {roundsOpen && rounds.map((r, i) => (
                <div key={i} className="rl-fb-round">
                  <span className="rl-fb-followup-label">v{r.version} · {agent}'s answer</span>
                  <MarkdownView body={r.resolutionBody} />
                  {r.reopenNote && (
                    <>
                      <span className="rl-fb-followup-label">Your note</span>
                      <MarkdownView body={r.reopenNote} />
                    </>
                  )}
                </div>
              ))}
            </div>
          )}
          {c.resolution && (
            <div className={reopenedView ? "rl-fb-reply is-superseded" : "rl-fb-reply"}>
              <span className="rl-fb-reply-rule" aria-hidden />
              <div className="rl-fb-reply-body">
                <MarkdownView body={c.resolution.body} />
              </div>
            </div>
          )}
          {c.type === "question" && !c.actionable && c.status === "resolved" && form === null && (
            <p className="rl-fb-hint">Asking only: this won't change the plan unless you make it a change.</p>
          )}
          {c.status === "reopened" && !c.reopenNote && form === null && (
            <p className="rl-fb-hint">Rides your next Send back to {agent}.</p>
          )}
          {reopenedView && c.reopenNote && form === null && (
            <div className="rl-fb-followup">
              <span className="rl-fb-followup-label">
                {pendingReopen
                  ? `${c.actionable ? "Decision" : "Follow-up"} sent · ${agent} is responding…`
                  : c.actionable
                    ? "Your decision · sent with the next Send"
                    : "Your follow-up · sent with the next Send"}
              </span>
              <MarkdownView body={c.reopenNote} />
            </div>
          )}

          {form !== null ? (
            <div className="rl-fb-form" data-no-jump>
              {form === "promote" && <span className="rl-fb-form-label">Turn into a plan change</span>}
              {form === "edit" && c.edit && (
                <>
                  <span className="rl-fb-form-label">
                    Replacing “{c.edit.original}” with
                  </span>
                  <textarea
                    aria-label="Revised text"
                    value={revised}
                    autoFocus
                    onChange={(e) => setRevised(e.target.value)}
                  />
                </>
              )}
              <textarea
                aria-label={form === "edit" ? "Note" : form === "promote" ? "The change" : "Follow-up note"}
                value={draft}
                autoFocus={!(form === "edit" && c.edit)}
                placeholder={
                  form === "reopen"
                    ? `What's still off, or extra context for ${agent}? (optional)`
                    : form === "promote"
                      ? "What should change? e.g. “Use a modern style instead.”"
                      : c.edit
                        ? `Optional note for ${agent}…`
                        : "Your note…"
                }
                onChange={(e) => setDraft(e.target.value)}
              />
              <div className="rl-fb-actions">
                <button type="button" className="rl-fb-action is-primary" disabled={confirmDisabled} onClick={confirm}>
                  {form === "reopen"
                    ? c.status === "reopened"
                      ? "Update note"
                      : "Reopen"
                    : form === "promote"
                      ? c.actionable
                        ? "Update change"
                        : "Make it a change"
                      : "Save"}
                </button>
                <button type="button" className="rl-fb-action" onClick={() => setForm(null)}>
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <div className="rl-fb-actions">
              {c.status === "resolved" && (
                <button type="button" className="rl-fb-action is-accept" disabled={busy} onClick={() => act.accept(c.id)}>
                  <Check size={12} aria-hidden />
                  Accept
                </button>
              )}
              {(c.status === "resolved" || c.status === "accepted") && (
                <button type="button" className="rl-fb-action" disabled={busy} onClick={() => openForm("reopen")}>
                  Reopen
                </button>
              )}
              {c.status === "reopened" && (
                <button
                  type="button"
                  className="rl-fb-action"
                  disabled={busy}
                  onClick={() => openForm(c.actionable ? "promote" : "reopen")}
                >
                  {c.actionable ? "Edit decision" : c.reopenNote ? "Edit note" : "Add note"}
                </button>
              )}
              {c.type === "question" &&
                !c.actionable &&
                !hasDiscussion &&
                (c.status === "resolved" || c.status === "accepted" || c.status === "reopened") && (
                  <button type="button" className="rl-fb-action" disabled={busy} onClick={() => openForm("promote")}>
                    Make it a change
                  </button>
                )}
              {suggestion && act.acceptSuggestion && (
                <button type="button" className="rl-fb-action is-accept" onClick={() => act.acceptSuggestion?.(c)}>
                  <Check size={12} aria-hidden />
                  Accept
                </button>
              )}
              {suggestion && (
                <button type="button" className="rl-fb-action" onClick={() => act.remove(c.id)}>
                  Reject
                </button>
              )}
              {c.status === "draft" && !c.author && (
                <button type="button" className="rl-fb-action" onClick={() => openForm("edit")}>
                  Edit
                </button>
              )}
              {c.status === "draft" && !suggestion && (
                <button type="button" className="rl-fb-action" onClick={() => act.remove(c.id)}>
                  Delete
                </button>
              )}
              <button
                type="button"
                className="rl-fb-action is-discuss"
                title={`Talk this through with ${agent} — the plan stays as it is`}
                onClick={() => setDiscussNonce((n) => n + 1)}
              >
                <MessageCircle size={12} aria-hidden />
                Discuss
              </button>
            </div>
          )}

          <div className="rl-fb-thread" data-no-jump>
            <CommentThread
              sessionId={sessionId}
              comment={c}
              backend={backend}
              hideEntry
              discussNonce={discussNonce}
              onHasDiscussion={setHasDiscussion}
              autoDiscuss={autoDiscuss}
              onAutoDiscussConsumed={onAutoDiscussConsumed}
              autoOpen={autoOpen}
              onAutoOpenConsumed={onAutoOpenConsumed}
            />
          </div>
        </>
      )}
    </article>
  );
}

/** The note itself: the body as markdown, or an edit's word-level change. */
function Note({ comment: c }: { comment: Comment }) {
  const body = (c.body ?? "").trim();
  return (
    <div className="rl-fb-note">
      {c.edit && (
        <div className="rl-fb-edit-preview">
          {compactEditPreview(c.edit.original, c.edit.revised).map((part, i) =>
            part.kind === "delete" ? (
              <del key={i}>{part.text}</del>
            ) : part.kind === "insert" ? (
              <ins key={i}>{part.text}</ins>
            ) : (
              <span key={i}>{part.text}</span>
            ),
          )}
        </div>
      )}
      {body && body !== "(edit)" ? <MarkdownView body={body} /> : !c.edit && noteText(c)}
    </div>
  );
}

// ── The header row ──────────────────────────────────────────────────────────

/** The panel's two tabs: the conversation, or the review. */
export type PanelTab = "chat" | "feedback";

export interface FeedbackTabsProps {
  tab: PanelTab;
  onTab: (tab: PanelTab) => void;
  /** Threads listed. */
  count: number;
  /** Every thread has its answer. */
  allResolved: boolean;
  /** Decisions waiting on you (lib/reviewScope `waitsOnYou`): the header's
   *  amber "N to review" in place of "All resolved". */
  waiting?: number;
}

/** The right panel's 48px header: "Chat" / "Feedback 16" … "All resolved".
 *  The stage renders it once above both tabs. */
export function FeedbackTabs({ tab, onTab, count, allResolved, waiting = 0 }: FeedbackTabsProps) {
  return (
    <div className="rl-fb-tabs" role="tablist" aria-label="Plan panel">
      <button
        type="button"
        role="tab"
        className="rl-fb-tab"
        aria-selected={tab === "chat"}
        onClick={() => onTab("chat")}
      >
        Chat
      </button>
      <button
        type="button"
        role="tab"
        className="rl-fb-tab"
        aria-selected={tab === "feedback"}
        onClick={() => onTab("feedback")}
      >
        Feedback
        {count > 0 && <span className="rl-fb-tab-count">{count}</span>}
      </button>
      {waiting > 0 ? (
        <button type="button" className="rl-fb-tabs-status is-waiting" onClick={() => onTab("feedback")}>
          {waiting} to review
        </button>
      ) : (
        allResolved && <span className="rl-fb-tabs-status">All resolved</span>
      )}
    </div>
  );
}

// ── The composer ────────────────────────────────────────────────────────────

/** What the composer anchors to when text is selected in the plan (App's
 *  `selection`). */
export type FeedbackSelection = Pick<SelectionState, "anchorId" | "text" | "charStart" | "charEnd" | "subBlockId">;

export interface FeedbackComposerProps {
  session: ReviewSession;
  /** A selection in the plan: the note anchors there. Without one it is a
   *  note on the plan as a whole (its first section). */
  selection?: FeedbackSelection | null;
  /** Called once a selection's note is saved, so the stage can drop it. */
  onClearSelection?: () => void;
  /** The model chip's words, from the live catalog the conversation's
   *  composer reads ("Opus 4.7 · High"). Absent: read off the session. */
  modelLabel?: string | null;
  /** Save the note. Absent: `add_comment`, as App's `submitComment` sends it
   *  — the stage can pass `submitComment` itself. */
  onSubmit?: (request: NewCommentRequest) => unknown;
}

/** "Select text in the plan, or type feedback…" — a note that rides the next
 *  Send like any mark. Notes land on the latest revision (where the backend
 *  adds every comment), whichever version the panel shows. */
export function FeedbackComposer({ session, selection = null, onClearSelection, modelLabel, onSubmit }: FeedbackComposerProps) {
  const [draft, setDraft] = useFeedbackDraft(feedbackDraftKey("composer", session.sessionId, selection?.anchorId, selection?.subBlockId, selection?.charStart, selection?.charEnd, selection?.text), "");
  const [sending, setSending] = useState(false);
  const [focused, setFocused] = useState(false);
  const frame = useRef<HTMLDivElement>(null);
  const field = useAutoGrow<HTMLTextAreaElement>(draft);
  // Dictated into like every composer (deviation 2): "send it" sends, as
  // Enter does, and words said as it closes are kept in its draft.
  const dictation = useDictationComposer(frame, { send: true, polish: true, keep: (add) => setDraft(add) }, field);
  const latest = session.revisions[session.revisions.length - 1] ?? null;
  const sections = latest?.sections ?? [];
  const anchorLabel = useMemo(
    () =>
      selection
        ? createAnchorDisplay(sections).label({
            anchorId: selection.anchorId,
            selection: { quotedText: selection.text, subBlockId: selection.subBlockId },
          })
        : null,
    [selection, sections],
  );
  const chip = modelLabel ?? sessionModelLabel(session);

  const submit = async () => {
    const body = draft.trim();
    if (!body || sending) return;
    const anchorId = selection?.anchorId || sections[0]?.anchorId || "A";
    const request: NewCommentRequest = {
      type: "feedback",
      anchorId,
      blockId: blockIdByAnchorId(sections).get(anchorId),
      body,
      selection:
        selection && selection.charEnd > selection.charStart
          ? {
              charStart: selection.charStart,
              charEnd: selection.charEnd,
              quotedText: selection.text,
              subBlockId: selection.subBlockId,
            }
          : undefined,
    };
    setSending(true);
    try {
      const result = await (onSubmit ? onSubmit(request) : invoke("add_comment", { sessionId: session.sessionId, request }));
      if (result === false) return;
      setDraft(current => current === draft ? "" : current);
      onClearSelection?.();
    } catch (err) {
      console.error("failed to add feedback", err);
    } finally {
      setSending(false);
    }
  };

  return (
    <div
      ref={frame}
      className={focused ? "rl-fb-composer rl-glass rl-glass-sheet is-focused" : "rl-fb-composer rl-glass rl-glass-sheet"}
      onMouseDown={(e) => {
        // The whole box is the field: a press on its padding puts the caret in.
        if (e.target === e.currentTarget) {
          e.preventDefault();
          field.current?.focus();
        }
      }}
    >
      {anchorLabel && (
        <span className="rl-fb-composer-anchor" title={`On “${selection?.text ?? ""}”`}>
          {anchorLabel}
        </span>
      )}
      <div className="rl-fb-composer-field">
        {!draft && (
          <span className="rl-fb-composer-hint" aria-hidden>
            {selection ? "Type feedback on the selection…" : "Select text in the plan, or type feedback…"}
          </span>
        )}
        <textarea
          ref={field}
          rows={1}
          value={draft}
          aria-label="Feedback"
          placeholder={selection ? "Type feedback on the selection…" : "Select text in the plan, or type feedback…"}
          onChange={(e) => setDraft(e.target.value)}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void submit();
            }
          }}
        />
      </div>
      {chip && <span className="rl-fb-composer-model">{chip}</span>}
      {draft.trim() ? (
        <button
          type="button"
          className="rl-fb-composer-button is-send"
          aria-label="Add feedback"
          title="Add feedback (↵)"
          disabled={sending}
          onClick={() => void submit()}
        >
          <ArrowUp size={15} aria-hidden />
        </button>
      ) : (
        <button
          type="button"
          className={dictation.listening ? "rl-fb-composer-button is-listening" : "rl-fb-composer-button"}
          aria-label={dictation.listening ? "Stop dictating" : "Dictate feedback"}
          aria-pressed={dictation.listening}
          title={dictation.listening ? "Stop dictating" : "Dictate feedback"}
          onClick={dictation.toggle}
        >
          <Mic size={15} aria-hidden />
        </button>
      )}
    </div>
  );
}

/** "Opus 4.5 · High" from what the session recorded: the model id made
 *  readable ("claude-opus-4-5" → "Opus 4.5") and the effort, or just the
 *  harness when neither was recorded. The stage's `modelLabel` (the live
 *  catalog's display name) is preferred over this. */
export function sessionModelLabel(session: Pick<ReviewSession, "model" | "effort" | "backend">): string {
  const parts: string[] = [];
  const model = (session.model ?? "").trim();
  if (model) parts.push(readableModel(model));
  else parts.push(agentLabelFor(session.backend));
  const effort = (session.effort ?? "").trim();
  if (effort) parts.push(effort.charAt(0).toUpperCase() + effort.slice(1));
  return parts.join(" · ");
}

function readableModel(id: string): string {
  const short = shortModel(id).replace(/\[1m\]$/i, "");
  // "opus-4-5" → "Opus 4.5"; anything else ("GPT-5.6-Sol", an alias) as is.
  const m = /^([a-z]+)-(\d+(?:-\d+)*)$/i.exec(short);
  if (!m) return short.charAt(0).toUpperCase() + short.slice(1);
  return `${m[1].charAt(0).toUpperCase()}${m[1].slice(1)} ${m[2].replace(/-/g, ".")}`;
}
