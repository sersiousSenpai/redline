// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
import { useCallback, useEffect, useRef, useState } from "react";
import { useFeedbackDraft } from "./useFeedbackDraft";
import { importFile, savePasted } from "../lib/attachmentCapture";
import { clipboardFiles } from "../lib/clipboardFiles";
import { registerFileDropTarget } from "../lib/nativeFileDrop";
import type { CommentAttachment } from "../types";

/** Drag-and-drop + paste capture for a composer, backed by the two Rust
 *  commands that copy the file into app data.
 *
 *  **HTML5 `onDrop` never fires in this app** — Tauri swallows OS file drops
 *  at the webview. The host element registers with the drop router
 *  (`lib/nativeFileDrop`) instead, which hands over real absolute paths —
 *  exactly what we want to copy from — when this composer is the topmost
 *  drop target under the pointer.
 *
 *  Pasted files have no path at all (they're clipboard bytes), so they take the
 *  base64 route instead.
 */
export function useAttachmentCapture(sessionId: string, draftKey?: string) {
  const [localAttachments, setLocalAttachments] = useState<CommentAttachment[]>([]);
  const [savedAttachments, setSavedAttachments] = useFeedbackDraft<CommentAttachment[]>(`${draftKey}.attachments`, []);
  const attachments = draftKey ? savedAttachments : localAttachments;
  const setAttachments = draftKey ? setSavedAttachments : setLocalAttachments;
  const [error, setError] = useState<string | null>(null);
  /** True while a drop is being copied — the drop zone shows it's working. */
  const [busy, setBusy] = useState(false);
  const hostRef = useRef<HTMLDivElement | null>(null);
  /** Highlight the drop zone while a drag hovers over it. */
  const [dragOver, setDragOver] = useState(false);

  const add = useCallback((a: CommentAttachment) => {
    setAttachments((prev) =>
      // The same file dropped twice is one attachment, not two.
      prev.some((p) => p.path === a.path) ? prev : [...prev, a],
    );
  }, [setAttachments]);

  const remove = useCallback((path: string) => {
    // The copy in app data is deliberately left on disk: the comment may
    // already reference it, and orphans are swept when the session is deleted.
    setAttachments((prev) => prev.filter((a) => a.path !== path));
  }, [setAttachments]);

  const clear = useCallback(() => {
    const sent = new Set(attachments.map(attachment => attachment.path));
    setAttachments(current => current.filter(attachment => !sent.has(attachment.path)));
  }, [attachments, setAttachments]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    return registerFileDropTarget(
      host,
      (paths) => {
        setBusy(true);
        setError(null);
        void (async () => {
          for (const srcPath of paths) {
            try {
              add(await importFile(sessionId, srcPath));
            } catch (e) {
              setError(String(e));
            }
          }
          setBusy(false);
        })();
      },
      setDragOver,
    );
  }, [sessionId, add]);

  /** `onPaste` for the composer's textarea: pick up clipboard files/images. */
  const onPaste = useCallback(
    (e: React.ClipboardEvent) => {
      const files = clipboardFiles(e.clipboardData);
      if (files.length === 0) return;
      // Only swallow the paste once we know there's a file on the clipboard —
      // pasting text into the composer must keep working normally.
      e.preventDefault();
      setBusy(true);
      setError(null);
      void (async () => {
        for (const f of files) {
          try {
            add(await savePasted(sessionId, f));
          } catch (err) {
            setError(String(err));
          }
        }
        setBusy(false);
      })();
    },
    [sessionId, add],
  );

  return {
    attachments,
    setAttachments,
    remove,
    clear,
    onPaste,
    hostRef,
    dragOver,
    busy,
    error,
    dismissError: () => setError(null),
  };
}
