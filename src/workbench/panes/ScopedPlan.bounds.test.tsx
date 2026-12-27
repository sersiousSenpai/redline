// SPDX-License-Identifier: Apache-2.0
import { act, createRef, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { PlanBodyProps } from "./plan";
import type { PlanPaneProps } from "../../components/plan/PlanPane";
import type { ReviewSession } from "../../types";
import { ScopedPlan } from "./ScopedPlan";
import { useObservedRef } from "../../hooks/useObservedRef";
const fixture = vi.hoisted(() => ({ session: (id: string) => ({ sessionId: id, revisions: [{ versionNumber: 1, rawPlanMarkdown: id, sections: [], comments: [] }] }) }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: async (_: string, args: { id: string }) => fixture.session(args.id) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("./plan", () => ({
  PlanBody: (props: PlanBodyProps) => <div data-session={props.activeId} ref={props.docScrollerRef}><article ref={props.documentRef}>{props.latest?.rawPlanMarkdown}</article></div>,
  loadPlanPane: async () => ({ default: (props: PlanPaneProps) => <section>{props.children}</section> }),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
it("hands global refs between retained panes in either order without replacing their scrollers", async () => {
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  const scroller = createRef<HTMLDivElement>(); const article = createRef<HTMLElement>();
  async function render(active: string | null) {
    const session = active ? fixture.session(active) as unknown as ReviewSession : null;
    const body = { activeId: active, docScrollerRef: scroller, documentRef: article, viewedRevision: session?.revisions[0] } as PlanBodyProps;
    const chrome = { session, planMenu: {} } as Omit<PlanPaneProps, "children" | "summary">;
    await act(async () => root.render(<>{["a", "b"].map(id => <ScopedPlan key={id} sessionId={id} summary={null} active={active === id} version={null} body={body} chrome={chrome} onAction={() => {}} />)}</>));
  }
  try {
    await render("a");
    const a = host.querySelector<HTMLDivElement>('[data-session="a"]')!;
    const b = host.querySelector<HTMLDivElement>('[data-session="b"]')!;
    a.scrollTop = 326; b.scrollTop = 900;
    for (const id of ["b", "a", null, "b", "a"]) {
      await render(id);
      expect(scroller.current).toBe(id === "a" ? a : id === "b" ? b : null);
      expect(article.current).toBe(id ? scroller.current!.querySelector("article") : null);
      expect(host.querySelector('[data-session="a"]')).toBe(a);
      expect(host.querySelector('[data-session="b"]')).toBe(b);
      expect(a.scrollTop).toBe(326); expect(b.scrollTop).toBe(900);
    }
  } finally { await act(async () => root.unmount()); host.remove(); }
});


it("rebinds geometry after a late pane mount and each focused document change", async () => {
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  const observations: (HTMLElement | null)[] = [];
  let current: HTMLElement | null = null;
  const scroller = createRef<HTMLDivElement>();
  function Shell({ mounted, active }: { mounted: boolean; active: string | null }) {
    const [documentRef, documentNode] = useObservedRef<HTMLElement>();
    useLayoutEffect(() => {
      current = documentNode;
      observations.push(documentNode);
      return () => { current = null; };
    }, [documentNode]);
    const session = active ? fixture.session(active) as unknown as ReviewSession : null;
    const body = { activeId: active, docScrollerRef: scroller, documentRef, viewedRevision: session?.revisions[0] } as PlanBodyProps;
    const chrome = { session, planMenu: {} } as Omit<PlanPaneProps, "children" | "summary">;
    return mounted ? <>{["a", "b"].map(id => <ScopedPlan key={id} sessionId={id} summary={null} active={active === id} version={null} body={body} chrome={chrome} onAction={() => {}} />)}</> : null;
  }
  try {
    await act(async () => root.render(<Shell mounted={false} active="a" />));
    expect(current).toBeNull();
    await act(async () => root.render(<Shell mounted active="a" />));
    const a = host.querySelector<HTMLElement>('[data-session="a"] article')!;
    const b = host.querySelector<HTMLElement>('[data-session="b"] article')!;
    expect(current).toBe(a);
    for (const id of ["b", "a", null, "b"]) {
      await act(async () => root.render(<Shell mounted active={id} />));
      expect(current).toBe(id === "a" ? a : id === "b" ? b : null);
    }
    expect(observations).toEqual([null, a, b, a, null, b]);
    await act(async () => root.render(<Shell mounted={false} active="b" />));
    expect(current).toBeNull();
  } finally { await act(async () => root.unmount()); host.remove(); }
});
