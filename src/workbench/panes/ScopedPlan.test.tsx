// SPDX-License-Identifier: Apache-2.0
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { PlanBodyProps } from "./plan";
import type { PlanPaneProps } from "../../components/plan/PlanPane";
import { ScopedPlan } from "./ScopedPlan";
const calls = vi.hoisted(() => ({ invoke: vi.fn(), bodies: new Map<string, PlanBodyProps>() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: calls.invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("./plan", () => ({
  PlanBody: (props: PlanBodyProps) => { calls.bodies.set(props.activeId!, props); return <div>{props.latest?.rawPlanMarkdown}</div>; },
  loadPlanPane: async () => ({ default: (props: PlanPaneProps) => <section>{props.children}</section> }),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
it("loads two different plans and binds comment writes to the pane that received them", async () => {
  calls.invoke.mockImplementation(async (command: string, args: {id?: string;sessionId?:string}) => command === "get_session" ? {
    sessionId: args.id, status: "in_review", revisions: [{ versionNumber: 1, receivedAt: 1, rawPlanMarkdown: `Content ${args.id}`, sections: [], comments: [] }],
  } : { id: "saved" });
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  const body = { activeId: null } as PlanBodyProps;
  const chrome = { session: null, planMenu: {} } as Omit<PlanPaneProps, "children" | "summary">;
  try {
    await act(async () => root.render(<><ScopedPlan sessionId="first" summary={null} version={null} active={false} body={body} chrome={chrome} onAction={() => {}} /><ScopedPlan sessionId="second" summary={null} version={null} active={false} body={body} chrome={chrome} onAction={() => {}} /></>));
    expect(host.textContent).toContain("Content first"); expect(host.textContent).toContain("Content second");
    await act(async () => { await calls.bodies.get("first")!.updateComment("comment-1", { body: "first edit" }); });
    await act(async () => { await calls.bodies.get("second")!.deleteComment("comment-2"); });
    expect(calls.invoke).toHaveBeenCalledWith("update_comment", { sessionId: "first", commentId: "comment-1", update: { body: "first edit" } });
    expect(calls.invoke).toHaveBeenCalledWith("delete_comment", { sessionId: "second", commentId: "comment-2" });
  } finally { await act(async () => root.unmount()); host.remove(); }
});

it("keeps a joined collaboration editor attached to its own pane when focus moves", async () => {
  calls.invoke.mockClear();
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  const joinedRoom = { config: { sessionId: "remote" } } as PlanBodyProps["joinedRoom"];
  const collaboratorCollab = {} as PlanBodyProps["collaboratorCollab"];
  const body = { activeId: "another-plan", joinedRoom, collaboratorCollab, joinedActive: false } as PlanBodyProps;
  const chrome = { session: null, planMenu: {} } as Omit<PlanPaneProps, "children" | "summary">;
  try {
    await act(async () => root.render(<ScopedPlan sessionId="remote" summary={null} version={null} active={false} body={body} chrome={chrome} onAction={() => {}} />));
    expect(calls.bodies.get("remote")).toMatchObject({ joinedRoom, collaboratorCollab, joinedActive: true });
    expect(calls.invoke).not.toHaveBeenCalledWith("get_session", { id: "remote" });
  } finally { await act(async () => root.unmount()); host.remove(); }
});
