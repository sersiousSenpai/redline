// SPDX-License-Identifier: Apache-2.0
import { useEffect, useState, type MutableRefObject } from "react";
import { MarkdownView } from "../../components/MarkdownView";
import { loadDraftDoc } from "../../lib/bookshelf";
import { readDrafterShadow, type DrafterSessionEntry } from "../../lib/drafterCache";

/** Secondary draft panes never mount an editor or register shared save/rail
 * callbacks. Each preview is keyed to its own artifact, not App's selection. */
export default function DraftPreview({ draftId, cache, visible, onEdit }: {
  draftId: string;
  cache: MutableRefObject<Map<string, DrafterSessionEntry>>;
  visible: boolean;
  onEdit: () => void;
}) {
  const [result, setResult] = useState<{ id: string; markdown?: string; error?: string } | null>(null);
  const cached = cache.current.get(draftId);
  useEffect(() => {
    if (!visible || !draftId) return;
    let cancelled = false;
    void (async () => {
      // Read after outgoing editor cleanup, which flushes its freshest cache.
      const entry = cache.current.get(draftId);
      const shadow = readDrafterShadow(draftId);
      if (shadow && (!entry || shadow.at >= entry.at)) return shadow.markdown;
      if (entry) {
        try {
          const [{ planSchema }, { planDocToMarkdown }] = await Promise.all([import("../../editor/markdown/schema"), import("../../editor/markdown/serializer")]);
          return planDocToMarkdown(planSchema().nodeFromJSON(entry.json));
        } catch { /* An older schema can still show the durable markdown. */ }
      }
      return (await loadDraftDoc(draftId)).docMarkdown;
    })().then(markdown => { if (!cancelled) setResult({ id: draftId, markdown }); }, error => { if (!cancelled) setResult({ id: draftId, error: String(error) }); });
    return () => { cancelled = true; };
  }, [draftId, visible, cache, cached]);
  const own = result?.id === draftId ? result : null;
  return <section className="rl-draft-preview" aria-label="Draft preview" data-draft-id={draftId}>
    <header><span>Read-only draft</span><button type="button" onClick={onEdit}>Edit draft</button></header>
    <div className="rl-draft-preview-body">
      {own?.error ? <p role="alert">Could not load this draft: {own.error}</p> : own?.markdown !== undefined ? <MarkdownView body={own.markdown} room rich /> : <p>{draftId ? "Loading draft…" : "Select a draft to begin."}</p>}
    </div>
  </section>;
}
