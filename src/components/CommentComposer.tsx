// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
import { useEffect, useMemo, useState } from "react";
import type {
  CommentScope,
  CommentType,
  NewCommentRequest,
  Section,
} from "../types";
import { createAnchorDisplay } from "../lib/anchorDisplay";
import { feedbackDraftKey, useFeedbackDraft } from "../hooks/useFeedbackDraft";
import { useAutoGrow } from "../hooks/useAutoGrow";
import { useAttachmentCapture } from "../hooks/useAttachmentCapture";
import { useDictationComposer } from "../lib/dictationComposer";
import { AnchorPill } from "./AnchorPill";
import { AttachmentChips } from "./AttachmentChips";

interface CommentComposerProps {
  type: CommentType;
  /** The session this comment belongs to — scopes where attachments are
   *  copied (`<app_data_dir>/attachments/<session_id>/`). */
  sessionId: string;
  anchorId: string;
  selectedText: string;
  /** Block-relative character range of the selection at the moment compose
   *  began. Persisted with the comment so the editor can paint a persistent
   *  highlight and click-bridge it with the card. */
  charStart: number;
  charEnd: number;
  /** Sub-block sidecar id (`blk-X.s3.w2-w4` style) when the selection
   *  landed on whole-unit boundaries. Stored on the comment as the
   *  primary, reflow-stable anchor; char offsets stay as the fallback. */
  subBlockId?: string;
  /** Initial value for the "Revised" field of an edit. Empty string = a
   *  cross-out (delete the span); the composer opens ready to save it.
   *  Undefined defaults the field to the selected text (a normal edit). */
  presetRevised?: string;
  /** The revision's sections. In the flow shell the anchor then reads as the
   *  plan names it ("§1 · step 3"), not by its position ("§A.1.p1"). */
  sections?: readonly Section[];
  onCancel: () => void;
  /** `discuss`: the comment was SENT — save it and start its discussion in
   *  the same press. False for the quiet "Save" (⌥⌘⏎) and for every edit. */
  onSubmit: (request: NewCommentRequest, opts: { discuss: boolean }) => Promise<void | boolean>;
}

const TYPE_LABELS: Record<CommentType, string> = {
  edit: "Edit",
  feedback: "Feedback",
  question: "Question",
  "block-insert": "Block inserted",
  "block-delete": "Block deleted",
  "block-move": "Block moved",
};

const TYPE_COLORS: Record<CommentType, string> = {
  edit: "var(--color-info)",
  feedback: "var(--color-warning)",
  question: "var(--color-success)",
  "block-insert": "var(--color-success)",
  "block-delete": "var(--color-ink-muted)",
  "block-move": "var(--color-info)",
};

// Shared sizing for the auto-grown composer textareas: no manual resize handle
// or inner scrollbar (the hook owns height), a `minEm`-line floor for breathing
// room, and a viewport-relative cap past which the box finally scrolls.
function growStyle(minEm: number): React.CSSProperties {
  return {
    resize: "none",
    overflowY: "auto",
    minHeight: `${minEm}em`,
    maxHeight: "50vh",
  };
}

export function CommentComposer({
  type,
  sessionId,
  anchorId,
  selectedText,
  charStart,
  charEnd,
  subBlockId,
  presetRevised,
  sections,
  onCancel,
  onSubmit,
}: CommentComposerProps) {
  const anchorLabel = useMemo(
    () =>
      sections
        ? createAnchorDisplay(sections).label({ anchorId, selection: { quotedText: selectedText, subBlockId } })
        : null,
    [sections, anchorId, selectedText, subBlockId],
  );
  const key = feedbackDraftKey("selection", sessionId, anchorId, subBlockId, charStart, charEnd, selectedText, type, presetRevised);
  const [body, setBody, clearBody] = useFeedbackDraft(`${key}.body`, "");
  const [scope, setScope, clearScope] = useFeedbackDraft<CommentScope>(`${key}.scope`, "local");
  const [revised, setRevised, clearRevised] = useFeedbackDraft(`${key}.revised`, presetRevised ?? selectedText);
  const [saving, setSaving] = useState(false);
  // Auto-grow the composer fields so a multi-line selection opens fully sized —
  // no cramped inner scroll. `revisedRef` fits the "Revised" edit field to the
  // highlighted text on mount; `bodyRef` grows whichever body/note field the
  // active `type` renders. A `minHeight` floor gives short edits breathing room
  // and a `maxHeight` cap keeps a huge selection from swallowing the pane.
  const revisedRef = useAutoGrow<HTMLTextAreaElement>(revised);
  const bodyRef = useAutoGrow<HTMLTextAreaElement>(body);
  // Drag a screenshot onto the composer, or ⌘V one in: "make it look like
  // this" is the feedback this unlocks.
  const files = useAttachmentCapture(sessionId, key);
  // Dictated into (the hold key): its fields keep the words, polished.
  useDictationComposer(files.hostRef, { polish: true });
  // A cross-out: the composer was opened pre-set to delete the span.
  const isCrossOut = presetRevised === "";

  useEffect(() => {
    // The edit card focuses "Revised" (the highlighted text); the others focus
    // their single body field.
    (type === "edit" ? revisedRef.current : bodyRef.current)?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // An edit submits when the revised text differs from the original — including
  // an empty revised (a deletion / cross-out).
  const canSubmit =
    type === "edit" ? revised !== selectedText : body.trim().length > 0;

  // Questions and feedback are SENT: saved and discussed in one press. An edit
  // is its own whole message, so it only ever saves.
  const sends = type !== "edit";

  const submit = async (discuss: boolean = sends) => {
    if (!canSubmit || saving) return;
    setSaving(true);
    try {
      // Every selection-originated comment carries its block-relative range
      // — paints the persistent highlight and powers card↔doc focus
      // bridging. `charEnd > charStart` is a sanity gate so a zero-width
      // selection (shouldn't happen here, but defensively) doesn't request
      // an empty highlight.
      const selection =
        charEnd > charStart
          ? { charStart, charEnd, quotedText: selectedText, subBlockId }
          : undefined;
      // Omitted entirely when empty, so a comment without files serializes
      // exactly as it did before attachments existed.
      const attachments =
        files.attachments.length > 0 ? files.attachments : undefined;
      const req: NewCommentRequest =
        type === "edit"
          ? {
              type,
              anchorId,
              body: body.trim() || "(edit)",
              edit: { original: selectedText, revised: revised.trim() },
              selection,
              attachments,
            }
          : type === "feedback"
            ? {
                type,
                anchorId,
                scope,
                body: body.trim(),
                selection,
                attachments,
              }
            : { type, anchorId, body: body.trim(), selection, attachments };
      const result = await onSubmit(req, { discuss: sends && discuss });
      if (result === false) return;
      clearBody(); clearScope(); clearRevised(); files.clear();
    } finally {
      setSaving(false);
    }
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      // ⌥⌘⏎ saves without starting a discussion — for feedback you only mean
      // to batch into the next Revise.
      void submit(!e.altKey);
    } else if (e.key === "Escape") {
      e.preventDefault();
      onCancel();
    }
  };

  return (
    <div
      // The drop target: a file dropped anywhere on this card attaches to it
      // (see useAttachmentCapture).
      ref={files.hostRef}
      className="rounded-md border p-3"
      style={{
        borderColor: TYPE_COLORS[type],
        background: "var(--color-bg-elevated)",
        outline: files.dragOver ? "2px dashed var(--color-info)" : undefined,
        outlineOffset: "2px",
      }}
      onKeyDown={onKeyDown}
    >
      <div className="flex items-center justify-between mb-2">
        <div className="flex items-center gap-2">
          <span
            style={{
              fontSize: "11px",
              fontWeight: 600,
              color: TYPE_COLORS[type],
              textTransform: "uppercase",
              letterSpacing: "0.05em",
            }}
          >
            {TYPE_LABELS[type]}
          </span>
          {anchorLabel ? <span className="rl-composer-anchor">{anchorLabel}</span> : <AnchorPill anchorId={anchorId} />}
        </div>
        <button
          type="button"
          onClick={onCancel}
          className="text-xs opacity-60 hover:opacity-100"
          style={{ color: "var(--color-ink-muted)" }}
          title="Cancel (Esc)"
          aria-label="Cancel"
          aria-keyshortcuts="Escape"
        >
          ✕
        </button>
      </div>

      {type === "edit" && (
        <div className="mb-2">
          <Label>Original</Label>
          <div
            className="font-serif rounded-sm border px-2 py-1 mb-2"
            style={{
              borderColor: "var(--color-rule)",
              background: "var(--color-paper)",
              color: "var(--color-ink-muted)",
              fontSize: "13px",
              lineHeight: 1.4,
            }}
          >
            {selectedText}
          </div>
          <Label>{isCrossOut ? "Revised (empty = delete)" : "Revised"}</Label>
          <textarea
            ref={revisedRef}
            value={revised}
            onChange={(e) => setRevised(e.target.value)}
            className="w-full font-serif rounded-sm border px-2 py-1"
            style={{
              borderColor: "var(--color-rule)",
              fontSize: "13px",
              lineHeight: 1.4,
              ...growStyle(4.5),
            }}
          />
          <Label className="mt-2">Note (optional)</Label>
          <textarea
            ref={bodyRef}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            onPaste={files.onPaste}
            placeholder="Optional context for the editor"
            className="w-full rounded-sm border px-2 py-1"
            style={{
              borderColor: "var(--color-rule)",
              fontSize: "12px",
              ...growStyle(2.4),
            }}
          />
        </div>
      )}

      {type === "feedback" && (
        <div className="mb-2">
          <div className="flex items-center gap-1 mb-2">
            <ScopeToggle
              active={scope === "local"}
              onClick={() => setScope("local")}
              label="local"
              hint="contained to this section"
            />
            <ScopeToggle
              active={scope === "structural"}
              onClick={() => setScope("structural")}
              label="structural"
              hint="may affect other sections"
            />
          </div>
          <textarea
            ref={bodyRef}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            onPaste={files.onPaste}
            placeholder="What's the feedback?"
            className="w-full rounded-sm border px-2 py-1"
            style={{
              borderColor: "var(--color-rule)",
              fontSize: "13px",
              lineHeight: 1.4,
              ...growStyle(4.5),
            }}
          />
        </div>
      )}

      {type === "question" && (
        <div className="mb-2">
          <textarea
            ref={bodyRef}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            onPaste={files.onPaste}
            placeholder="What do you want to ask?"
            className="w-full rounded-sm border px-2 py-1"
            style={{
              borderColor: "var(--color-rule)",
              fontSize: "13px",
              lineHeight: 1.4,
              ...growStyle(3.6),
            }}
          />
        </div>
      )}

      {/* Attachments. The chips only appear once something is captured, so an
          ordinary text comment looks exactly as it always did; while empty, the
          "Drop to attach" overlay shows the gesture at the moment it matters
          (⌘V paste needs no hint). */}
      {files.attachments.length > 0 ? (
        <AttachmentChips attachments={files.attachments} onRemove={files.remove} />
      ) : (
        files.dragOver && (
          <div
            className="rounded-sm border border-dashed mt-2 px-2 py-3 text-center"
            style={{
              borderColor: "var(--color-info)",
              color: "var(--color-info)",
              fontSize: "11px",
            }}
          >
            Drop to attach
          </div>
        )
      )}
      {files.busy && (
        <div
          className="mt-1"
          style={{ fontSize: "11px", color: "var(--color-ink-muted)" }}
        >
          Attaching…
        </div>
      )}
      {files.error && (
        <div
          className="mt-1 flex items-start gap-2"
          style={{ fontSize: "11px", color: "var(--color-warning)" }}
        >
          <span className="flex-1">{files.error}</span>
          <button
            type="button"
            onClick={files.dismissError}
            style={{ cursor: "pointer" }}
            aria-label="Dismiss attachment error"
          >
            ✕
          </button>
        </div>
      )}

      {/* Just the buttons: each shortcut lives on the control it triggers (the
          glyph on the primary, ⌥⌘⏎ in Save's tooltip, Esc on the ✕), so the
          footer stays one line in the narrow sidebar. */}
      <div className="flex items-center justify-end gap-2 mt-2">
        {sends && (
          <button
            type="button"
            onClick={() => void submit(false)}
            disabled={!canSubmit || saving}
            className="rl-composer-save whitespace-nowrap disabled:opacity-40"
            title="Save it for the next Revise without starting a discussion (⌥⌘⏎)"
            aria-keyshortcuts="Alt+Meta+Enter"
            style={{ fontSize: "11px" }}
          >
            Save
          </button>
        )}
        <button
          type="button"
          onClick={() => void submit()}
          disabled={!canSubmit || saving}
          className="whitespace-nowrap rounded px-3 py-1 font-medium disabled:opacity-40"
          aria-keyshortcuts="Meta+Enter"
          style={{
            background: TYPE_COLORS[type],
            color: "var(--color-on-accent)",
            fontSize: "12px",
          }}
        >
          {saving ? (
            sends ? "Sending…" : "Saving…"
          ) : (
            <>
              {sends ? "Send" : "Save"}
              <span
                aria-hidden="true"
                className="ml-1.5"
                style={{ fontSize: "10px", opacity: 0.6 }}
              >
                ⌘⏎
              </span>
            </>
          )}
        </button>
      </div>
    </div>
  );
}

function Label({
  children,
  className = "",
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={`${className}`}
      style={{
        fontSize: "10px",
        fontWeight: 600,
        textTransform: "uppercase",
        letterSpacing: "0.06em",
        color: "var(--color-ink-muted)",
        marginBottom: "2px",
      }}
    >
      {children}
    </div>
  );
}

function ScopeToggle({
  active,
  onClick,
  label,
  hint,
}: {
  active: boolean;
  onClick: () => void;
  label: string;
  hint: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={hint}
      className="px-2 py-0.5 rounded-sm font-mono"
      style={{
        fontSize: "11px",
        background: active ? "var(--color-anchor-bg)" : "transparent",
        color: active ? "var(--color-ink)" : "var(--color-ink-muted)",
        border: active
          ? "1px solid var(--color-rule)"
          : "1px solid transparent",
      }}
    >
      {label}
    </button>
  );
}
