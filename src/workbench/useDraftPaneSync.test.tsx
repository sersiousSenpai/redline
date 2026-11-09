// SPDX-License-Identifier: Apache-2.0
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { useDraftPaneSync } from "./useDraftPaneSync";
import type { Pane } from "./model";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
it("restores pane identity on mount/tab switches, and writes only deliberate picks in the same pane", async () => {
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  const panes: Record<string, Pane<"drafter">> = { a: { id: "a", kind: "drafter", data: { draftId: "A" } }, b: { id: "b", kind: "drafter", data: { draftId: "B" } } };
  const writes: string[] = [];
  let pick!: (id: string) => void, focus!: (id: string) => void, selected = "";
  function Harness() {
    const [current, setCurrent] = useState("b"), [draft, setDraft] = useState("A");
    const [, update] = useState(0);
    pick = setDraft; focus = setCurrent; selected = draft;
    useDraftPaneSync("home", panes[current], draft, setDraft, (_key, paneId, draftId) => {
      writes.push(`${paneId}:${draftId}`); panes[paneId] = { ...panes[paneId], data: { draftId } }; update(n => n + 1);
    });
    return null;
  }
  try {
    await act(async () => root.render(<Harness />));
    expect(selected).toBe("B"); expect(writes).toEqual([]);
    await act(async () => { pick("C"); focus("a"); });
    expect(selected).toBe("A"); expect(writes).toEqual([]);
    await act(async () => pick("D"));
    expect(writes).toEqual(["a:D"]);
    await act(async () => focus("b"));
    expect(selected).toBe("B"); expect(panes.a.data.draftId).toBe("D");
    expect(panes.b.data.draftId).toBe("B"); expect(writes).toEqual(["a:D"]);
  } finally { await act(async () => root.unmount()); host.remove(); }
});

it("binds an initially empty pane after the normal new-document flow mints its id", async () => {
  const host = document.createElement("div"), root = createRoot(host);
  let minted!: (id: string) => void;
  let pane: Pane<"drafter"> = { id: "new-pane", kind: "drafter", data: { draftId: "" } };
  const writes: string[] = [];
  function NewDraft() {
    const [draftId, setDraftId] = useState<string | null>(null);
    const [, refresh] = useState(0);
    minted = setDraftId;
    useDraftPaneSync("home", pane, draftId, setDraftId, (_key, paneId, id) => {
      writes.push(`${paneId}:${id}`); pane = { ...pane, data: { draftId: id } }; refresh(n => n + 1);
    });
    return null;
  }
  try {
    await act(async () => root.render(<NewDraft />));
    expect(writes).toEqual([]);
    await act(async () => minted("new-document"));
    expect(writes).toEqual(["new-pane:new-document"]);
    expect(pane.data.draftId).toBe("new-document");
  } finally { await act(async () => root.unmount()); }
});
