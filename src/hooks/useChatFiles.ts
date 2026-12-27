// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
import { useEffect, useRef, useState, type ClipboardEvent, type RefObject } from "react";
import { useFileDropTarget } from "./useFileDropTarget";
import { clipboardFiles } from "../lib/clipboardFiles";
import type { FileKeeper } from "../lib/attachmentCapture";

/** Files given to a chat, by a drop anywhere on `area` or a paste into its
 *  box: kept by Redline (`attachmentCapture`, loaded on the first one) and
 *  handed to `add` as paths. A send while one is still being saved waits for
 *  it, so ⌘V then ⏎ never leaves the picture behind; one that can't be saved
 *  leaves the message in the box, with the reason. */
export function useChatFiles<How = string>({ area, keeper, add, send, enabled, onHover }: {
  area: RefObject<HTMLElement | null>;
  keeper: FileKeeper;
  add: (paths: string[]) => void | Promise<void>;
  /** `how` is what the waiting send passed to `hold`: a plan stays a plan, and
   *  a question stays about its page. */
  send: (how?: How) => void;
  enabled?: boolean;
  onHover?: (over: boolean) => void;
}) {
  const saving = useRef(0);
  const [settled, setSettled] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const held = useRef<{ how?: How } | null>(null);
  const now = useRef({ keeper, add, send });
  now.current = { keeper, add, send };
  const keep = (dropped: string[], pasted: File[] = []) => {
    saving.current += 1;
    void import("../lib/attachmentCapture")
      .then((m) => m.keepFiles(now.current.keeper, dropped, pasted))
      .then(async (kept) => { await now.current.add(kept.paths); setError(kept.error); if (kept.error) held.current = null; })
      .catch((e) => { setError(String(e)); held.current = null; })
      .then(() => { saving.current -= 1; setSettled((n) => n + 1); });
  };
  useFileDropTarget(area, keep, enabled, onHover);
  useEffect(() => {
    if (saving.current || !held.current) return;
    const { how } = held.current;
    held.current = null;
    now.current.send(how);
  }, [settled]);
  return {
    keep,
    error,
    /** True while a send has to wait; it then goes on its own. */
    hold: (how?: How) => !!(held.current = saving.current > 0 ? { how } : null),
    onPaste: (e: ClipboardEvent) => {
      const files = clipboardFiles(e.clipboardData);
      if (!files.length) return;
      e.preventDefault();
      keep([], files);
    },
  };
}
