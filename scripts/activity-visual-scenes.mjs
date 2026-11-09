// SPDX-License-Identifier: Apache-2.0
// Synthetic normalized wire data, not a captured provider execution.
export const ACTIVITY_SCENES = ["activity-one", "activity-two", "activity-many", "activity-split-one", "activity-split-two", "activity-split-many"];
function injectActivity(count) {
  const terminal = window.__qa.terminals().find(t => t.subscribed);
  if (!terminal) throw new Error("No subscribed agent terminal");
  const now = Date.now();
  const usage = { scope: "session", coverage: "main_only", inputTokens: 1200, outputTokens: 240, cacheReadTokens: 400, cacheWriteTokens: null, totalTokens: 1840, source: "synthetic_visual_fixture" };
  const agents = Array.from({ length: count + 1 }, (_, i) => ({
    id: i ? `child-${i}` : "main", parentId: i ? "main" : null, turnId: "qa-active", launchId: i ? `launch-${i}` : null,
    task: i === 1 ? "Map Shop product data path" : i === 2 ? "Map 3D twin and tear-down state across nested scene ownership and asynchronous hydration boundaries" : i ? `Inspect integration boundary ${i}` : "Main agent",
    status: i === 3 ? "failed" : i === 4 ? "completed" : "working", latestAction: i === 3 ? "Tests failed: missing fixture" : i === 2 ? "Searching scene ownership" : "Reading SessionConversation.tsx",
    startedAt: now - 72000, endedAt: i === 3 || i === 4 ? now - 3000 : null, lastObservedAt: now - 2000,
    sourceAvailable: i !== 5, summary: i === 4 ? "Mapped lifecycle ownership and returned findings." : null,
    usage: i ? null : usage, turnUsage: i ? null : { ...usage, scope: "turn", inputTokens: 600, outputTokens: 120, cacheReadTokens: 200, totalTokens: 920 }, hasOlderActions: true,
    actions: [{ id: `read-${i}`, ts: now - 12000, name: "Read", detail: "/Users/imani/projects/din/src/SessionConversation.tsx", preview: "Bounded synthetic file preview", outcome: "completed" },
      { id: `test-${i}`, ts: now - 4000, name: "Bash", detail: "npm test -- lifecycle", preview: i === 3 ? "FAIL missing fixture" : null, outcome: i === 3 ? "failed" : "started" }],
  }));
  window.__qa.handle("convo_activity_page", { actions: [{ agentId: "main", id: "older", ts: now - 90000, name: "Read", detail: "/Users/imani/projects/din/README.md", outcome: "completed" }], hasOlder: false });
  window.__qa.convoPush(terminal.id, [
    { id: "qa-approved", epoch: 0, offset: 99997, ts: now - 73000, kind: "plan_outcome", toolUseId: "exit-plan-1", outcome: "approved" },
    { id: "qa-active", epoch: 0, offset: 99998, ts: now - 72000, kind: "user_text", text: "Map product ownership and lifecycle before proposing the changes." },
    { id: "qa-activity", epoch: 0, offset: 99999, ts: now, kind: "activity", activity: { sessionId: terminal.sessionId, epoch: 0, agents, coverage: "partial", sourceAvailable: true } },
  ]);
}
export function activityDrives(openAgent) {
  return Object.fromEntries(ACTIVITY_SCENES.map(scene => {
    const count = scene.endsWith("one") ? 0 : scene.endsWith("two") ? 2 : 6;
    return [scene, [
      ...openAgent,
      ...(scene.includes("split") ? [{ do: "click", css: [".rl-session-view-tabs button[title^='Show '][title$=' side by side']"], why: "show plan and agent together" }] : []),
      { do: "eval", expr: `(${injectActivity.toString()})(${count})`, why: "inject documented synthetic normalized lifecycle and usage" },
      { do: "waitFor", expr: "!!document.querySelector('.rl-activity')", timeout: 8000, why: "activity is visible above composer" },
      ...(count ? [{ do: "click", css: [".rl-activity-toggle"], why: "inspect bounded activity details" }] : []),

      ...(count === 2 ? [
        { do: "snapshot", name: "all", why: "all activity before selecting the long task" },
        { do: "eval", expr: "(() => { const s=document.querySelector('.rl-activity select'); s.value='child-2'; s.dispatchEvent(new Event('change',{bubbles:true})); })()", why: "inspect long task name and unavailable usage" },
      ] : []),
      ...(count > 2 ? [
        { do: "eval", expr: "(() => { const s=document.querySelector('.rl-activity select'); s.value='child-3'; s.dispatchEvent(new Event('change',{bubbles:true})); })()", why: "select explicitly failed agent" },
        { do: "snapshot", name: "failed", why: "failed agent remains individually inspectable" },
        { do: "eval", expr: "(() => { const s=document.querySelector('.rl-activity select'); s.value='child-5'; s.dispatchEvent(new Event('change',{bubbles:true})); })()", why: "select child whose updates are unavailable" },
      ] : []),
      { do: "waitFor", expr: `(() => { const p = document.querySelector('.rl-activity'), c = document.querySelector('.rl-convo-composer'), h = document.querySelector('.rl-agent-pane .rl-convo'); if (!p || !c || !h) return false; const r=p.getBoundingClientRect(), cr=c.getBoundingClientRect(); return r.height > 0 && r.height <= h.clientHeight*.4+2 && p.scrollWidth <= p.clientWidth+2 && cr.bottom <= innerHeight && cr.height > 0; })()`, timeout: 8000, why: "bounded work panel leaves composer visible without horizontal overflow" },
    ]];
  }));
}
