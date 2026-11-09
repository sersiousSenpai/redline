// SPDX-License-Identifier: Apache-2.0
import { act } from "react";
import { createRoot } from "react-dom/client";
import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import type { DrafterSessionEntry } from "../../lib/drafterCache";
const mocks = vi.hoisted(() => ({ load: vi.fn() }));
vi.mock("../../lib/bookshelf", () => ({ loadDraftDoc: mocks.load }));
vi.mock("../../components/MarkdownView", () => ({ MarkdownView: ({ body }: { body: string }) => <article>{body}</article> }));
vi.mock("../../editor/markdown/schema", () => ({ planSchema: () => ({ nodeFromJSON: (json: unknown) => json }) }));
vi.mock("../../editor/markdown/serializer", () => ({ planDocToMarkdown: (json: { text?: string }) => json.text ?? "" }));
import DraftPreview from "./DraftPreview";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
it("renders two independent documents and edits only the requested pane", async () => {
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  const cache = { current: new Map<string, DrafterSessionEntry>() }, editA = vi.fn(), editB = vi.fn();
  const resolve = new Map<string, (doc: { docMarkdown: string }) => void>();
  mocks.load.mockImplementation((id: string) => new Promise(done => resolve.set(id, done)));
  try {
    await act(async () => root.render(<><DraftPreview draftId="A" cache={cache} visible onEdit={editA} /><DraftPreview draftId="B" cache={cache} visible onEdit={editB} /></>));
    await act(async () => { resolve.get("B")!({ docMarkdown: "Bravo" }); resolve.get("A")!({ docMarkdown: "Alpha" }); });
    expect(host.querySelector('[data-draft-id="A"] article')?.textContent).toBe("Alpha");
    expect(host.querySelector('[data-draft-id="B"] article')?.textContent).toBe("Bravo");
    await act(async () => host.querySelector<HTMLButtonElement>('[data-draft-id="B"] button')!.click());
    expect(editB).toHaveBeenCalledOnce(); expect(editA).not.toHaveBeenCalled();
    expect(host.querySelector('[contenteditable], textarea')).toBeNull();
  } finally { await act(async () => root.unmount()); host.remove(); }
});
it("prefers the outgoing draft's cached edits over a stale database snapshot", async () => {
  const host = document.createElement("div"); const root = createRoot(host);
  const cache = { current: new Map<string, DrafterSessionEntry>([["cached", { json: { type: "doc", text: "Unsaved own draft" }, projectPath: null, at: Date.now() }]]) };
  mocks.load.mockClear();
  try {
    await act(async () => root.render(<DraftPreview draftId="cached" cache={cache} visible onEdit={() => {}} />));
    for (let n = 0; n < 10 && !host.querySelector("article"); n++) await act(async () => { await new Promise(done => setTimeout(done, 1)); });
    expect(host.querySelector("article")?.textContent).toBe("Unsaved own draft");
    expect(mocks.load).not.toHaveBeenCalled();
  } finally { await act(async () => root.unmount()); }
});
it("App grants the full editor only to the focused pane matching global identity", () => {
  const app = readFileSync("src/App.tsx", "utf8");
  const render = app.slice(app.indexOf('case "drafter":', app.indexOf('const renderPane')));
  expect(render).toContain('!ctx.active || !ctx.focused || (pane.data.draftId || null) !== drafterDraftId');
  expect(render.indexOf("<DraftPreview draftId={pane.data.draftId}")).toBeLessThan(render.indexOf("<DrafterPane"));
});
