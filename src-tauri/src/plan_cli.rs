// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
//! Who has a plan's conversation open, and letting go of it for Reattach.
//!
//! A plan's hold can end while its CLI lives on: the hook's timeout passes,
//! Esc is pressed, Redline restarts and the PTY helper keeps the terminal.
//! Resuming it then would run one conversation twice. So Reattach asks here
//! first, and a CLI that is only waiting is ended before the resume.
//!
//! The rules, in order of weight:
//! - One process is ever signalled, by its own pid: never the shell, never a
//!   process group.
//! - Only a CLI confirmed three ways, read again right before the signal: the
//!   pid is alive, the kernel's start time for it is the one the CLI recorded,
//!   and the conversation it says it has open is this plan's. The record is
//!   the CLI's own, `~/.claude/sessions/<pid>.json`; it follows a `/clear` or
//!   a `/resume`, and it outlives a Redline restart.
//! - Anything less certain is said, not acted on.
//!
//! Measured in docs/protocol-verification.md, experiment (q).

use std::path::Path;
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::pty::{self, PtyState};
use crate::pty_local::libproc;

/// SIGTERM ends a CLI in 0.5–0.7 s; past this it isn't going to.
const END_WAIT: Duration = Duration::from_secs(6);
/// The shell takes its terminal back within a frame or two of that.
const SHELL_WAIT: Duration = Duration::from_secs(2);
const POLL: Duration = Duration::from_millis(100);

/// One CLI's record of itself.
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub(crate) struct CliRecord {
    pid: u32,
    session_id: String,
    /// `ps -o lstart`, in UTC.
    proc_start: String,
    /// `busy`, `idle`, `waiting` (on an answer in its terminal), or others.
    status: String,
    kind: String,
}

/// What is in front of a terminal.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Front {
    /// The shell itself: nothing is running in it.
    Shell,
    /// A program, by the kernel's name for it.
    Program(String),
    /// The terminal is gone, or can't be read.
    Unknown,
}

/// How far a Reattach may go to get the conversation back.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MayEnd {
    /// Look only: the automatic resume, which never ends anything.
    Nothing,
    /// A CLI that is only waiting.
    Idle,
    /// A working one too: the user said to stop it.
    Working,
}

/// The conversation, as Reattach finds it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "lowercase", rename_all_fields = "camelCase")]
pub enum Release {
    /// Nothing has it open. `terminal_id`: the tab whose CLI was just ended,
    /// its shell in front again.
    Free { terminal_id: Option<String> },
    /// Open and waiting; not ended, because it wasn't asked to be.
    Idle,
    /// Open and working: ask the user first.
    Busy,
    /// Open in another app's terminal.
    Elsewhere,
    /// Something may have it open, and Redline can't tell what.
    Unsure { why: String },
    /// Its CLI is held on the plan in Redline right now: it came back by
    /// itself, and must not be ended.
    Held,
}

/// The machine, as far as this reads and touches it.
pub(crate) trait Machine {
    fn records(&self) -> Vec<CliRecord>;
    /// When the process started, unix seconds; `None` when there is none.
    fn started_at(&self, pid: u32) -> Option<i64>;
    /// The dock terminal it runs in.
    fn terminal_of(&self, pid: u32) -> Option<String>;
    fn front(&self, terminal_id: &str) -> Front;
    /// The CLI's open question is this plan's own "Would you like to proceed?".
    fn asks_about_plan(&self, session_id: &str) -> bool;
    /// Something it started in the background since `since` (unix seconds) is
    /// still running.
    fn works_behind(&self, session_id: &str, since: i64) -> bool;
    fn terminate(&self, pid: u32);
    fn wait(&self, pause: Duration);
}

/// The one CLI that has a conversation open in a dock terminal.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Confirmed {
    pid: u32,
    started_at: i64,
    terminal_id: String,
    working: bool,
}

enum Found {
    Nothing,
    Here(Confirmed),
    Elsewhere,
    Unsure(String),
}

/// `label` names the CLI in what the user reads.
fn find(m: &impl Machine, session_id: &str, plan_terminal: Option<&str>, label: &str) -> Found {
    let mut here: Vec<Confirmed> = Vec::new();
    let records = m.records();
    for r in records.iter().filter(|r| r.session_id == session_id) {
        // No process, or a later one wearing its pid: that CLI is gone.
        let Some(started_at) = m.started_at(r.pid) else { continue };
        if !same_start(&r.proc_start, started_at) {
            continue;
        }
        if r.kind != "interactive" {
            return Found::Unsure(format!("{label} is answering something else in this conversation. Try again when it has finished."));
        }
        let Some(terminal_id) = m.terminal_of(r.pid) else { return Found::Elsewhere };
        // `idle` is nothing running behind it either: that says `busy` for a
        // subagent and `shell` for a command. The plan's own prompt hides both.
        let waiting = r.status == "idle"
            || (r.status == "waiting" && m.asks_about_plan(session_id) && !m.works_behind(session_id, started_at));
        here.push(Confirmed { pid: r.pid, started_at, terminal_id, working: !waiting });
    }
    match (here.pop(), here.is_empty()) {
        (Some(cli), true) => Found::Here(cli),
        (Some(_), false) => Found::Unsure(format!("This conversation is open in two terminals. Quit {label} in one of them, then try again.")),
        (None, _) => match plan_terminal.map(|t| (t, m.front(t))) {
            // A CLI with no record of itself, in the plan's own terminal.
            Some((terminal, Front::Program(name))) if is_cli(&name) && !records.iter().any(|r| {
                m.started_at(r.pid).is_some_and(|at| same_start(&r.proc_start, at)) && m.terminal_of(r.pid).as_deref() == Some(terminal)
            }) => Found::Unsure(format!("{label} is still open in this plan's terminal, and Redline can't tell which conversation it has open. Quit it there, then try again.")),
            _ => Found::Nothing,
        },
    }
}

/// Get the conversation free, ending the CLI that has it open if `may_end`
/// allows. An `Err` is a CLI that was told to end and didn't.
pub(crate) fn release(m: &impl Machine, session_id: &str, plan_terminal: Option<&str>, may_end: MayEnd, label: &str) -> Result<Release, String> {
    let cli = match find(m, session_id, plan_terminal, label) {
        Found::Nothing => return Ok(Release::Free { terminal_id: None }),
        Found::Elsewhere => return Ok(Release::Elsewhere),
        Found::Unsure(why) => return Ok(Release::Unsure { why }),
        Found::Here(cli) => cli,
    };
    match may_end {
        MayEnd::Nothing => return Ok(if cli.working { Release::Busy } else { Release::Idle }),
        MayEnd::Idle if cli.working => return Ok(Release::Busy),
        MayEnd::Idle | MayEnd::Working => {}
    }
    // `find` read the pid's conversation and start time a moment ago; the
    // start is read once more, so a CLI that exited since is not signalled
    // under whoever has its pid now.
    let alive = || m.started_at(cli.pid) == Some(cli.started_at);
    if alive() {
        m.terminate(cli.pid);
    }
    if !wait_until(m, END_WAIT, || !alive()) {
        return Err(format!("{label} didn't close. Quit it in its terminal, then try again."));
    }
    // Typed too soon, the resume would go to the CLI's last breath.
    let shell_back = wait_until(m, SHELL_WAIT, || m.front(&cli.terminal_id) == Front::Shell);
    Ok(Release::Free { terminal_id: shell_back.then_some(cli.terminal_id) })
}

/// The same question for a CLI that keeps no record Redline can read: all it
/// has is what is in front of the plan's terminal, so nothing is ever ended.
pub(crate) fn release_unrecorded(m: &impl Machine, plan_terminal: Option<&str>, label: &str) -> Release {
    match plan_terminal.map(|t| m.front(t)) {
        Some(Front::Program(name)) if is_cli(&name) => {
            Release::Unsure { why: format!("{label} is still open in this plan's terminal. Quit it there, then try again.") }
        }
        _ => Release::Free { terminal_id: None },
    }
}

fn wait_until(m: &impl Machine, limit: Duration, done: impl Fn() -> bool) -> bool {
    let mut waited = Duration::ZERO;
    loop {
        if done() {
            return true;
        }
        if waited >= limit {
            return false;
        }
        m.wait(POLL);
        waited += POLL;
    }
}

/// A coding CLI's process name. Claude's older builds run under their version
/// number (`pty_local::comm_name`), Cursor under node, and Codex behind its
/// launcher's `sh`.
fn is_cli(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    ["claude", "codex", "sh", "node", "agent", "cursor-agent", "agy"].contains(&name.as_str())
        || (name.contains('.') && name.split('.').all(|part| !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit())))
}

/// The CLI's `Sat Dec 26 07:16:04 2026` against the kernel's seconds.
fn same_start(recorded: &str, started_at: i64) -> bool {
    let words: Vec<&str> = recorded.split_whitespace().collect();
    !words.is_empty() && words == lstart_utc(started_at).split_whitespace().collect::<Vec<_>>()
}

/// `ps -o lstart` of a unix time, in UTC.
fn lstart_utc(at: i64) -> String {
    const DAYS: [&str; 7] = ["Thu", "Fri", "Sat", "Sun", "Mon", "Tue", "Wed"];
    const MONTHS: [&str; 12] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    let (days, secs) = (at.div_euclid(86_400), at.rem_euclid(86_400));
    // Days to a civil date, counting years from March.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!(
        "{} {} {day} {:02}:{:02}:{:02} {year}",
        DAYS[days.rem_euclid(7) as usize], MONTHS[(month - 1) as usize], secs / 3600, secs / 60 % 60, secs % 60
    )
}

/// This Mac.
struct Live<'a> {
    pty: &'a PtyState,
}

impl Machine for Live<'_> {
    fn records(&self) -> Vec<CliRecord> {
        crate::claude_proc::claude_config_dir().map(|dir| read_records(&dir.join("sessions"))).unwrap_or_default()
    }
    fn started_at(&self, pid: u32) -> Option<i64> {
        libproc::started_at(pid)
    }
    fn terminal_of(&self, pid: u32) -> Option<String> {
        pty::terminal_of_pid(self.pty, pid)
    }
    fn front(&self, terminal_id: &str) -> Front {
        match pty::foreground_snapshot(self.pty).into_iter().find(|(id, ..)| id == terminal_id) {
            Some((_, Some(shell), Some(front))) if shell == front => Front::Shell,
            Some((_, Some(_), Some(front))) => libproc::name(front).map_or(Front::Unknown, Front::Program),
            _ => Front::Unknown,
        }
    }
    fn asks_about_plan(&self, session_id: &str) -> bool {
        crate::claude_proc::find_transcript(session_id)
            .and_then(|path| crate::term_attention::read_tail(&path))
            .is_some_and(|tail| last_tool(&tail).as_deref() == Some("ExitPlanMode"))
    }
    fn works_behind(&self, session_id: &str, since: i64) -> bool {
        crate::claude_proc::find_transcript(session_id)
            .and_then(|path| std::fs::File::open(path).ok())
            .is_none_or(|file| background_work(std::io::BufReader::new(file), since))
    }
    fn terminate(&self, pid: u32) {
        end_process(pid);
    }
    fn wait(&self, pause: Duration) {
        std::thread::sleep(pause);
    }
}

/// SIGTERM to one process. A stopped one (Ctrl-Z) takes it only once it runs.
#[cfg(unix)]
fn end_process(pid: u32) {
    let Ok(pid) = libc::pid_t::try_from(pid) else { return };
    // 0 and 1 are never a CLI, and 0 would mean Redline's own group.
    if pid <= 1 {
        return;
    }
    // SAFETY: plain signals to a positive pid, i.e. exactly one process.
    unsafe {
        libc::kill(pid, libc::SIGTERM);
        libc::kill(pid, libc::SIGCONT);
    }
}
#[cfg(not(unix))]
fn end_process(_pid: u32) {}

fn read_records(dir: &Path) -> Vec<CliRecord> {
    let Ok(entries) = std::fs::read_dir(dir) else { return Vec::new() };
    entries
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path.extension().is_some_and(|ext| ext == "json"))
        .filter_map(|path| {
            // A record caught mid-write reads whole a moment later.
            (0..3).find_map(|attempt| {
                if attempt > 0 {
                    std::thread::sleep(Duration::from_millis(30));
                }
                serde_json::from_str(&std::fs::read_to_string(&path).ok()?).ok()
            })
        })
        .collect()
}

/// The last tool a transcript's tail called.
fn last_tool(tail: &str) -> Option<String> {
    tail.lines().rev().find_map(|line| {
        let row: serde_json::Value = serde_json::from_str(line).ok()?;
        row.pointer("/message/content")?.as_array()?.iter().rev()
            .find(|block| block["type"] == "tool_use")
            .and_then(|block| block["name"].as_str().map(str::to_string))
    })
}

/// Whether a transcript has a background command or subagent that began since
/// `since` (unix seconds) and hasn't been heard to end. The whole file, line by
/// line: one can have started any number of turns ago.
fn background_work(transcript: impl std::io::BufRead, since: i64) -> bool {
    let mut running = std::collections::HashSet::new();
    for line in transcript.split(b'\n').map_while(Result::ok) {
        let line = String::from_utf8_lossy(&line);
        // Its end, told to the conversation in whatever row carries it.
        for id in line.split("<task-id>").skip(1).filter_map(|rest| rest.split_once("</task-id>")) {
            running.remove(id.0);
        }
        if !["backgroundTaskId", "isAsync", "task_id"].iter().any(|key| line.contains(key)) {
            continue;
        }
        let Ok(row) = serde_json::from_str::<serde_json::Value>(&line) else { continue };
        let result = &row["toolUseResult"];
        // Stopped by the agent.
        if let Some(id) = result["task_id"].as_str() {
            running.remove(id);
        }
        // An earlier CLI's ended with it.
        let began = row["timestamp"].as_str().and_then(crate::transcript::iso_millis);
        if began.is_some_and(|at| at < since * 1000) {
            continue;
        }
        if let Some(id) = result["backgroundTaskId"].as_str().or_else(|| result["agentId"].as_str().filter(|_| result["isAsync"] == true)) {
            running.insert(id.to_string());
        }
    }
    !running.is_empty()
}

/// Get a plan's conversation free for a resume (`MayEnd` says how far to go).
/// Waits seconds for a CLI to exit: off the main thread (`OFF_MAIN_COMMANDS`).
#[tauri::command]
pub fn plan_cli_release(
    pty: tauri::State<'_, PtyState>,
    pending: tauri::State<'_, crate::PendingResponses>,
    session_id: String,
    terminal_id: Option<String>,
    backend: Option<String>,
    may_end: MayEnd,
) -> Result<Release, String> {
    if pending.has(&session_id) {
        return Ok(Release::Held);
    }
    let live = Live { pty: &pty };
    let label = match backend.unwrap_or_default().trim().to_ascii_lowercase().as_str() {
        "codex" => "Codex",
        "cursor" => "Cursor",
        "antigravity" => "Antigravity",
        _ => "Claude",
    };
    if label != "Claude" {
        return Ok(release_unrecorded(&live, terminal_id.as_deref(), label));
    }
    let released = release(&live, &session_id, terminal_id.as_deref(), may_end, label);
    tracing::info!(session_id = %session_id, ?may_end, ?released, "plan CLI release");
    released
}

/// Whether a dock terminal is back at its shell, with nothing running in it.
/// `false` when that can't be told: what asks is about to close it.
#[tauri::command]
pub fn pty_at_shell(pty: tauri::State<'_, PtyState>, id: String) -> bool {
    Live { pty: &pty }.front(&id) == Front::Shell
}

#[cfg(test)]
#[path = "plan_cli_tests.rs"]
mod tests;
