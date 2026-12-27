// SPDX-License-Identifier: Apache-2.0
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useId, useRef, useState } from "react";
import { fileExists, openFileLink } from "../../lib/fileLinks";
import type { ActivityPage, ActivitySnapshot, AgentActivity, AgentUsage } from "./convo/types";
import { formatElapsed, toolPhrase, type WorkingStatus } from "./convo/status";
import "./activity.css";

interface Inspection { expanded: boolean; selected: string; allAgents: boolean; range?: { from: number; to: number } | null }
const empty: Inspection = { expanded: false, selected: "all", allAgents: false };
function readInspection(key: string): Inspection {
  try { return { ...empty, ...JSON.parse(sessionStorage.getItem(`rl-activity:${key}`) ?? "{}") }; } catch { return empty; }
}
export function usageLabel(usage: AgentUsage | null | undefined): string {
  if (!usage) return "Usage unavailable";
  const total = usage.totalTokens;
  const coverage = usage.coverage === "main_only" ? "main agent only" : usage.coverage === "partial" ? "partial coverage" : "this agent";
  return `${usage.scope === "turn" ? "Turn" : "Session"}: ${total == null ? "total unavailable" : `${total.toLocaleString()} reported tokens`} · ${coverage}`;
}
function Usage({ usage, breakdown = false, scope }: { usage: AgentUsage | null | undefined; breakdown?: boolean; scope?: "Turn" | "Session" }) {
  return <span title={usage ? [
    `Input: ${usage.inputTokens ?? "unavailable"}`, `Output: ${usage.outputTokens ?? "unavailable"}`,
    `Cache read: ${usage.cacheReadTokens ?? "unavailable"}`, `Cache write: ${usage.cacheWriteTokens ?? "unavailable"}`, `Source: ${usage.source}`,
  ].join("\n") : undefined}>{!usage && scope ? `${scope} usage unavailable` : usageLabel(usage)}{breakdown && usage && <small className="rl-activity-breakdown">Input {usage.inputTokens ?? "unavailable"} · Output {usage.outputTokens ?? "unavailable"} · Cache read {usage.cacheReadTokens ?? "unavailable"} · Cache write {usage.cacheWriteTokens ?? "unavailable"} · {usage.source}</small>}</span>;
}
const active = (agent: AgentActivity) => ["starting", "working", "waiting"].includes(agent.status) && agent.sourceAvailable;
const words = { starting: "Starting", working: "Working", waiting: "Waiting", completed: "Completed", failed: "Failed", interrupted: "Interrupted", unknown: "Status unknown" };
export interface ActivityPanelProps {
  sessionKey: string;
  terminalId?: string | null;
  activity: ActivitySnapshot | null;
  status: WorkingStatus | null;
  onShowTerminal: (() => void) | null;
  projectPath?: string | null;
  inspect?: { from: number; to: number; nonce: number } | null;
}
/** Timers and disclosure state live here, never in the transcript's render loop. */
export function ActivityPanel(props: ActivityPanelProps) {
  const { activity, status } = props;
  const [inspection, setInspection] = useState(() => readInspection(props.sessionKey));
  const [now, setNow] = useState(Date.now);
  const trigger = useRef<HTMLButtonElement>(null);
  const detailsId = useId();
  const [older, setOlder] = useState<ActivityPage["actions"]>([]);
  const [visibleLimit, setVisibleLimit] = useState(100);
  const [hasOlder, setHasOlder] = useState<boolean | null>(null);
  const [paging, setPaging] = useState(false);
  const [pageError, setPageError] = useState(false);
  const pageGeneration = useRef(0);
  useEffect(() => {
    pageGeneration.current++;
    setOlder([]); setVisibleLimit(100); setHasOlder(null); setPaging(false); setPageError(false);
    return () => { pageGeneration.current++; };
  }, [props.sessionKey, inspection.selected, inspection.range?.from, inspection.range?.to]);
  useEffect(() => setInspection(readInspection(props.sessionKey)), [props.sessionKey]);
  const update = (patch: Partial<Inspection>) => setInspection(previous => {
    const next = { ...previous, ...patch };
    try { sessionStorage.setItem(`rl-activity:${props.sessionKey}`, JSON.stringify(next)); } catch { /* storage optional */ }
    return next;
  });
  const agents = activity?.agents ?? [];
  useEffect(() => {
    if (activity && inspection.selected !== "all" && !activity.agents.some(agent => agent.id === inspection.selected)) update({ selected: "all" });
  }, [activity, inspection.selected]);
  useEffect(() => {
    if (props.inspect) update({ expanded: true, selected: "all", range: { from: props.inspect.from, to: props.inspect.to } });
  }, [props.inspect]);
  const running = activity ? activity.sourceAvailable && agents.some(active) : status?.since != null;
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [running]);
  if (!activity && !status) return null;
  const main = agents.find(agent => agent.id === "main");
  const children = agents.filter(agent => agent.id !== "main");
  const currentAgents = inspection.expanded ? agents : agents.filter(agent => agent.id === "main" || active(agent) || (main?.turnId != null && agent.turnId === main.turnId) || (main?.startedAt != null && agent.lastObservedAt >= main.startedAt));
  const completed = children.filter(agent => agent.status === "completed").length;
  const label = status?.kind === "needs-you" || status?.kind === "plan-ready" ? status.label
    : activity?.sourceAvailable === false ? "Updates unavailable"
    : main?.status === "completed" && children.some(active) ? "Delegated work continues"
    : main ? (main.sourceAvailable ? ["completed", "failed", "interrupted"].includes(main.status) ? words[main.status] : main.latestAction || words[main.status] : "Updates unavailable") : status?.label || "Work activity";
  const since = main?.startedAt ?? status?.since;
  const selected = inspection.selected === "all" ? agents : agents.filter(agent => agent.id === inspection.selected);
  const byId = new Map(older.map(action => [`${action.agentId}:${action.id}`, action]));
  for (const agent of selected) for (const action of agent.actions ?? []) byId.set(`${agent.id}:${action.id}`, { ...action, agentId: agent.id });
  const allActions = [...byId.values()].flatMap(action => {
    const agent = selected.find(agent => agent.id === action.agentId);
    return agent ? [{ ...action, agent }] : [];
  }).filter(action => !inspection.range || (action.ts >= inspection.range.from && action.ts <= inspection.range.to))
    .sort((a, b) => a.ts - b.ts || a.id.localeCompare(b.id));
  const actions = allActions.slice(-visibleLimit);
  const more = allActions.length > visibleLimit || (hasOlder ?? selected.some(agent => agent.hasOlderActions)) || (!!inspection.range && hasOlder === null);
  const loadOlder = async () => {
    if (paging || visibleLimit >= 1000) return;
    if (allActions.length > visibleLimit) { setVisibleLimit(limit => Math.min(1000, limit + 100)); return; }
    if (!props.terminalId) return;
    setPaging(true); setPageError(false);
    const generation = pageGeneration.current;
    const first = actions[0];
    try {
      const page = await invoke<ActivityPage>("convo_activity_page", { terminalId: props.terminalId,
        agentId: inspection.selected === "all" ? null : inspection.selected,
        beforeTs: first?.ts ?? (inspection.range?.to ?? Date.now()) + 1, beforeId: first?.id ?? null });
      if (generation !== pageGeneration.current) return;
      setOlder(previous => [...page.actions, ...previous].slice(-1000));
      setVisibleLimit(limit => Math.min(1000, limit + 100));
      setHasOlder(page.hasOlder && (!inspection.range || !page.actions.some(action => action.ts < inspection.range!.from)));
    } catch { if (generation === pageGeneration.current) setPageError(true); }
    finally { if (generation === pageGeneration.current) setPaging(false); }
  };
  const folded: { action: (typeof actions)[number]; repeats: (typeof actions) }[] = [];
  for (const action of actions) {
    const previous = folded[folded.length - 1];
    // Fold only successful, consecutive observation tools; never errors or writes.
    if (previous && action.agent.id === previous.action.agent.id && action.name === previous.action.name &&
        ["Read", "Grep", "Glob"].includes(action.name) && action.outcome === "completed" && previous.action.outcome === "completed") previous.repeats.push(action);
    else folded.push({ action, repeats: [] });
  }
  const close = () => { update({ expanded: false }); trigger.current?.focus({ preventScroll: true }); };
  return <section className="rl-activity" aria-label="Agent work" onKeyDown={event => {
    if (event.key === "Escape" && inspection.expanded) { event.preventDefault(); event.stopPropagation(); close(); }
  }}>
    <span className="sr-only" role="status">{label}</span>
    <button ref={trigger} className="rl-activity-toggle" type="button" aria-expanded={inspection.expanded} aria-controls={detailsId}
      onClick={() => update({ expanded: !inspection.expanded })}>
      <span aria-hidden>{inspection.expanded ? "▾" : "▸"}</span><strong>{label}</strong>
      {since != null && <span>{formatElapsed((main?.endedAt ?? (main?.sourceAvailable === false || activity?.sourceAvailable === false ? main?.lastObservedAt ?? now : now)) - since)}</span>}
      {children.length > 0 && <span>Session · Started {children.length} agents · {completed} completed</span>}
      <span className="rl-activity-usage"><Usage usage={main?.turnUsage ?? main?.usage} /></span>
    </button>
    {children.length > 0 && running && !inspection.expanded && <div className="rl-activity-agents">
      {(inspection.allAgents ? agents : currentAgents.slice(0, 3)).map(agent => <button key={agent.id} type="button"
        className="rl-activity-agent" data-status={agent.status} onClick={() => update({ expanded: true, selected: agent.id, range: null })}>
        <strong>{agent.id === "main" ? "Main agent" : agent.task}</strong>
        <span>{!agent.sourceAvailable ? "Updates unavailable" : `${agent.status === "failed" ? "! " : agent.status === "completed" ? "✓ " : "○ "}${words[agent.status]}`}</span>
        <small>{agent.latestAction || "No action reported"}</small>
        <small>{agent.startedAt != null && `${formatElapsed((agent.endedAt ?? (!agent.sourceAvailable || activity?.sourceAvailable === false ? agent.lastObservedAt : now)) - agent.startedAt)} · `}<Usage usage={agent.turnUsage ?? agent.usage} /></small>
      </button>)}
      {agents.length > 3 && <button type="button" onClick={() => update({ allAgents: !inspection.allAgents })}>{inspection.allAgents ? "Fewer agents" : `All agents · ${agents.length}`}</button>}
    </div>}
    {inspection.expanded && <div id={detailsId} className="rl-activity-details">
      <div className="rl-activity-toolbar"><label>Show <select value={inspection.selected} onChange={event => update({ selected: event.target.value, range: null })}>
        <option value="all">All activity</option>{agents.map(agent => <option key={agent.id} value={agent.id}>{agent.id === "main" ? "Main agent" : agent.task}</option>)}
      </select></label>{props.onShowTerminal && <button type="button" onClick={props.onShowTerminal}>Open CLI</button>}<button type="button" onClick={close}>Close activity</button></div>
      {inspection.range && <p>Work observed during this turn. <button type="button" onClick={() => update({ range: null })}>Show all turns</button></p>}
      {activity?.coverage === "partial" && <p>Partial activity coverage · only reported observations are shown.</p>}
      {selected.map(agent => <div key={agent.id} className="rl-activity-observation">
        <strong>{agent.task || "Main agent"}</strong> · {agent.sourceAvailable ? words[agent.status] : "Updates unavailable"}
        <small>Last observed {new Date(agent.lastObservedAt).toLocaleTimeString()}</small>
        <div><Usage usage={agent.turnUsage} breakdown scope="Turn" /></div><div><Usage usage={agent.usage} breakdown scope="Session" /></div>
        {agent.summary && <details><summary>Returned summary</summary><p>{agent.summary.slice(0, 8000)}</p></details>}
      </div>)}
      {!actions.length && <p>No detailed actions reported. Open CLI for more context.</p>}
      <ol className="rl-activity-actions">{folded.map(({ action, repeats }) => {
        const phrase = toolPhrase(action.name, action.detail ?? "", action.outcome === "started" ? "present" : "past", props.projectPath);
        return <li key={`${action.agent.id}:${action.id}`}><details><summary>
          <time>{new Date(action.ts).toLocaleTimeString()}</time> {phrase.verb} {phrase.target.slice(0, 160)}{repeats.length > 0 && ` and ${repeats.length} more`} · {action.outcome ?? "Observed"}
        </summary><small>{action.agent.task}</small>
          {action.detail && <pre>{action.detail.slice(0, 4000)}</pre>}{action.preview && <pre aria-label="Result preview">{action.preview.slice(0, 4000)}</pre>}{repeats.map(repeat => <pre key={repeat.id}>{new Date(repeat.ts).toLocaleTimeString()} · {repeat.detail?.slice(0, 4000)}</pre>)}
          {["Read", "Edit", "Write"].includes(action.name) && action.detail?.startsWith("/") && !action.detail.includes("\n") && <button type="button" onClick={() => void openFileLink({ path: action.detail! }, { cwd: props.projectPath ?? null, home: null }, fileExists)}>Open file</button>}
        </details></li>;
      })}</ol>
      {more && visibleLimit < 1000 && <button type="button" disabled={paging || !props.terminalId} onClick={() => void loadOlder()}>{paging ? "Loading earlier activity…" : "Show earlier activity"}</button>}
      {pageError && <p role="status">Earlier activity could not be loaded. Try again or open CLI.</p>}
      {visibleLimit >= 1000 && <p>Showing up to 1,000 actions. Select an agent or open CLI for more.</p>}
    </div>}
  </section>;
}
