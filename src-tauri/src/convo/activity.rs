// SPDX-License-Identifier: Apache-2.0
//! Provider facts kept independently of transcript retention. No inferred child completion.
use super::wire::{Body, ConvoEvent};
use serde::Serialize;
use serde_json::Value;
use std::collections::{HashMap, VecDeque};

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivitySnapshot {
    pub session_id: String,
    pub epoch: u32,
    pub agents: Vec<AgentActivity>,
    pub coverage: String,
    pub source_available: bool,
}
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentActivity {
    pub id: String,
    pub parent_id: Option<String>,
    pub turn_id: Option<String>,
    pub launch_id: Option<String>,
    pub task: String,
    pub status: String,
    pub latest_action: Option<String>,
    pub started_at: Option<i64>,
    pub ended_at: Option<i64>,
    pub last_observed_at: i64,
    pub source_available: bool,
    pub summary: Option<String>,
    pub usage: Option<AgentUsage>,
    pub turn_usage: Option<AgentUsage>,
    pub actions: Vec<ActivityAction>,
    pub has_older_actions: bool,
}
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivityAction {
    pub id: String,
    pub ts: i64,
    pub name: String,
    pub detail: Option<String>,
    pub outcome: Option<String>,
    pub preview: Option<String>,
}
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoricalAction {
    pub agent_id: String,
    #[serde(flatten)]
    pub action: ActivityAction,
}
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivityPage {
    pub actions: Vec<HistoricalAction>,
    pub has_older: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentUsage {
    pub scope: String,
    pub coverage: String,
    pub source: String,
    pub input_tokens: Option<u64>,
    pub output_tokens: Option<u64>,
    pub cache_read_tokens: Option<u64>,
    pub cache_write_tokens: Option<u64>,
    pub total_tokens: Option<u64>,
}
impl AgentUsage {
    pub fn claude(v: &Value) -> Option<Self> {
        let n = |k| v.get(k).and_then(Value::as_u64);
        let (input, output, read, write) = (
            n("input_tokens"),
            n("output_tokens"),
            n("cache_read_input_tokens"),
            n("cache_creation_input_tokens"),
        );
        if input.is_none() && output.is_none() {
            return None;
        }
        Some(Self {
            scope: "session".into(),
            coverage: "partial".into(),
            source: "claude_transcript".into(),
            input_tokens: input,
            output_tokens: output,
            cache_read_tokens: read,
            cache_write_tokens: write,
            total_tokens: input.zip(output).map(|(i, o)| {
                i.saturating_add(o)
                    .saturating_add(read.unwrap_or(0))
                    .saturating_add(write.unwrap_or(0))
            }),
        })
    }
    pub fn codex(v: &Value, scope: &str) -> Option<Self> {
        let n = |k| v.get(k).and_then(Value::as_u64);
        if n("totalTokens").is_none() && n("inputTokens").is_none() {
            return None;
        }
        Some(Self {
            scope: scope.into(),
            coverage: "main_only".into(),
            source: "codex_app_server".into(),
            input_tokens: n("inputTokens"),
            output_tokens: n("outputTokens"),
            cache_read_tokens: n("cachedInputTokens"),
            cache_write_tokens: n("cacheWriteInputTokens"),
            total_tokens: n("totalTokens"),
        })
    }
}
#[derive(Debug, Clone, PartialEq)]
pub enum Fact {
    Parent {
        id: String,
        parent: String,
    },
    Agent {
        id: String,
        launch: Option<String>,
        turn: Option<String>,
        task: Option<String>,
        status: String,
        summary: Option<String>,
        ts: i64,
    },
    Usage {
        agent: String,
        key: String,
        usage: AgentUsage,
        cumulative: bool,
        ts: i64,
    },
    Event {
        agent: String,
        event: ConvoEvent,
    },
    Source {
        agent: Option<String>,
        available: bool,
    },
}
#[derive(Default)]
pub struct Activity {
    pub snapshot: Option<ActivitySnapshot>,
    // Message IDs are cumulative observations, not additive block observations.
    usage: HashMap<(String, String), AgentUsage>,
    turns: HashMap<(String, String), String>,
    history: VecDeque<HistoricalAction>,
}
fn bounded(s: &str) -> String {
    crate::transcript::preview(s, 600)
}
fn terminal(s: &str) -> bool {
    matches!(s, "completed" | "failed" | "interrupted")
}
impl Activity {
    pub fn reset(&mut self, session: &str, epoch: u32) {
        self.usage.clear();
        self.turns.clear();
        self.history.clear();
        self.snapshot = Some(ActivitySnapshot {
            session_id: session.into(),
            epoch,
            agents: vec![],
            coverage: "partial".into(),
            source_available: true,
        });
    }
    fn agent(&mut self, id: &str, ts: i64) -> Option<&mut AgentActivity> {
        let s = self.snapshot.as_mut()?;
        if !s.agents.iter().any(|a| a.id == id) {
            // Bound resources without evicting active agents to make room for history.
            if s.agents.len() >= 128 {
                return None;
            }
            s.agents.push(AgentActivity {
                id: id.into(),
                parent_id: (id != "main").then(|| "main".into()),
                turn_id: None,
                launch_id: None,
                task: if id == "main" {
                    "Main agent".into()
                } else {
                    "Delegated agent".into()
                },
                status: "unknown".into(),
                latest_action: None,
                started_at: None,
                ended_at: None,
                last_observed_at: ts,
                source_available: true,
                summary: None,
                usage: None,
                turn_usage: None,
                actions: vec![],
                has_older_actions: false,
            });
        }
        s.agents.iter_mut().find(|a| a.id == id)
    }
    pub fn fact(&mut self, fact: Fact) {
        match fact {
            Fact::Parent { id, parent } => {
                if let Some(s) = self.snapshot.as_mut() {
                    if let Some(a) = s.agents.iter_mut().find(|a| a.id == id) {
                        a.parent_id = Some(parent);
                    }
                }
            }
            Fact::Source { agent, available } => {
                if let Some(s) = self.snapshot.as_mut() {
                    if let Some(id) = agent {
                        if id == "main" {
                            s.source_available = available;
                        }
                        if let Some(a) = s.agents.iter_mut().find(|a| a.id == id) {
                            a.source_available = available;
                        }
                    } else {
                        s.source_available = available;
                        for a in &mut s.agents {
                            a.source_available = available;
                        }
                    }
                }
            }
            Fact::Event { agent, event } => self.event(&agent, &event),
            Fact::Agent {
                id,
                launch,
                turn,
                task,
                status,
                summary,
                ts,
            } => {
                // Resolve a launch placeholder to the actual provider identity in place.
                if let (Some(s), Some(l)) = (self.snapshot.as_mut(), launch.as_ref()) {
                    if !s.agents.iter().any(|a| a.id == id) {
                        if let Some(a) = s
                            .agents
                            .iter_mut()
                            .find(|a| a.launch_id.as_ref() == Some(l))
                        {
                            a.id = id.clone();
                        }
                    }
                }
                let turn = turn.or_else(|| {
                    if id != "main" {
                        self.snapshot
                            .as_ref()
                            .and_then(|s| s.agents.iter().find(|a| a.id == "main"))
                            .and_then(|a| a.turn_id.clone())
                    } else {
                        None
                    }
                });
                let Some(a) = self.agent(&id, ts) else { return };
                // A fast child can finish before its parent's launch tool
                // records the returned handle. Explicit terminal evidence still
                // wins over that later launch observation.
                if ts < a.last_observed_at
                    && !(id != "main" && terminal(&status) && !terminal(&a.status))
                {
                    return;
                }
                if terminal(&a.status)
                    && !terminal(&status)
                    && (id != "main" || turn.as_ref().is_none_or(|t| a.turn_id.as_ref() == Some(t)))
                {
                    return;
                }
                if let Some(task) = task {
                    a.task = bounded(&task);
                }
                if launch.is_some() {
                    a.launch_id = launch;
                }
                if turn.is_some() && (id == "main" || a.turn_id.is_none()) {
                    a.turn_id = turn;
                }
                if !(id == "main" && a.status == "waiting" && status == "completed") {
                    a.status = status;
                }
                a.last_observed_at = a.last_observed_at.max(ts);
                a.source_available = true;
                if a.started_at.is_none() {
                    a.started_at = Some(ts);
                }
                if terminal(&a.status) {
                    a.ended_at = Some(ts);
                }
                if summary.is_some() {
                    a.summary = summary.map(|s| bounded(&s));
                }
            }
            Fact::Usage {
                agent,
                key,
                mut usage,
                cumulative,
                ts,
            } => {
                let turn = self.agent(&agent, ts).and_then(|a| a.turn_id.clone());
                if cumulative {
                    if let Some(a) = self.agent(&agent, ts) {
                        if usage.scope == "turn" {
                            a.turn_usage = Some(usage);
                        } else {
                            a.usage = Some(usage);
                        }
                    }
                    return;
                }
                // Never discard IDs and then re-add a replay to totals. Once capped,
                // keep partial coverage and ignore unseen messages until the epoch resets.
                let k = (agent.clone(), key);
                if self.usage.len() >= 8192 && !self.usage.contains_key(&k) {
                    if let Some(a) = self.agent(&agent, ts) {
                        if let Some(u) = a.usage.as_mut() {
                            u.coverage = "partial".into();
                        }
                    }
                    return;
                }
                usage.coverage = if agent == "main" {
                    "main_only"
                } else {
                    "agent"
                }
                .into();
                if let Some(t) = turn.clone() {
                    self.turns.entry(k.clone()).or_insert(t);
                }
                self.usage.insert(k, usage.clone());
                let sum = |only_turn: bool| {
                    let mut out = usage.clone();
                    let values: Vec<_> = self
                        .usage
                        .iter()
                        .filter(|(k, _)| {
                            k.0 == agent && (!only_turn || self.turns.get(*k) == turn.as_ref())
                        })
                        .map(|(_, v)| v)
                        .collect();
                    let add = |f: fn(&AgentUsage) -> Option<u64>| {
                        let ns: Vec<_> = values.iter().filter_map(|v| f(v)).collect();
                        (!ns.is_empty()).then(|| ns.into_iter().fold(0u64, u64::saturating_add))
                    };
                    out.input_tokens = add(|v| v.input_tokens);
                    out.output_tokens = add(|v| v.output_tokens);
                    out.cache_read_tokens = add(|v| v.cache_read_tokens);
                    out.cache_write_tokens = add(|v| v.cache_write_tokens);
                    out.total_tokens = add(|v| v.total_tokens);
                    out.scope = if only_turn { "turn" } else { "session" }.into();
                    out
                };
                let total = sum(false);
                let current = turn.as_ref().map(|_| sum(true));
                if let Some(a) = self.agent(&agent, ts) {
                    a.usage = Some(total);
                    a.turn_usage = current;
                }
            }
        }
    }
    pub fn page(
        &self,
        agent: Option<&str>,
        before_ts: i64,
        before_id: Option<&str>,
    ) -> ActivityPage {
        let mut all: Vec<_> = self
            .history
            .iter()
            .filter(|h| {
                agent.is_none_or(|id| h.agent_id == id)
                    && (h.action.ts < before_ts
                        || (h.action.ts == before_ts
                            && before_id.is_some_and(|id| h.action.id.as_str() < id)))
            })
            .cloned()
            .collect();
        all.sort_by(|a, b| (a.action.ts, &a.action.id).cmp(&(b.action.ts, &b.action.id)));
        let has_older = all.len() > 100;
        if has_older {
            all.drain(..all.len() - 100);
        }
        ActivityPage {
            actions: all,
            has_older,
        }
    }
    pub fn event(&mut self, id: &str, e: &ConvoEvent) {
        if let Body::ToolResult {
            tool_use_id,
            is_error,
            preview,
        } = &e.body
        {
            if let Some(h) = self
                .history
                .iter_mut()
                .find(|h| h.agent_id == id && h.action.id == *tool_use_id)
            {
                h.action.outcome = Some(if *is_error { "failed" } else { "completed" }.into());
                h.action.preview = Some(bounded(preview));
            }
        }
        let Some(a) = self.agent(id, e.ts) else {
            return;
        };
        if e.ts < a.last_observed_at
            || (terminal(&a.status)
                && e.ts == a.last_observed_at
                && matches!(e.body, Body::UserText { .. }))
        {
            return;
        }
        match &e.body {
            Body::UserText { .. } => {
                if a.turn_id.as_deref() != Some(&e.id) {
                    if id == "main" || a.turn_id.is_none() {
                        a.turn_id = Some(e.id.clone());
                    }
                    a.started_at = Some(e.ts);
                    a.ended_at = None;
                    a.turn_usage = None;
                    a.status = "working".into();
                }
            }
            Body::AssistantText { .. } | Body::Thinking => {
                if !terminal(&a.status) {
                    a.status = "working".into();
                }
            }
            Body::ToolUse {
                tool_use_id,
                name,
                summary,
            } => {
                a.latest_action = Some(bounded(&format!("{name} {summary}")));
                if !terminal(&a.status) {
                    a.status = "working".into();
                }
                if !a.actions.iter().any(|x| x.id == *tool_use_id) {
                    a.actions.push(ActivityAction {
                        id: tool_use_id.clone(),
                        ts: e.ts,
                        name: bounded(name),
                        detail: Some(bounded(summary)),
                        outcome: Some("started".into()),
                        preview: None,
                    });
                }
            }
            Body::ToolResult {
                tool_use_id,
                is_error,
                preview,
            } => {
                if let Some(x) = a.actions.iter_mut().find(|x| x.id == *tool_use_id) {
                    x.outcome = Some(if *is_error { "failed" } else { "completed" }.into());
                    x.preview = Some(bounded(preview));
                }
            }
            Body::PlanProposed { .. } | Body::AskOpened { .. } => {
                a.status = "waiting".into();
                a.latest_action = Some("Waiting for your review".into());
            }
            Body::TurnEnd { .. } => {
                if a.status != "waiting" {
                    a.status = "completed".into();
                    a.ended_at = Some(e.ts);
                }
            }
            Body::Interrupted => {
                a.status = "interrupted".into();
                a.ended_at = Some(e.ts);
            }
            _ => return,
        }
        a.last_observed_at = a.last_observed_at.max(e.ts);
        let changed = a
            .actions
            .iter()
            .find(|x| match &e.body {
                Body::ToolUse { tool_use_id, .. } | Body::ToolResult { tool_use_id, .. } => {
                    x.id == *tool_use_id
                }
                _ => false,
            })
            .cloned();
        if a.actions.len() > 100 {
            a.actions.remove(0);
            a.has_older_actions = true;
        }
        if let Some(action) = changed {
            if let Some(old) = self
                .history
                .iter_mut()
                .find(|h| h.agent_id == id && h.action.id == action.id)
            {
                old.action = action;
            } else {
                self.history.push_back(HistoricalAction {
                    agent_id: id.into(),
                    action,
                });
            }
            while self.history.len() > 4096 {
                self.history.pop_front();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn state() -> Activity {
        let mut a = Activity::default();
        a.reset("session", 1);
        a
    }
    fn agent(id: &str, status: &str, ts: i64) -> Fact {
        Fact::Agent {
            id: id.into(),
            launch: None,
            turn: None,
            task: Some(id.into()),
            status: status.into(),
            summary: None,
            ts,
        }
    }
    fn event(id: &str, ts: i64, body: Body) -> ConvoEvent {
        ConvoEvent {
            id: id.into(),
            epoch: 1,
            offset: ts as u64,
            ts,
            body,
        }
    }
    #[test]
    fn launch_result_does_not_complete_child_and_parent_end_is_independent() {
        let mut a = state();
        let mut names = super::super::claude::ToolNames::default();
        for (i, line) in include_str!("fixtures/claude_agents.jsonl")
            .lines()
            .enumerate()
        {
            let p = super::super::claude::parse_line(line, 1, i as u64, 0, &mut names);
            for f in p.facts {
                a.fact(f);
            }
        }
        a.event(
            "main",
            &event("end", i64::MAX - 1, Body::TurnEnd { duration_ms: None }),
        );
        let children: Vec<_> = a
            .snapshot
            .as_ref()
            .unwrap()
            .agents
            .iter()
            .filter(|a| a.id != "main")
            .collect();
        assert_eq!(children.len(), 1);
        assert_eq!(children[0].id, "child");
        assert_eq!(children[0].status, "working");
        a.fact(agent("child", "completed", i64::MAX));
        assert_eq!(
            a.snapshot
                .unwrap()
                .agents
                .iter()
                .find(|a| a.id == "child")
                .unwrap()
                .status,
            "completed"
        );
    }
    #[test]
    fn usage_replaces_message_blocks_and_keeps_children_disjoint() {
        let mut a = state();
        a.event(
            "main",
            &event(
                "turn",
                1,
                Body::UserText {
                    text: "hello".into(),
                    prompt_id: None,
                },
            ),
        );
        for output in [5, 5, 10] {
            a.fact(Fact::Usage {
                agent: "main".into(),
                key: "msg".into(),
                usage: AgentUsage::claude(
                    &json!({"input_tokens":2,"output_tokens":output,"cache_read_input_tokens":100}),
                )
                .unwrap(),
                cumulative: false,
                ts: 2,
            });
        }
        a.fact(Fact::Usage {
            agent: "child".into(),
            key: "msg".into(),
            usage: AgentUsage::claude(&json!({"input_tokens":200,"output_tokens":20})).unwrap(),
            cumulative: false,
            ts: 3,
        });
        let main = &a.snapshot.as_ref().unwrap().agents[0];
        assert_eq!(main.usage.as_ref().unwrap().total_tokens, Some(112));
        assert_eq!(main.turn_usage.as_ref().unwrap().total_tokens, Some(112));
        a.event(
            "main",
            &event(
                "next",
                4,
                Body::UserText {
                    text: "next".into(),
                    prompt_id: None,
                },
            ),
        );
        assert!(a.snapshot.as_ref().unwrap().agents[0].turn_usage.is_none());
        assert!(AgentUsage::claude(&json!({})).is_none());
    }
    #[test]
    fn fast_child_completion_can_precede_launch_result_observation() {
        let mut a = state();
        a.fact(agent("child", "working", 10));
        a.fact(agent("child", "completed", 9));
        let child = &a.snapshot.unwrap().agents[0];
        assert_eq!(child.status, "completed");
        assert_eq!(child.ended_at, Some(9));
        assert_eq!(child.last_observed_at, 10);
    }

    #[test]
    fn source_loss_preserves_facts_and_children_finish_independently() {
        let mut a = state();
        a.fact(agent("one", "working", 1));
        a.fact(agent("two", "working", 1));
        a.fact(agent("one", "completed", 2));
        a.fact(agent("two", "failed", 3));
        a.fact(Fact::Source {
            agent: None,
            available: false,
        });
        let s = a.snapshot.as_ref().unwrap();
        assert_eq!(s.agents[0].status, "completed");
        assert_eq!(s.agents[1].status, "failed");
        assert!(!s.source_available);
        assert_eq!(s.agents[1].last_observed_at, 3);
        a.fact(agent("one", "working", 1));
        assert_eq!(a.snapshot.as_ref().unwrap().agents[0].status, "completed");
        a.reset("fork", 2);
        assert!(a.snapshot.unwrap().agents.is_empty());
    }
    #[test]
    fn codex_request_last_is_not_turn_usage_and_collab_tool_done_is_not_child_done() {
        let mut m = super::super::codex::Mapper::new("thread", 1);
        let mut out = super::super::codex::CodexPolled::default();
        m.message(&json!({"method":"item/completed","params":{"threadId":"thread","turnId":"turn","item":{"id":"launch","type":"collabAgentToolCall","tool":"spawnAgent","status":"completed","receiverThreadIds":["child"],"agentsStates":{"child":{"status":"running"}},"prompt":"Inspect backend"}}}),1,&mut out);
        let mut a = state();
        for f in m.facts.drain(..) {
            a.fact(f);
        }
        assert_eq!(a.snapshot.as_ref().unwrap().agents[0].status, "working");
        let usage = json!({"method":"thread/tokenUsage/updated","params":{"threadId":"thread","turnId":"turn","tokenUsage":{"total":{"inputTokens":100,"outputTokens":10,"cachedInputTokens":80,"totalTokens":110},"last":{"totalTokens":7}}}});
        for _ in 0..2 {
            m.message(&usage, 2, &mut out);
            for f in m.facts.drain(..) {
                a.fact(f);
            }
        }
        let main = a
            .snapshot
            .as_ref()
            .unwrap()
            .agents
            .iter()
            .find(|a| a.id == "main")
            .unwrap();
        assert_eq!(main.usage.as_ref().unwrap().total_tokens, Some(110));
        assert!(main.turn_usage.is_none());
    }
    #[test]
    fn review_wait_is_not_completion_and_history_is_bounded() {
        let mut a = state();
        for i in 0..120 {
            a.event(
                "main",
                &event(
                    &i.to_string(),
                    i,
                    Body::ToolUse {
                        tool_use_id: i.to_string(),
                        name: "Read".into(),
                        summary: "file.rs".into(),
                    },
                ),
            );
        }
        a.event(
            "main",
            &event(
                "plan",
                121,
                Body::PlanProposed {
                    tool_use_id: "plan".into(),
                    session_id: "s".into(),
                    title: None,
                },
            ),
        );
        a.event(
            "main",
            &event("end", 122, Body::TurnEnd { duration_ms: None }),
        );
        let main = &a.snapshot.unwrap().agents[0];
        assert_eq!(main.status, "waiting");
        assert_eq!(main.actions.len(), 100);
    }
}
