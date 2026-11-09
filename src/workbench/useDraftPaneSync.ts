// SPDX-License-Identifier: Apache-2.0
import { useEffect, useRef } from "react";
import type { Pane, SessionKey } from "./model";

/** Pane navigation wins over stale global selection. Only a document pick
 * while the same pane remains selected may write back into that pane. */
export function useDraftPaneSync(key: SessionKey, pane: Pane<"drafter"> | null, draftId: string | null, selectDraft: (id: string) => void, writePane: (key: SessionKey, paneId: string, draftId: string) => void) {
  const previous = useRef<{ key: SessionKey; paneId?: string; paneDraft?: string; draftId: string | null } | null>(null);
  useEffect(() => {
    const before = previous.current;
    previous.current = { key, paneId: pane?.id, paneDraft: pane?.data.draftId, draftId };
    if (!pane) return;
    const arriving = !before || before.key !== key || before.paneId !== pane.id || before.paneDraft !== pane.data.draftId;
    if (arriving && pane.data.draftId) {
      if (pane.data.draftId !== draftId) selectDraft(pane.data.draftId);
    } else if (draftId && pane.data.draftId !== draftId && (arriving || before?.draftId !== draftId)) {
      writePane(key, pane.id, draftId);
    }
  }, [key, pane, draftId, selectDraft, writePane]);
}
