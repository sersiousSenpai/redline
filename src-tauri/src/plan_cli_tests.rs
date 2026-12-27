// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
use super::*;
use std::cell::{Cell, RefCell};
use std::collections::HashMap;

const PLAN: &str = "11111111-2222-3333-4444-555555555555";
/// Sat Dec 26 07:16:04 2026 UTC.
const START: i64 = 1_798_269_364;

/// A Mac with some CLIs on it. `terminate` ends the process after `lasts`
/// waits, or never.
#[derive(Default)]
struct Mac {
    records: Vec<CliRecord>,
    started: RefCell<HashMap<u32, i64>>,
    terminals: HashMap<u32, String>,
    front: RefCell<HashMap<String, Front>>,
    asks_about_plan: bool,
    works_behind: bool,
    lasts: Option<u32>,
    signalled: RefCell<Vec<u32>>,
    waits: Cell<u32>,
}

impl Mac {
    /// A claude in dock terminal `t1`, on `session`, saying `status`.
    fn with(pid: u32, session: &str, status: &str) -> Self {
        let mut mac = Mac { lasts: Some(5), ..Default::default() };
        mac.add(pid, session, status, Some("t1"));
        mac
    }
    fn add(&mut self, pid: u32, session: &str, status: &str, terminal: Option<&str>) {
        self.records.push(CliRecord {
            pid,
            session_id: session.into(),
            proc_start: "Sat Dec 26 07:16:04 2026".into(),
            status: status.into(),
            kind: "interactive".into(),
        });
        self.started.borrow_mut().insert(pid, START);
        if let Some(t) = terminal {
            self.terminals.insert(pid, t.into());
            self.front.borrow_mut().insert(t.into(), Front::Program("claude".into()));
        }
    }
    fn release(&self, may_end: MayEnd) -> Result<Release, String> {
        release(self, PLAN, Some("t1"), may_end, "Claude")
    }
}

impl Machine for Mac {
    fn records(&self) -> Vec<CliRecord> { self.records.clone() }
    fn started_at(&self, pid: u32) -> Option<i64> { self.started.borrow().get(&pid).copied() }
    fn terminal_of(&self, pid: u32) -> Option<String> { self.terminals.get(&pid).cloned() }
    fn front(&self, terminal_id: &str) -> Front { self.front.borrow().get(terminal_id).cloned().unwrap_or(Front::Unknown) }
    fn asks_about_plan(&self, _: &str) -> bool { self.asks_about_plan }
    fn works_behind(&self, _: &str, since: i64) -> bool { assert_eq!(since, START); self.works_behind }
    fn terminate(&self, pid: u32) { self.signalled.borrow_mut().push(pid); }
    fn wait(&self, _: Duration) {
        self.waits.set(self.waits.get() + 1);
        if self.lasts.is_some_and(|n| self.waits.get() >= n) {
            for pid in self.signalled.borrow().iter() {
                self.started.borrow_mut().remove(pid);
                if let Some(t) = self.terminals.get(pid) {
                    self.front.borrow_mut().insert(t.clone(), Front::Shell);
                }
            }
        }
    }
}

fn free(terminal: Option<&str>) -> Result<Release, String> {
    Ok(Release::Free { terminal_id: terminal.map(Into::into) })
}

#[test]
fn an_exited_cli_leaves_the_conversation_free() {
    // No record at all.
    let mac = Mac::default();
    assert_eq!(mac.release(MayEnd::Idle), free(None));
    // A record whose process is gone.
    let mac = Mac::with(70, PLAN, "idle");
    mac.started.borrow_mut().clear();
    mac.front.borrow_mut().insert("t1".into(), Front::Shell);
    assert_eq!(mac.release(MayEnd::Idle), free(None));
    assert!(mac.signalled.borrow().is_empty());
}

#[test]
fn an_idle_cli_is_ended_alone_and_its_terminal_handed_back() {
    for (status, asks) in [("idle", false), ("waiting", true)] {
        let mut mac = Mac::with(70, PLAN, status);
        mac.asks_about_plan = asks;
        // Another conversation's CLI beside it is nobody's business.
        mac.add(71, "someone-else", "idle", Some("t2"));
        assert_eq!(mac.release(MayEnd::Idle), free(Some("t1")), "{status}");
        assert_eq!(*mac.signalled.borrow(), [70], "one process, by its own pid");
    }
}

#[test]
fn a_working_cli_is_ended_only_when_the_user_said_so() {
    // Busy; a tool's permission prompt mid-turn; a background shell; no word.
    for status in ["busy", "waiting", "shell", ""] {
        let mac = Mac::with(70, PLAN, status);
        assert_eq!(mac.release(MayEnd::Idle), Ok(Release::Busy), "{status}");
        assert!(mac.signalled.borrow().is_empty(), "{status}");
        assert_eq!(mac.release(MayEnd::Working), free(Some("t1")), "{status}");
        assert_eq!(*mac.signalled.borrow(), [70]);
    }
}

/// The plan's own prompt says `waiting` over whatever still runs behind it.
#[test]
fn a_plans_prompt_with_background_work_behind_it_is_asked_about_first() {
    let mut mac = Mac::with(70, PLAN, "waiting");
    (mac.asks_about_plan, mac.works_behind) = (true, true);
    assert_eq!(mac.release(MayEnd::Idle), Ok(Release::Busy));
    assert!(mac.signalled.borrow().is_empty());
    assert_eq!(mac.release(MayEnd::Working), free(Some("t1")));
}

#[test]
fn background_work_runs_until_the_conversation_hears_it_ended() {
    let at = "2026-12-26T07:20:00.000Z";
    let shell = format!(r#"{{"type":"user","timestamp":"{at}","toolUseResult":{{"stdout":"","backgroundTaskId":"b1"}}}}"#);
    let agent = format!(r#"{{"type":"user","timestamp":"{at}","toolUseResult":{{"isAsync":true,"status":"async_launched","agentId":"a1"}}}}"#);
    let ended = |id: &str| format!(r#"{{"type":"queue-operation","operation":"enqueue","content":"<task-notification>\n<task-id>{id}</task-id>\n<status>completed</status>"}}"#);
    let stopped = r#"{"type":"user","toolUseResult":{"message":"Successfully stopped task: b1","task_id":"b1"}}"#.to_string();
    // A subagent that was waited for is no background work.
    let waited = format!(r#"{{"type":"user","timestamp":"{at}","toolUseResult":{{"status":"completed","agentId":"a2"}}}}"#);
    let runs = |rows: &[&String], since: i64| background_work(rows.iter().map(|r| r.as_str()).collect::<Vec<_>>().join("\n").as_bytes(), since);
    assert!(runs(&[&shell], START));
    assert!(runs(&[&agent], START));
    assert!(!runs(&[&shell, &agent, &ended("b1"), &ended("a1")], START));
    assert!(runs(&[&shell, &agent, &ended("b1")], START));
    assert!(!runs(&[&shell, &stopped], START));
    assert!(!runs(&[&waited], START));
    assert!(!runs(&[&shell, &agent], START + 3600), "an earlier CLI's went with it");
    assert!(!runs(&[], START));
}

#[test]
fn the_automatic_resume_only_looks() {
    assert_eq!(Mac::with(70, PLAN, "idle").release(MayEnd::Nothing), Ok(Release::Idle));
    let mac = Mac::with(70, PLAN, "busy");
    assert_eq!(mac.release(MayEnd::Nothing), Ok(Release::Busy));
    assert!(mac.signalled.borrow().is_empty());
}

#[test]
fn another_apps_terminal_is_never_touched() {
    let mut mac = Mac::default();
    mac.add(70, PLAN, "idle", None);
    for may_end in [MayEnd::Nothing, MayEnd::Idle, MayEnd::Working] {
        assert_eq!(mac.release(may_end), Ok(Release::Elsewhere));
    }
    assert!(mac.signalled.borrow().is_empty());
}

#[test]
fn a_reused_pid_is_not_the_cli() {
    // The record outlived its CLI (a crash), and something else has the pid.
    let mac = Mac::with(70, PLAN, "idle");
    mac.started.borrow_mut().insert(70, START + 9_000);
    mac.front.borrow_mut().insert("t1".into(), Front::Shell);
    assert_eq!(mac.release(MayEnd::Working), free(None));
    assert!(mac.signalled.borrow().is_empty());
}

#[test]
fn a_cli_that_moved_to_another_conversation_is_left_alone() {
    // `/clear` in the plan's terminal: the plan's conversation isn't open.
    let mac = Mac::with(70, "the-conversation-after-clear", "idle");
    assert_eq!(mac.release(MayEnd::Working), free(None));
    assert!(mac.signalled.borrow().is_empty());
}

#[test]
fn what_cannot_be_confirmed_is_said_and_not_ended() {
    let unsure = |mac: &Mac| match mac.release(MayEnd::Working) {
        Ok(Release::Unsure { why }) => why,
        other => panic!("{other:?}"),
    };
    // A CLI in the plan's terminal that keeps no record.
    let mac = Mac::default();
    mac.front.borrow_mut().insert("t1".into(), Front::Program("claude".into()));
    assert!(unsure(&mac).contains("can't tell which conversation"));
    // Two copies already.
    let mut mac = Mac::with(70, PLAN, "idle");
    mac.add(71, PLAN, "idle", Some("t2"));
    assert!(unsure(&mac).contains("two terminals"));
    // A headless turn on the conversation.
    let mut mac = Mac::with(70, PLAN, "busy");
    mac.records[0].kind = "print".into();
    assert!(unsure(&mac).contains("Try again"));
    assert!(mac.signalled.borrow().is_empty());
    // Any other program in that terminal isn't a CLI: nothing to be unsure of.
    let mac = Mac::default();
    mac.front.borrow_mut().insert("t1".into(), Front::Program("vim".into()));
    assert_eq!(mac.release(MayEnd::Idle), free(None));
}

#[test]
fn a_cli_that_will_not_end_is_an_error_within_seconds() {
    let mut mac = Mac::with(70, PLAN, "idle");
    mac.lasts = None;
    let error = mac.release(MayEnd::Idle).unwrap_err();
    assert!(error.contains("didn't close"), "{error}");
    assert_eq!(*mac.signalled.borrow(), [70], "told once, never escalated");
    assert_eq!(mac.waits.get(), 60);
}

#[test]
fn a_cli_that_exits_on_its_own_first_is_simply_free() {
    // Gone between the button and the look, or while we were telling it to.
    let mut mac = Mac::with(70, PLAN, "idle");
    mac.lasts = Some(0);
    assert_eq!(mac.release(MayEnd::Idle), free(Some("t1")));

    // Gone between the look and the signal, its pid already someone else's.
    struct Reused(Mac, Cell<u32>);
    impl Machine for Reused {
        fn records(&self) -> Vec<CliRecord> { self.0.records() }
        fn started_at(&self, _: u32) -> Option<i64> {
            self.1.set(self.1.get() + 1);
            Some(if self.1.get() == 1 { START } else { START + 60 })
        }
        fn terminal_of(&self, pid: u32) -> Option<String> { self.0.terminal_of(pid) }
        fn front(&self, _: &str) -> Front { Front::Shell }
        fn asks_about_plan(&self, _: &str) -> bool { false }
        fn works_behind(&self, _: &str, _: i64) -> bool { false }
        fn terminate(&self, pid: u32) { self.0.terminate(pid) }
        fn wait(&self, pause: Duration) { self.0.wait(pause) }
    }
    let mac = Reused(Mac::with(70, PLAN, "idle"), Cell::new(0));
    assert_eq!(release(&mac, PLAN, Some("t1"), MayEnd::Idle, "Claude"), free(Some("t1")));
    assert!(mac.0.signalled.borrow().is_empty());
}

#[test]
fn a_terminal_that_went_with_its_cli_is_not_handed_back() {
    let mut mac = Mac::with(70, PLAN, "idle");
    mac.terminals.insert(70, "t9".into());
    mac.front.borrow_mut().insert("t1".into(), Front::Unknown);
    // t9 has no shell to come back to.
    mac.lasts = None;
    mac.signalled.borrow_mut().clear();
    let ended = Mac { lasts: Some(1), ..mac };
    // The fake puts a shell in front of the terminal it ends in; take it away.
    struct Dies(Mac);
    impl Machine for Dies {
        fn records(&self) -> Vec<CliRecord> { self.0.records() }
        fn started_at(&self, pid: u32) -> Option<i64> { self.0.started_at(pid) }
        fn terminal_of(&self, pid: u32) -> Option<String> { self.0.terminal_of(pid) }
        fn front(&self, _: &str) -> Front { Front::Unknown }
        fn asks_about_plan(&self, s: &str) -> bool { self.0.asks_about_plan(s) }
        fn works_behind(&self, s: &str, at: i64) -> bool { self.0.works_behind(s, at) }
        fn terminate(&self, pid: u32) { self.0.terminate(pid) }
        fn wait(&self, pause: Duration) { self.0.wait(pause) }
    }
    assert_eq!(release(&Dies(ended), PLAN, Some("t1"), MayEnd::Idle, "Claude"), free(None));
}

#[test]
fn a_cli_without_records_is_only_looked_at() {
    let mac = Mac::default();
    mac.front.borrow_mut().insert("t1".into(), Front::Program("sh".into()));
    assert!(matches!(release_unrecorded(&mac, Some("t1"), "Codex"), Release::Unsure { why } if why.starts_with("Codex is still open")));
    mac.front.borrow_mut().insert("t1".into(), Front::Shell);
    assert_eq!(release_unrecorded(&mac, Some("t1"), "Codex"), Release::Free { terminal_id: None });
    assert_eq!(release_unrecorded(&mac, None, "Cursor"), Release::Free { terminal_id: None });
}

#[test]
fn the_recorded_start_reads_as_the_kernels() {
    assert_eq!(lstart_utc(START), "Sat Dec 26 07:16:04 2026");
    assert!(same_start("Sat Dec 26 07:16:04 2026", START));
    assert!(same_start("Thu Jan  1 00:00:00 1970", 0), "ps pads a day with a space");
    assert!(same_start("Thu Feb 29 23:59:59 2024", 1_709_251_199));
    assert!(!same_start("Sat Dec 26 07:16:05 2026", START));
    assert!(!same_start("", START), "no recorded start confirms nothing");
}

#[test]
fn the_last_tool_of_a_transcript_tail() {
    let tail = concat!(
        r#"{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Bash"}]}}"#, "\n",
        r#"{"type":"assistant","message":{"content":[{"type":"text","text":"x"},{"type":"tool_use","name":"ExitPlanMode"}]}}"#, "\n",
        r#"{"type":"user","message":{"content":"plain"}}"#, "\n", "not json",
    );
    assert_eq!(last_tool(tail).as_deref(), Some("ExitPlanMode"));
    assert_eq!(last_tool(""), None);
}

/// The real kernel, a real process and a real signal: a child of this test.
#[cfg(target_os = "macos")]
#[test]
fn ends_a_real_process_and_only_that_one() {
    let mut child = std::process::Command::new("/bin/sleep").arg("30").spawn().unwrap();
    let mut bystander = std::process::Command::new("/bin/sleep").arg("30").spawn().unwrap();
    let started = libproc::started_at(child.id()).expect("a live process has a start time");
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() as i64;
    assert!((0..5).contains(&(now - started)), "{started} vs {now}");
    assert_eq!(libproc::name(child.id()).as_deref(), Some("sleep"));
    // Stopped, as by Ctrl-Z: it still has to take the signal.
    // SAFETY: our own child.
    unsafe { libc::kill(child.id() as libc::pid_t, libc::SIGSTOP) };
    end_process(child.id());
    // Unreaped it is a zombie, which counts as gone.
    let gone = (0..50).any(|_| { std::thread::sleep(Duration::from_millis(20)); libproc::started_at(child.id()).is_none() });
    assert!(gone);
    assert!(libproc::started_at(bystander.id()).is_some());
    let _ = child.wait();
    let _ = bystander.kill();
    let _ = bystander.wait();
}

#[test]
fn records_are_read_from_disk_and_the_rest_ignored() {
    let dir = std::env::temp_dir().join(format!("rl-plan-cli-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("70.json"), format!(r#"{{"pid":70,"sessionId":"{PLAN}","procStart":"Sat Dec 26 07:16:04 2026","status":"idle","kind":"interactive","version":"2.1.358","peerFeatures":["x"]}}"#)).unwrap();
    std::fs::write(dir.join("71.json"), "{half").unwrap();
    std::fs::write(dir.join("70.abc.key"), "{}").unwrap();
    let rows = read_records(&dir);
    assert_eq!(rows.len(), 1);
    assert_eq!((rows[0].pid, rows[0].session_id.as_str(), rows[0].status.as_str()), (70, PLAN, "idle"));
    assert!(read_records(&dir.join("absent")).is_empty());
    let _ = std::fs::remove_dir_all(&dir);
}
