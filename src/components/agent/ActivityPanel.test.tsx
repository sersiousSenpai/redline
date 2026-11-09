// SPDX-License-Identifier: Apache-2.0
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { ActivityPanel, usageLabel } from "./ActivityPanel";
import type { ActivitySnapshot, AgentActivity } from "./convo/types";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root, host: HTMLDivElement;
export const agent = (id: string, status: AgentActivity["status"] = "working"): AgentActivity => ({
  id, status, parentId: id === "main" ? null : "main", turnId: "turn", launchId: id,
  task: id === "main" ? "Main agent" : `Map ${id}`, latestAction: "Reading files", startedAt: 1000,
  endedAt: status === "completed" ? 2000 : null, lastObservedAt: 2000, sourceAvailable: true,
  summary: null, usage: null, turnUsage: null, actions: [],
});
const snapshot = (agents: AgentActivity[]): ActivitySnapshot => ({ sessionId: "s1", epoch: 0, agents, coverage: "partial", sourceAvailable: true });
const render = async (activity: ActivitySnapshot, sessionKey = "s1") => act(async () => root.render(<ActivityPanel sessionKey={sessionKey} activity={activity} status={null} onShowTerminal={() => {}} />));
const click = async (selector: string) => act(async () => (host.querySelector(selector) as HTMLElement).click());
beforeEach(() => { sessionStorage.clear(); host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); });
it("keeps independently running children visible after parent completion", async () => {
  await render(snapshot([agent("main", "completed"), agent("product"), agent("twin")]));
  expect(host.textContent).toContain("Started 2 agents · 0 completed");
  expect(host.querySelectorAll(".rl-activity-agent")).toHaveLength(3);
  await render(snapshot([agent("main", "completed"), agent("product", "completed"), agent("twin", "failed")]));
  expect(host.textContent).toContain("Started 2 agents · 1 completed");
  await click(".rl-activity-toggle");
  expect(host.textContent).toContain("Failed");
});
it("preserves selected agent and disclosure through remount and isolates sessions", async () => {
  const data = snapshot([agent("main"), agent("product")]);
  await render(data);
  await click(".rl-activity-agent:last-child");
  expect((host.querySelector("select") as HTMLSelectElement).value).toBe("product");
  act(() => root.unmount()); root = createRoot(host);
  await render(data);
  expect(host.querySelector(".rl-activity-toggle")?.getAttribute("aria-expanded")).toBe("true");
  expect((host.querySelector("select") as HTMLSelectElement).value).toBe("product");
  await render(data, "another");
  expect(host.querySelector(".rl-activity-toggle")?.getAttribute("aria-expanded")).toBe("false");
});
it("does not steal composer focus and Escape closes details without stopping work", async () => {
  await render(snapshot([agent("main")]));
  const composer = document.createElement("textarea"); host.append(composer); composer.focus();
  await click(".rl-activity-toggle");
  expect(document.activeElement).toBe(composer);
  const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  await act(async () => host.querySelector("select")!.dispatchEvent(event));
  expect(event.defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(host.querySelector(".rl-activity-toggle"));
});
it("never sums overlapping parent/child usage and distinguishes unavailable", async () => {
  const main = agent("main"), child = agent("child");
  main.usage = { scope: "session", coverage: "main_only", inputTokens: 100, outputTokens: 50, cacheReadTokens: null, cacheWriteTokens: null, totalTokens: 150, source: "provider" };
  child.usage = { ...main.usage, coverage: "agent", totalTokens: 80 };
  await render(snapshot([main, child]));
  expect(host.textContent).toContain("150 reported tokens · main agent only");
  expect(host.textContent).not.toContain("230 reported tokens");
  expect(usageLabel(null)).toBe("Usage unavailable");
  expect(usageLabel({ ...main.usage, totalTokens: null })).toContain("total unavailable");
});
it("bounds rendered actions and explicitly reports source loss", async () => {
  const main = agent("main"); main.sourceAvailable = false;
  main.actions = Array.from({ length: 150 }, (_, i) => ({ id: String(i), ts: i, name: "Bash", detail: "x".repeat(5000), outcome: "failed" }));
  await render({ ...snapshot([main]), sourceAvailable: false }); await click(".rl-activity-toggle");
  expect(host.textContent).toContain("Updates unavailable");
  expect(host.querySelectorAll("li")).toHaveLength(100);
  expect(host.querySelector("pre")?.textContent).toHaveLength(4000);
});
it("resets a removed selected agent to All activity", async () => {
  await render(snapshot([agent("main"), agent("child")]));
  await click(".rl-activity-agent:last-child");
  await render(snapshot([agent("main")]));
  expect((host.querySelector("select") as HTMLSelectElement).value).toBe("all");
});
it("keeps completed receipt details open and ignores a stale parent since value", async () => {
  const main = agent("main", "completed");
  await act(async () => root.render(<ActivityPanel sessionKey="s1" activity={snapshot([main, agent("child", "completed")])}
    status={{ kind: "working", label: "Working", since: 1000 }} onShowTerminal={() => {}} />));
  expect(host.querySelectorAll(".rl-activity-agent")).toHaveLength(0);
  await click(".rl-activity-toggle");
  expect(host.textContent).toContain("Completed");
  expect(host.querySelector(".rl-activity-details")).not.toBeNull();
});
it("pages older activity on demand with a stable cursor and no duplicate actions", async () => {
  const { invoke } = await import("@tauri-apps/api/core");
  const main = agent("main"); main.hasOlderActions = true;
  main.actions = [{ id: "new", ts: 200, name: "Read", detail: "/new", outcome: "completed" }];
  vi.mocked(invoke).mockResolvedValueOnce({ actions: [{ id: "old", agentId: "main", ts: 100, name: "Bash", detail: "npm test", outcome: "failed" }], hasOlder: false });
  await act(async () => root.render(<ActivityPanel sessionKey="s1" terminalId="term" activity={snapshot([main])} status={null} onShowTerminal={() => {}} />));
  await click(".rl-activity-toggle");
  await act(async () => [...host.querySelectorAll("button")].find(button => button.textContent === "Show earlier activity")!.click());
  expect(invoke).toHaveBeenCalledWith("convo_activity_page", { terminalId: "term", agentId: null, beforeTs: 200, beforeId: "new" });
  expect(host.querySelectorAll(".rl-activity-actions li")).toHaveLength(2);
  expect(host.textContent).toContain("npm test");
});
it("folds consecutive successful reads while retaining errors individually", async () => {
  const main = agent("main");
  main.actions = Array.from({ length: 4 }, (_, i) => ({ id: `${i}`, ts: i, name: "Read", detail: `/file${i}`, outcome: i === 3 ? "failed" : "completed" }));
  await render(snapshot([main])); await click(".rl-activity-toggle");
  expect(host.querySelectorAll(".rl-activity-actions li")).toHaveLength(2);
  expect(host.textContent).toContain("and 2 more");
  expect(host.textContent).toContain("failed");
});
