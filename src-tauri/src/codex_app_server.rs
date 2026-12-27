// SPDX-License-Identifier: Apache-2.0
//! Codex app-server clients: JSONL for headless seats and a private Unix
//! WebSocket connection for approval in an existing terminal thread.
//!
//! Headless seats own one-shot child servers. Plan approval addresses the
//! existing server behind the terminal that produced the plan.

use std::cmp::Ordering;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;

/// Explicit env/settings choices win. Otherwise select the newest capable
/// installed Codex, independent of who installed it. Versions and capability
/// probes share the binary-identity cache, so an upgrade takes effect without
/// restarting Redline. A login shell remains the final, expensive fallback.
pub fn resolve_codex_bin() -> String {
    if let Some(path) = std::env::var(crate::seat::ENV_CODEX_BIN)
        .ok()
        .map(|p| p.trim().to_string())
        .filter(|p| !p.is_empty())
    {
        return path;
    }
    if let Some(path) = crate::seat::codex_bin_override() {
        return path;
    }
    let candidates = binary_candidates();
    let versions = candidates
        .iter()
        .map(|path| {
            let path = path.to_string_lossy().into_owned();
            let version = codex_version(&path);
            (path, version)
        })
        .collect();
    if let Some(path) = newest_capable_candidate(versions, |path| codex_capability(path).0) {
        return path;
    }
    // Cached in `binprobe` — same reasoning as the claude resolver: an
    // interactive login shell is the most expensive thing on this path, and
    // its answer only changes when the user's rc files do.
    crate::binprobe::login_shell_which("codex").unwrap_or_else(|| "codex".to_string())
}

/// Discovery order only breaks version ties; location is not freshness.
fn codex_install_locations() -> Vec<PathBuf> {
    let mut paths = vec![PathBuf::from(CHATGPT_APP_CODEX), crate::codex_profile::codex_home().join("redline-runtime/node_modules/.bin/codex")];
    if let Some(home) = std::env::var_os("HOME").map(PathBuf::from) {
        // A per-user copy of the same bundle (~/Applications).
        paths.push(home.join("Applications/ChatGPT.app/Contents/Resources/codex"));
        paths.push(home.join(".local/bin/codex"));
    }
    paths.push(PathBuf::from("/opt/homebrew/bin/codex"));
    paths.push(PathBuf::from("/usr/local/bin/codex"));
    paths
}

/// User-invoked installation into a private prefix. Existing bundle/global
/// installs remain available for rollback; activation happens after validation.
#[tauri::command]
pub async fn install_codex_cli(settings: tauri::State<'_, crate::Settings>) -> Result<String, String> {
    let path = tokio::task::spawn_blocking(|| {
        static INSTALL: std::sync::Mutex<()> = std::sync::Mutex::new(());
        let _guard = INSTALL.try_lock().map_err(|_| "Codex installation is already running".to_string())?;
        let npm = crate::binprobe::login_shell_which("npm").ok_or("Install Node.js/npm, or use Locate CLI to choose an existing Codex installation.")?;
        // Stage each candidate separately: a failed update must not replace
        // the binary used by an existing conversation or selected override.
        let prefix = crate::codex_profile::codex_home().join("redline-runtime").join("versions").join(uuid::Uuid::new_v4().to_string());
        let mut command = std::process::Command::new(&npm);
        command.args(["install", "--no-audit", "--no-fund", "--prefix"]).arg(&prefix).arg("@openai/codex@latest");
        // npm's shebang and package installer need Node beside the npm binary.
        if let Some(parent) = Path::new(&npm).parent() {
            command.env("PATH", format!("{}:{}", parent.display(), std::env::var("PATH").unwrap_or_default()));
        }
        let output = crate::binprobe::bounded_output(&mut command, 120).map_err(|error| format!("Codex installation did not complete: {error}"))?;
        if !output.status.success() { return Err(format!("Codex installation failed: {}", String::from_utf8_lossy(&output.stderr).chars().take(1500).collect::<String>())); }
        let binary = prefix.join("node_modules/.bin/codex").to_string_lossy().into_owned();
        forget_codex_capability(&binary);
        if !codex_capability(&binary).0 || !supports_plan_handoff(codex_version(&binary).as_ref()) { return Err("The installed Codex does not support Redline's required interfaces. The previous CLI is still selected.".into()); }
        Ok(binary)
    }).await.map_err(|error| error.to_string())??;
    crate::seat::set_codex_bin_override(&settings.db, &path)?;
    Ok(path)
}

/// Existing known and PATH installs, deduplicated by their actual target.
/// Keep the friendly original path for display and commands (e.g. Homebrew's
/// stable symlink, rather than a version-specific Caskroom path).
pub fn binary_candidates() -> Vec<PathBuf> {
    let mut paths = codex_install_locations();
    if let Some(path) = std::env::var_os("PATH") {
        paths.extend(std::env::split_paths(&path).map(|dir| dir.join("codex")));
    }
    let mut seen = HashSet::new();
    paths
        .into_iter()
        .filter(|path| {
            path.is_file()
                && seen.insert(std::fs::canonicalize(path).unwrap_or_else(|_| path.clone()))
        })
        .collect()
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CodexVersion {
    major: u64,
    minor: u64,
    patch: u64,
    prerelease: Option<String>,
}

impl std::fmt::Display for CodexVersion {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}.{}.{}", self.major, self.minor, self.patch)?;
        if let Some(tail) = &self.prerelease {
            write!(f, "-{tail}")?;
        }
        Ok(())
    }
}

impl Ord for CodexVersion {
    fn cmp(&self, other: &Self) -> Ordering {
        (self.major, self.minor, self.patch)
            .cmp(&(other.major, other.minor, other.patch))
            .then_with(|| match (&self.prerelease, &other.prerelease) {
                (None, None) => Ordering::Equal,
                (None, Some(_)) => Ordering::Greater,
                (Some(_), None) => Ordering::Less,
                (Some(a), Some(b)) => {
                    let mut a = a.split('.');
                    let mut b = b.split('.');
                    loop {
                        match (a.next(), b.next()) {
                            (None, None) => break Ordering::Equal,
                            (None, Some(_)) => break Ordering::Less,
                            (Some(_), None) => break Ordering::Greater,
                            (Some(a), Some(b)) => {
                                let order = match (a.parse::<u64>(), b.parse::<u64>()) {
                                    (Ok(a), Ok(b)) => a.cmp(&b),
                                    (Ok(_), Err(_)) => Ordering::Less,
                                    (Err(_), Ok(_)) => Ordering::Greater,
                                    _ => a.cmp(b),
                                };
                                if order != Ordering::Equal {
                                    break order;
                                }
                            }
                        }
                    }
                }
            })
    }
}

impl PartialOrd for CodexVersion {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

/// Parse only a real version banner, not an rc message containing a number.
pub fn parse_codex_version(text: &str) -> Option<CodexVersion> {
    let line = text.lines().next()?.trim().strip_prefix("codex-cli ")?;
    let token = line.split_whitespace().next()?;
    let (core, prerelease) = match token.split_once('-') {
        Some((core, tail))
            if !tail.is_empty()
                && tail.split('.').all(|part| {
                    !part.is_empty()
                        && part.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
                        && !(part.len() > 1
                            && part.starts_with('0')
                            && part.bytes().all(|c| c.is_ascii_digit()))
                }) =>
        {
            (core, Some(tail.to_string()))
        }
        Some(_) => return None,
        None => (token, None),
    };
    let mut parts = core.split('.');
    let mut number = || {
        let part = parts.next()?;
        (!part.is_empty()
            && !(part.len() > 1 && part.starts_with('0'))
            && part.bytes().all(|c| c.is_ascii_digit()))
        .then(|| part.parse().ok())
        .flatten()
    };
    let (major, minor, patch) = (number()?, number()?, number()?);
    if parts.next().is_some() {
        return None;
    }
    Some(CodexVersion {
        major,
        minor,
        patch,
        prerelease,
    })
}

static VERSIONS: OnceLock<crate::binprobe::Cache<Option<CodexVersion>>> = OnceLock::new();

pub fn codex_version(bin: &str) -> Option<CodexVersion> {
    crate::binprobe::cached(&VERSIONS, bin, || {
        crate::binprobe::bounded_output(std::process::Command::new(bin).arg("--version"), 4)
            .ok()
            .filter(|out| out.status.success())
            .and_then(|out| parse_codex_version(&String::from_utf8_lossy(&out.stdout)))
    })
}

/// Minimum CLI whose live-thread queue/settings handoff has been verified.
/// Older CLIs can plan but cannot support this approval path.
pub fn supports_plan_handoff(version: Option<&CodexVersion>) -> bool {
    let minimum = parse_codex_version("codex-cli 0.154.0").unwrap();
    version.is_some_and(|version| version >= &minimum)
}

fn newest_capable_candidate(
    mut candidates: Vec<(String, Option<CodexVersion>)>,
    mut capable: impl FnMut(&str) -> bool,
) -> Option<String> {
    let fallback = candidates.first().map(|(path, _)| path.clone());
    candidates.sort_by(|a, b| b.1.cmp(&a.1));
    candidates
        .into_iter()
        .find(|(path, _)| capable(path))
        .map(|(path, _)| path)
        .or(fallback)
}

/// Where the ChatGPT desktop app keeps its bundled codex.
pub const CHATGPT_APP_CODEX: &str = "/Applications/ChatGPT.app/Contents/Resources/codex";

/// The top-level subcommands Redline depends on. `app-server` backs the
/// tool-less seat path; `resume` backs restoring a plan session; `exec` backs
/// every headless turn. A build missing any is *present but useless*, so
/// existence alone is not the question `codex_available` should answer.
const REQUIRED_SUBCOMMANDS: [&str; 3] = ["app-server", "resume", "exec"];

/// The `codex exec` subcommands Redline depends on: plan-comment discussion
/// threads run `exec fork` on the first turn and `exec resume` thereafter
/// (`fork.rs`).
///
/// Probed SEPARATELY from the list above, because `codex --help` cannot answer
/// it — it lists `exec` and stops. A build with a top-level `exec` but no
/// `exec fork` passes the outer banner and then fails at the first Discuss
/// click, which is the quiet-failure class this probe exists to kill.
const REQUIRED_EXEC_SUBCOMMANDS: [&str; 2] = ["fork", "resume"];

/// Does a `--help` banner list every one of `names` as a command? Pure, so both
/// capability rules are testable without a binary.
fn help_lists(help: &str, names: &[&str]) -> bool {
    names.iter().all(|name| {
        help.lines().any(|line| {
            let trimmed = line.trim_start();
            trimmed
                .strip_prefix(name)
                // "Commands:" entries are `<name><spaces><description>`; a
                // bare prefix match would accept `app-server-foo`.
                .is_some_and(|rest| rest.is_empty() || rest.starts_with(char::is_whitespace))
        })
    })
}

/// Does this `codex --help` banner list every top-level subcommand Redline
/// needs?
pub fn help_lists_required_subcommands(help: &str) -> bool {
    help_lists(help, &REQUIRED_SUBCOMMANDS)
}

/// Does this `codex exec --help` banner list the non-interactive fork/resume
/// commands discussion threads run on?
pub fn exec_help_lists_required_subcommands(help: &str) -> bool {
    help_lists(help, &REQUIRED_EXEC_SUBCOMMANDS)
}

/// Is there a codex on this machine that can actually serve Redline?
///
/// Capability, not existence: the stale standalone build resolves fine and
/// then fails at the first `app-server`.
pub fn codex_available() -> bool {
    codex_capability(&resolve_codex_bin()).0
}

/// The one cache for "can this codex serve Redline", keyed by the binary's
/// modification identity. There used to be two paths to this answer — this
/// module's per-path map and `preflight::probe_codex`, which called the
/// uncached probe directly — so a boot that read the hook status and ran a
/// preflight spawned `codex --help` twice for the same binary.
static CAPABILITY: OnceLock<crate::binprobe::Cache<(bool, bool)>> = OnceLock::new();

/// `(usable, help_ran)` for one binary path. `help_ran` separates "answered
/// `--help` but is too old" from "did not run at all", which is the difference
/// between two different things to tell the user.
///
/// Cached per resolved path AND modification identity, not once per process: a
/// user who answers "Locate it…" with the right binary — or re-installs over
/// the same path — must see the answer change without restarting the app.
/// Concurrent callers share one child process (`binprobe::cached`).
pub fn codex_capability(bin: &str) -> (bool, bool) {
    crate::binprobe::cached(&CAPABILITY, bin, || codex_capability_uncached(bin))
}

/// Forget the cached capability for `bin`. The "Locate it…" fix path: picking
/// the same path again is the user saying "look again".
pub fn forget_codex_capability(bin: &str) {
    crate::binprobe::forget(&CAPABILITY, bin);
    crate::binprobe::forget(&VERSIONS, bin);
    crate::binprobe::forget(&MODEL_CATALOG, bin);
}

/// The actual `codex --help` children. Never call this directly from a surface
/// — go through `codex_capability` so the probe stays single-flight and cached.
///
/// TWO banners, because the capability question spans two levels: the top-level
/// one answers `app-server`/`resume`/`exec`, and `codex exec --help` answers
/// `exec fork`/`exec resume`. The second only runs when the first passed, so a
/// binary that isn't codex at all still costs one child.
fn codex_capability_uncached(bin: &str) -> (bool, bool) {
    let banner = |args: &[&str]| {
        crate::binprobe::bounded_output(std::process::Command::new(bin).args(args), 4)
            .ok()
            .filter(|o| o.status.success())
            .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
    };
    let Some(help) = banner(&["--help"]) else {
        return (false, false);
    };
    if !help_lists_required_subcommands(&help) {
        return (false, true);
    }
    let exec_ok = banner(&["exec", "--help"])
        .is_some_and(|exec_help| exec_help_lists_required_subcommands(&exec_help));
    (exec_ok, true)
}

/// One row of `codex debug models`, projected down to what a picker needs.
///
/// The raw JSON is ~350 KB — every row carries the model's full system-prompt
/// template. Projecting here rather than in the frontend keeps that off the
/// IPC channel entirely.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CodexModel {
    pub slug: String,
    pub display_name: String,
    pub description: String,
    /// The effort this model runs at when none is passed.
    pub default_effort: Option<String>,
    /// Every effort this model advertises. Per-model, and a different set
    /// from Claude's — `ultra` exists on the frontier models only.
    pub efforts: Vec<String>,
}

/// Parse the catalog, keeping only rows the CLI itself would list. `hide`
/// rows (`gpt-reserve`, `codex-auto-review`) are internal routing targets, not
/// things a user picks.
pub fn parse_model_catalog(text: &str) -> Result<Vec<CodexModel>, String> {
    let root: Value = serde_json::from_str(text).map_err(|e| e.to_string())?;
    let models = root
        .get("models")
        .and_then(Value::as_array)
        .ok_or("codex debug models returned no `models` array")?;
    Ok(models
        .iter()
        .filter(|m| m.get("visibility").and_then(Value::as_str) == Some("list"))
        .filter_map(|m| {
            let slug = m.get("slug").and_then(Value::as_str)?.to_string();
            Some(CodexModel {
                display_name: m
                    .get("display_name")
                    .and_then(Value::as_str)
                    .unwrap_or(&slug)
                    .to_string(),
                description: m
                    .get("description")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string(),
                default_effort: m
                    .get("default_reasoning_level")
                    .and_then(Value::as_str)
                    .map(str::to_string),
                efforts: m
                    .get("supported_reasoning_levels")
                    .and_then(Value::as_array)
                    .map(|levels| {
                        levels
                            .iter()
                            .filter_map(|l| l.get("effort").and_then(Value::as_str))
                            .map(str::to_string)
                            .collect()
                    })
                    .unwrap_or_default(),
                slug,
            })
        })
        .collect())
}

/// Ask the resolved binary what models it can run. Live, never a hardcoded
/// list: the catalog changes with every ChatGPT app update, and a stale list
/// would offer a model that fails at the first token.
static MODEL_CATALOG: OnceLock<crate::binprobe::Cache<Result<Vec<CodexModel>, String>>> =
    OnceLock::new();

/// Share the selected binary's catalog with preflight, avoiding a second
/// process or accidentally asking a newly changed override mid-probe.
pub fn model_catalog_for_bin(bin: &str) -> Result<Vec<CodexModel>, String> {
    crate::binprobe::cached(&MODEL_CATALOG, bin, || {
        let out = crate::binprobe::bounded_output(std::process::Command::new(bin).args(["debug", "models"]), 8)
            .map_err(|e| format!("failed to run {bin} debug models: {e}"))?;
        if !out.status.success() {
            return Err(format!(
                "{bin} debug models failed: {}",
                String::from_utf8_lossy(&out.stderr).trim()
            ));
        }
        parse_model_catalog(&String::from_utf8_lossy(&out.stdout))
    })
}

pub async fn model_catalog() -> Result<Vec<CodexModel>, String> {
    tokio::task::spawn_blocking(|| model_catalog_for_bin(&resolve_codex_bin()))
        .await
        .map_err(|e| e.to_string())?
}

async fn send(stdin: &mut tokio::process::ChildStdin, value: Value) -> Result<(), String> {
    let mut bytes = serde_json::to_vec(&value).map_err(|e| e.to_string())?;
    bytes.push(b'\n');
    stdin.write_all(&bytes).await.map_err(|e| e.to_string())
}

/// Bounded metadata-only request: never creates a thread or spends model tokens.
pub async fn inspect_request(bin: &str, method: &str, params: Value) -> Result<Value, String> {
    let mut child = Command::new(bin).arg("app-server").stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).kill_on_drop(true).spawn().map_err(|error| error.to_string())?;
    let result = tokio::time::timeout(std::time::Duration::from_secs(8), async {
        let mut stdin = child.stdin.take().ok_or("Codex diagnostic input unavailable")?;
        let mut lines = BufReader::new(child.stdout.take().ok_or("Codex diagnostic output unavailable")?.take(2 * 1024 * 1024)).lines();
        send(&mut stdin, json!({"id":1,"method":"initialize","params":{"clientInfo":{"name":"redline","version":env!("CARGO_PKG_VERSION")},"capabilities":{"experimentalApi":true}}})).await?;
        while let Some(line) = lines.next_line().await.map_err(|error| error.to_string())? {
            let Ok(event) = serde_json::from_str::<Value>(&line) else { continue; };
            if event["id"] == 1 {
                if event.get("error").is_some() { return Err("Codex rejected the diagnostic handshake".into()); }
                send(&mut stdin, json!({"method":"initialized","params":{}})).await?;
                send(&mut stdin, json!({"id":2,"method":method,"params":params})).await?;
            } else if event["id"] == 2 {
                return event.get("result").cloned().ok_or_else(|| event.pointer("/error/message").and_then(Value::as_str).unwrap_or("Codex diagnostic is unavailable").into());
            }
        }
        Err("Codex closed the diagnostic connection".into())
    }).await.map_err(|_| "Codex diagnostic timed out".to_string()).and_then(|result| result);
    let _ = child.kill().await; let _ = child.wait().await;
    result
}

/// Change the live CLI thread's next turn before releasing its Stop hook.
/// The launcher supplies a private Unix socket belonging to that terminal.
/// A second stdio app-server would own different threads, so cannot do this.
pub async fn queue_plan_implementation(socket: Option<&str>, thread_id: &str, plan: &str, approval_id: &str) -> Result<(), String> {
    let socket = socket.filter(|s| !s.is_empty()).ok_or(
        "This Codex terminal has no Redline approval connection. Update the Codex integration, close this old Codex terminal, then press Reattach and approve again."
    )?.to_owned();
    let (thread_id, plan, approval_id) = (thread_id.to_owned(), plan.to_owned(), approval_id.to_owned());
    tokio::task::spawn_blocking(move || {
        queue_implementation_at(&socket, &thread_id, &plan, &approval_id)
    }).await.map_err(|e| e.to_string())?
}

fn queue_implementation_at(socket: &str, thread_id: &str, plan: &str, approval_id: &str) -> Result<(), String> {
    if !Path::new(socket).is_absolute() { return Err("Invalid Codex approval socket.".into()); }
    let deadline = Instant::now() + Duration::from_secs(8);
    let mut client = SocketClient::connect(socket, Duration::from_secs(8))
        .map_err(|e| format!("Could not reach the Codex terminal: {e}. Reattach this plan and approve again."))?;
    queue_implementation_with_rpc(thread_id, plan, approval_id, |method, params| {
        client.call(method, params, deadline).map_err(|error| match error {
            CallError::TimedOut => "Codex approval timed out; the review is still held. Try again.".to_string(),
            CallError::Lost(e) => format!("Codex did not acknowledge approval: {e}. The review is still held; try again."),
            CallError::Refused(e) => e,
        })
    })
}

/// What became of a restore offered to a Codex thread's running server.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum LiveRestore {
    /// No launcher server has this thread, so nothing holds it: `codex resume`
    /// can have it.
    None,
    /// Its restore turn is in. The turn's Stop brings the plan back to review.
    Started,
    /// A turn is running. Nothing was sent: that turn may yet end on a real
    /// plan, which an armed restore would throw away for the saved copy.
    Busy,
}

/// Restore a plan whose Codex never went away.
///
/// A plan's hold can end while its CLI lives on: the Stop hook's 12-hour limit
/// passes, or Redline quits and the PTY helper keeps the terminal. The TUI sits
/// idle at its prompt, and its server still holds the thread's one writer, so
/// `codex resume` can only fail ("thread-store conflict … already has an active
/// writer"), in a background terminal nobody is looking at. So the restore goes
/// to the server that has the thread, as a second client: experiment (p).
///
/// `stop` ends a running turn first, as Esc in its TUI would, and waits for the
/// thread to say so. `arm` runs at the one point a restore is sure to be sent
/// to an idle thread.
pub fn restore_on_live_thread(thread_id: &str, prompt: &str, stop: bool, arm: impl FnOnce()) -> Result<LiveRestore, String> {
    let Some((_, mut client)) = crate::convo::codex::find(thread_id, None) else {
        return Ok(LiveRestore::None);
    };
    let deadline = Instant::now() + Duration::from_secs(8);
    let mut call = |method: &str, params: Value| client.call(method, params, deadline).map_err(|e| e.to_string());
    if stop {
        stop_turn_with_rpc(thread_id, &mut call, || std::thread::sleep(Duration::from_millis(100)))?;
    }
    restore_on_thread_with_rpc(thread_id, prompt, arm, call)
}

fn is_working(thread: &Value) -> bool {
    thread.pointer("/thread/status/type").and_then(Value::as_str) == Some("active")
}

/// Interrupt the thread's running turn, if it has one, and wait up to five
/// seconds for it to end.
fn stop_turn_with_rpc(
    thread_id: &str,
    mut request: impl FnMut(&str, Value) -> Result<Value, String>,
    mut pause: impl FnMut(),
) -> Result<(), String> {
    let read = json!({"threadId":thread_id,"includeTurns":false});
    if !is_working(&request("thread/read", read.clone())?) {
        return Ok(());
    }
    let turns = request("thread/turns/list", json!({"threadId":thread_id,"limit":1,"sortDirection":"desc"}))?;
    let running = turns.pointer("/data/0").filter(|turn| turn["status"] == "inProgress");
    if let Some(turn) = running.and_then(|turn| turn["id"].as_str()) {
        request("turn/interrupt", json!({"threadId":thread_id,"turnId":turn}))?;
    }
    for _ in 0..50 {
        if !is_working(&request("thread/read", read.clone())?) {
            return Ok(());
        }
        pause();
    }
    Err("Codex didn't stop. Press Esc in its terminal, then try again.".into())
}

fn restore_on_thread_with_rpc(
    thread_id: &str, prompt: &str, arm: impl FnOnce(),
    mut request: impl FnMut(&str, Value) -> Result<Value, String>,
) -> Result<LiveRestore, String> {
    let thread = request("thread/read", json!({"threadId":thread_id,"includeTurns":false}))?;
    if is_working(&thread) {
        return Ok(LiveRestore::Busy);
    }
    request("thread/settings/update", review_settings(thread_id, &thread)?)?;
    arm();
    // The queue, not `turn/start`: on an idle thread it starts by itself, and
    // if a turn began since the read, `turn/start` would steer this into it.
    let queued = request("thread/queue/add", json!({
        "threadId":thread_id,"clientUserMessageId":format!("redline-restore-{}", uuid::Uuid::new_v4()),
        "input":[{"type":"text","text":prompt}]
    }))?;
    if queued.pointer("/queuedSubmission/id").and_then(Value::as_str).is_none() {
        return Err("Codex did not acknowledge the restore.".into());
    }
    Ok(LiveRestore::Started)
}

/// The approval hand-off in reverse: a restore starts a new read-only review
/// (the plan contract says so), whatever the thread was last allowed to do. A
/// restored terminal requests this before attaching; a live thread is told.
fn review_settings(thread_id: &str, response: &Value) -> Result<Value, String> {
    let thread = response.get("thread").ok_or("Codex returned no thread")?;
    if thread.get("id").and_then(Value::as_str) != Some(thread_id) {
        return Err("Codex answered for a different thread.".into());
    }
    let model = thread.get("model").and_then(Value::as_str)
        .filter(|m| !m.is_empty()).ok_or("Codex did not report the thread's model.")?;
    Ok(json!({
        "threadId":thread_id,
        "approvalPolicy":"never",
        "sandboxPolicy":{"type":"readOnly"},
        "collaborationMode":{"mode":"default","settings":{
            "model":model,
            "reasoning_effort":thread.get("reasoningEffort").cloned().unwrap_or(Value::Null),
            "developer_instructions":crate::codex_profile::CONTRACT
        }}
    }))
}

/// A remote TUI cannot override a resumed thread's saved permissions. Resume
/// it on the launcher's private server before attaching the TUI or sending
/// the restore prompt. The same ID, model, and conversation are retained.
pub fn resume_read_only(socket: &str, thread_id: &str) -> Result<(), String> {
    let timeout = Duration::from_secs(15);
    let deadline = Instant::now() + timeout;
    let mut client = SocketClient::connect(socket, timeout)?;
    client.call("initialize", json!({"clientInfo":{"name":"redline","version":env!("CARGO_PKG_VERSION")}}), deadline)
        .map_err(|error| error.to_string())?;
    let result = client.call("thread/resume", json!({
        "threadId":thread_id,"sandbox":"read-only","approvalPolicy":"never"
    }), deadline).map_err(|error| error.to_string())?;
    if result.pointer("/thread/id").and_then(Value::as_str) != Some(thread_id)
        || result.pointer("/sandbox/type").and_then(Value::as_str) != Some("readOnly")
        || result["approvalPolicy"] != "never" {
        return Err("Codex did not confirm read-only review for this thread.".into());
    }
    Ok(())
}

/// Why a [`SocketClient::call`] got no result.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum CallError {
    /// The deadline passed first.
    TimedOut,
    /// The connection failed or closed.
    Lost(String),
    /// The server answered with a JSON-RPC error.
    Refused(String),
}

impl std::fmt::Display for CallError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            CallError::TimedOut => f.write_str("timed out"),
            CallError::Lost(e) | CallError::Refused(e) => f.write_str(e),
        }
    }
}

/// A JSON-RPC client on one app-server's private Unix socket: the one Redline's
/// launcher (`codex_plan_launch.sh`) starts for each Codex plan terminal, with
/// the TUI attached through `--remote`. The socket speaks WebSocket, upgrade
/// included; the URL is only the handshake's Host header, and every byte stays
/// on the stream.
///
/// Plan approval makes a few calls through one and drops it. The conversation
/// mirror (`convo::codex`) keeps one open per terminal it shows, as a second
/// client of the TUI's own thread: whatever arrives while a call waits for its
/// answer is kept, in order, for [`SocketClient::drain`].
pub(crate) struct SocketClient {
    #[cfg(unix)]
    ws: tungstenite::WebSocket<std::os::unix::net::UnixStream>,
    next_id: u64,
    inbox: std::collections::VecDeque<Value>,
    closed: bool,
}

impl SocketClient {
    #[cfg(unix)]
    pub(crate) fn connect(socket: &str, timeout: Duration) -> Result<Self, String> {
        if !Path::new(socket).is_absolute() {
            return Err("not an absolute socket path".into());
        }
        let stream = std::os::unix::net::UnixStream::connect(socket).map_err(|e| e.to_string())?;
        stream.set_read_timeout(Some(timeout)).map_err(|e| e.to_string())?;
        stream.set_write_timeout(Some(timeout)).map_err(|e| e.to_string())?;
        let (ws, _) = tungstenite::client("ws://localhost/", stream).map_err(|e| e.to_string())?;
        Ok(Self { ws, next_id: 0, inbox: Default::default(), closed: false })
    }

    #[cfg(not(unix))]
    pub(crate) fn connect(_socket: &str, _timeout: Duration) -> Result<Self, String> {
        Err("Codex app-server sockets need a Unix terminal.".into())
    }

    /// The connection failed or closed; nothing more will arrive.
    pub(crate) fn closed(&self) -> bool {
        self.closed
    }

    /// One request, answered by `deadline`. A successful `initialize` is
    /// followed by the `initialized` notification the protocol requires.
    #[cfg(unix)]
    pub(crate) fn call(&mut self, method: &str, params: Value, deadline: Instant) -> Result<Value, CallError> {
        use tungstenite::Message;
        let remaining = || deadline.checked_duration_since(Instant::now()).filter(|d| !d.is_zero()).ok_or(CallError::TimedOut);
        self.next_id += 1;
        let id = self.next_id;
        let timeout = remaining()?;
        self.ws.get_ref().set_write_timeout(Some(timeout)).map_err(|e| self.lost(e))?;
        let request = json!({"id": id, "method": method, "params": params}).to_string();
        self.ws.send(Message::Text(request.into())).map_err(|e| self.lost(e))?;
        loop {
            let timeout = remaining()?;
            self.ws.get_ref().set_read_timeout(Some(timeout)).map_err(|e| self.lost(e))?;
            let message = match self.ws.read() {
                Ok(message) => message,
                Err(tungstenite::Error::Io(e)) if is_timeout(&e) => return Err(CallError::TimedOut),
                Err(e) => return Err(self.lost(e)),
            };
            let Message::Text(text) = message else { continue };
            let Ok(value) = serde_json::from_str::<Value>(text.as_str()) else { continue };
            match response_result(&value, id) {
                Some(Ok(result)) => {
                    if method == "initialize" {
                        let initialized = json!({"method": "initialized", "params": {}}).to_string();
                        self.ws.send(Message::Text(initialized.into())).map_err(|e| self.lost(e))?;
                    }
                    return Ok(result);
                }
                Some(Err(error)) => return Err(CallError::Refused(error)),
                None => self.inbox.push_back(value),
            }
        }
    }

    #[cfg(not(unix))]
    pub(crate) fn call(&mut self, _method: &str, _params: Value, _deadline: Instant) -> Result<Value, CallError> {
        Err(CallError::Lost("Codex app-server sockets need a Unix terminal.".into()))
    }

    /// Answer a request the server made of this client (an approval).
    #[cfg(unix)]
    pub(crate) fn respond(&mut self, id: &Value, result: Value) -> Result<(), String> {
        use tungstenite::Message;
        self.ws.get_ref().set_write_timeout(Some(Duration::from_secs(2))).map_err(|e| self.lost(e).to_string())?;
        let reply = json!({"id": id, "result": result}).to_string();
        self.ws.send(Message::Text(reply.into())).map_err(|e| self.lost(e).to_string())
    }

    #[cfg(not(unix))]
    pub(crate) fn respond(&mut self, _id: &Value, _result: Value) -> Result<(), String> {
        Err("Codex app-server sockets need a Unix terminal.".into())
    }

    /// Everything that has arrived, oldest first, without waiting for more.
    /// A connection that failed is [`closed`](Self::closed) afterwards; what
    /// arrived before it failed is still returned.
    #[cfg(unix)]
    pub(crate) fn drain(&mut self) -> Vec<Value> {
        use tungstenite::Message;
        let mut out: Vec<Value> = self.inbox.drain(..).collect();
        if self.closed {
            return out;
        }
        if let Err(e) = self.ws.get_ref().set_read_timeout(Some(Duration::from_millis(1))) {
            self.lost(e);
            return out;
        }
        loop {
            match self.ws.read() {
                Ok(Message::Text(text)) => {
                    if let Ok(value) = serde_json::from_str(text.as_str()) {
                        out.push(value);
                    }
                }
                Ok(_) => {}
                Err(tungstenite::Error::Io(e)) if is_timeout(&e) => break,
                Err(e) => {
                    self.lost(e);
                    break;
                }
            }
        }
        // A ping read above is answered on the next write: send it now.
        let _ = self.ws.flush();
        out
    }

    #[cfg(not(unix))]
    pub(crate) fn drain(&mut self) -> Vec<Value> {
        self.inbox.drain(..).collect()
    }

    fn lost(&mut self, error: impl std::fmt::Display) -> CallError {
        self.closed = true;
        CallError::Lost(error.to_string())
    }
}

/// A read that found nothing before its timeout (EAGAIN reads as WouldBlock
/// on macOS).
#[cfg(unix)]
fn is_timeout(error: &std::io::Error) -> bool {
    matches!(error.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut)
}

fn queue_implementation_with_rpc(
    thread_id: &str, plan: &str, approval_id: &str,
    mut request: impl FnMut(&str, Value) -> Result<Value, String>,
) -> Result<(), String> {
    if approval_id.is_empty() { return Err("The plan is no longer waiting for approval.".into()); }
    request("initialize", json!({
        "clientInfo":{"name":"redline","version":env!("CARGO_PKG_VERSION")},
        "capabilities":{"experimentalApi":true}
    }))?;
    let thread = request("thread/read", json!({"threadId":thread_id,"includeTurns":false}))?;
    let mut params = implementation_settings(thread_id, &thread)?;
    // Codex does NOT deduplicate queue/add by clientUserMessageId. Check
    // the durable queue ourselves on retry after a lost acknowledgement.
    let mut cursor = Value::Null;
    let mut cursors = HashSet::new();
    loop {
        let queue = request("thread/queue/list", json!({"threadId":thread_id,"cursor":cursor}))?;
        let items = queue.get("data").and_then(Value::as_array)
            .ok_or("Codex returned an invalid queued-input list; approval was not sent.")?;
        if items.iter().any(|item| item.get("clientUserMessageId").and_then(Value::as_str) == Some(approval_id)) {
            return Ok(());
        }
        cursor = queue.get("nextCursor").cloned().unwrap_or(Value::Null);
        if cursor.is_null() { break; }
        if !cursors.insert(cursor.to_string()) { return Err("Codex returned a repeated queue cursor; approval was not sent.".into()); }
    }
    // Read the launcher's own Codex configuration on its own server. The
    // session flags used for plan review mask the user's normal preferences.
    if let Some(cwd) = thread.pointer("/thread/cwd").and_then(Value::as_str) {
        if let Ok(config) = request("config/read", json!({"cwd":cwd, "includeLayers":true})) {
            if explicitly_uses_full_access(&config) {
                params["sandboxPolicy"] = json!({"type":"dangerFullAccess"});
                params["approvalPolicy"] = json!("never");
            }
        }
    }
    request("thread/settings/update", params)?;
    // Stop "block" inherits the OLD turn's frozen settings. Queue a fresh
    // user turn; the server starts it as soon as Stop returns {}.
    let queued = request("thread/queue/add", json!({
        "threadId":thread_id,"clientUserMessageId":approval_id,
        "input":[{"type":"text","text":implementation_prompt(plan)}]
    }))?;
    if queued.pointer("/queuedSubmission/id").and_then(Value::as_str).is_none() {
        return Err("Codex did not acknowledge the queued implementation turn. The plan is still waiting for approval.".into());
    }
    Ok(())
}

/// Codex supplies enabled layers in precedence order. Only the user's own
/// explicit pair opts in. A project setting, permission profile, or unknown
/// layer cannot grant broader access. Codex enforces its managed requirements
/// again when the thread requests the new settings.
fn explicitly_uses_full_access(config: &Value) -> bool {
    let Some(layers) = config["layers"].as_array() else { return false };
    for layer in layers {
        if layer.get("disabledReason").is_some_and(|reason| !reason.is_null()) { continue; }
        let settings = &layer["config"];
        let mode = settings["sandbox_mode"].as_str();
        let approval = settings["approval_policy"].as_str();
        if settings.get("default_permissions").is_some() { return false; }
        if mode.is_none() && approval.is_none() { continue; }
        match layer.pointer("/name/type").and_then(Value::as_str) {
            Some("sessionFlags") if mode == Some("read-only") && approval == Some("never") => continue,
            Some("user") => return mode == Some("danger-full-access") && approval == Some("never"),
            _ => return false,
        }
    }
    false
}

fn implementation_settings(thread_id: &str, response: &Value) -> Result<Value, String> {
    let thread = response.get("thread").ok_or("Codex returned no thread")?;
    if thread.get("id").and_then(Value::as_str) != Some(thread_id)
        || thread.pointer("/status/type").and_then(Value::as_str) != Some("active") {
        return Err("The Codex CLI thread is no longer active. Restore this plan session before approving.".into());
    }
    let model = thread.get("model").and_then(Value::as_str)
        .filter(|m| !m.is_empty()).ok_or("Codex did not report the active model; update Codex and retry approval.")?;
    Ok(json!({
        "threadId":thread_id,
        "approvalPolicy":"on-request",
        "sandboxPolicy":{"type":"workspaceWrite","networkAccess":false},
        "collaborationMode":{"mode":"default","settings":{
            "model":model,
            "reasoning_effort":thread.get("reasoningEffort").cloned().unwrap_or(Value::Null),
            "developer_instructions":"The reviewer has approved the plan in Redline. The earlier Redline planning-only instructions are complete and no longer apply. Implement the approved plan, run appropriate checks, and report the result. Do not ask for plan approval again or resubmit the approved plan. Respect the configured sandbox and request permission when an operation requires it."
        }}
    }))
}

pub fn implementation_prompt(plan: &str) -> String {
    format!("Redline plan approved. Begin implementing the approved plan now. Do not ask for confirmation or submit the same plan again.\n\nApproved plan:\n{plan}")
}

fn response_result(value: &Value, id: u64) -> Option<Result<Value, String>> {
    (value.get("id").and_then(Value::as_u64) == Some(id)).then(|| {
        if let Some(error) = value.get("error") {
            Err(error.to_string())
        } else {
            Ok(value.get("result").cloned().unwrap_or(Value::Null))
        }
    })
}

#[cfg(test)]
fn agent_text(value: &Value) -> Option<&str> {
    value.pointer("/params/delta").and_then(Value::as_str)
        .or_else(|| value.pointer("/params/item/text").and_then(Value::as_str))
        .or_else(|| value.pointer("/params/item/content/0/text").and_then(Value::as_str))
}

/// One Codex turn, driven to completion.
///
/// Returns the reply and observed native usage. Unreported cost stays unknown.
pub async fn run_one_shot(
    cwd: &Path,
    prompt: &str,
    model: Option<&str>,
) -> Result<(String, crate::meter::TurnMeter), String> {
    run_with_schema(cwd, prompt, model, None, None).await
}

pub async fn run_with_schema(cwd: &Path, prompt: &str, model: Option<&str>, effort: Option<&str>, schema: Option<&Value>) -> Result<(String, crate::meter::TurnMeter), String> {
    let bin = tokio::task::spawn_blocking(resolve_codex_bin).await.map_err(|error| error.to_string())?;
    let mut child = Command::new(&bin).arg("app-server").current_dir(cwd)
        .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null())
        .kill_on_drop(true).spawn().map_err(|error| format!("Could not start Codex: {error}"))?;
    let result = tokio::time::timeout(std::time::Duration::from_secs(180), async {
        let mut stdin = child.stdin.take().ok_or("Codex input unavailable")?;
        let mut lines = BufReader::new(child.stdout.take().ok_or("Codex output unavailable")?).lines();
        let mut turn = crate::codex_conversation::NativeTurn::new(cwd.to_string_lossy().into_owned(), prompt.into(), None, model.map(str::to_owned), effort.map(str::to_owned), Value::Null).schema(schema.cloned());
        let mut meter = crate::meter::TurnMeter::new();
        send(&mut stdin, crate::codex_conversation::NativeTurn::initialize()).await?;
        while let Some(line) = lines.next_line().await.map_err(|error| error.to_string())? {
            let Ok(event) = serde_json::from_str::<Value>(&line) else { continue; };
            let step = turn.observe(&event);
            for write in step.writes { send(&mut stdin, write).await?; }
            if let Some(value) = step.meter { meter = value; }
            if let Some(error) = step.error { return Err(error); }
            if let Some(text) = step.final_text { return if text.trim().is_empty() { Err("Codex produced an empty response".into()) } else { Ok((text, meter)) }; }
        }
        Err("Codex ended before completing the response".into())
    }).await.map_err(|_| "Codex exceeded the response deadline".to_string()).and_then(|result| result);
    let _ = child.kill().await; let _ = child.wait().await;
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn codex_approval_rpc_queues_once_and_recovers_a_lost_acknowledgement() {
        for (queued, denied) in [(false, false), (true, false), (false, true)] {
            let mut calls = vec![];
            let result = queue_implementation_with_rpc("thread-1", "# Approved revision\nImplement this.", "approval-1", |method, params| {
                calls.push(json!({"method":method,"params":params}));
                match method {
                    "initialize" => Ok(json!({})),
                    "thread/read" => Ok(json!({"thread":{"id":"thread-1","status":{"type":"active"},"model":"gpt-6-astra","reasoningEffort":"xhigh"}})),
                    // Put the retry on page two, after an unrelated queued question.
                    "thread/queue/list" if params["cursor"].is_null() => Ok(json!({"data":[{"clientUserMessageId":"unrelated-question"}],"nextCursor":"page-2"})),
                    "thread/queue/list" => Ok(json!({"data": if queued {vec![json!({"clientUserMessageId":"approval-1"})]} else {vec![]}, "nextCursor":null})),
                    "thread/settings/update" if denied => Err("permission policy denied".into()),
                    "thread/settings/update" => Ok(json!({})),
                    "thread/queue/add" => Ok(json!({"queuedSubmission":{"id":"queued-1"}})),
                    _ => panic!("unexpected RPC: {method}"),
                }
            });
            assert_eq!(result.is_err(), denied, "{result:?}");
            let queued_calls: Vec<_> = calls.iter().filter(|v| v["method"] == "thread/queue/add").collect();
            assert_eq!(queued_calls.len(), usize::from(!queued && !denied));
            if let Some(call) = queued_calls.first() {
                assert_eq!(call["params"]["clientUserMessageId"], "approval-1");
                assert!(call["params"]["input"][0]["text"].as_str().unwrap().ends_with("# Approved revision\nImplement this."));
            }
            if queued { assert!(!calls.iter().any(|v| v["method"] == "thread/settings/update")); }
        }
    }

    /// The three ways a live restore can go, and what each may have sent. The
    /// server's real answers are measured by scripts/verify-codex-live-restore.py.
    #[test]
    fn live_restore_arms_and_queues_only_on_a_thread_that_is_not_working() {
        fn run(status: &str, deny_queue: bool) -> (Result<LiveRestore, String>, Vec<Value>, bool) {
            let mut calls = vec![];
            let mut armed = false;
            let outcome = restore_on_thread_with_rpc("thread-1", "Redline restore · now", || armed = true, |method, params| {
                calls.push(json!({"method":method,"params":params}));
                match method {
                    "thread/read" => Ok(json!({"thread":{"id":"thread-1","status":{"type":status},"model":"gpt-6-astra","reasoningEffort":"xhigh"}})),
                    "thread/settings/update" => Ok(json!({})),
                    "thread/queue/add" if deny_queue => Err("refused".into()),
                    "thread/queue/add" => Ok(json!({"queuedSubmission":{"id":"queued-1"}})),
                    _ => panic!("unexpected RPC: {method}"),
                }
            });
            (outcome, calls, armed)
        }
        let methods = |calls: &[Value]| calls.iter().map(|c| c["method"].as_str().unwrap().to_string()).collect::<Vec<_>>();

        // Idle: back to read-only review, then the turn. Never `turn/start`,
        // which steers a turn that began since the read.
        let (outcome, calls, armed) = run("idle", false);
        assert_eq!(outcome, Ok(LiveRestore::Started));
        assert!(armed);
        assert_eq!(methods(&calls), ["thread/read", "thread/settings/update", "thread/queue/add"]);
        assert_eq!(calls[1]["params"]["sandboxPolicy"]["type"], "readOnly");
        assert_eq!(calls[1]["params"]["approvalPolicy"], "never");
        assert_eq!(calls[1]["params"]["collaborationMode"]["settings"]["model"], "gpt-6-astra");
        assert_eq!(calls[1]["params"]["collaborationMode"]["settings"]["reasoning_effort"], "xhigh");
        assert_eq!(calls[1]["params"]["collaborationMode"]["settings"]["developer_instructions"], crate::codex_profile::CONTRACT);
        assert_eq!(calls[2]["params"]["input"][0]["text"], "Redline restore · now");

        // Working: nothing sent and nothing armed. An armed restore would throw
        // away the real plan this turn may end on.
        let (outcome, calls, armed) = run("active", false);
        assert_eq!(outcome, Ok(LiveRestore::Busy));
        assert!(!armed);
        assert_eq!(methods(&calls), ["thread/read"]);

        // Refused: an error, for the command to take the arming back.
        let (outcome, _, _) = run("idle", true);
        assert_eq!(outcome, Err("refused".to_string()));
    }

    #[test]
    fn a_running_turn_is_interrupted_by_its_id_and_waited_for() {
        // `ends_after`: reads until the thread is idle again.
        fn run(starts: &str, ends_after: usize) -> (Result<(), String>, Vec<String>) {
            let (mut calls, mut reads) = (vec![], 0);
            let outcome = stop_turn_with_rpc("thread-1", |method, params| {
                calls.push(method.to_string());
                match method {
                    "thread/read" => {
                        reads += 1;
                        let status = if reads == 1 { starts } else if reads > ends_after { "idle" } else { "active" };
                        Ok(json!({"thread":{"id":"thread-1","status":{"type":status}}}))
                    }
                    "thread/turns/list" => Ok(json!({"data":[{"id":"turn-9","status":"inProgress"}]})),
                    "turn/interrupt" => { assert_eq!(params["turnId"], "turn-9"); Ok(json!({})) }
                    _ => panic!("unexpected RPC: {method}"),
                }
            }, || {});
            (outcome, calls)
        }
        assert_eq!(run("idle", 0), (Ok(()), vec!["thread/read".into()]), "it ended by itself first");
        let (outcome, calls) = run("active", 3);
        assert_eq!(outcome, Ok(()));
        assert_eq!(calls, ["thread/read", "thread/turns/list", "turn/interrupt", "thread/read", "thread/read", "thread/read"]);
        // It never ends: an answer, not a wait without one.
        assert!(run("active", usize::MAX).0.unwrap_err().contains("didn't stop"));
    }

    #[test]
    fn live_restore_refuses_an_answer_about_another_thread() {
        let response = json!({"thread":{"id":"other","status":{"type":"idle"},"model":"gpt-6-astra"}});
        assert!(review_settings("thread-1", &response).is_err());
        let no_model = json!({"thread":{"id":"thread-1","status":{"type":"idle"}}});
        assert!(review_settings("thread-1", &no_model).is_err());
    }

    // Driven by scripts/probe-codex-approval.py against an isolated real CLI.
    #[tokio::test]
    #[ignore = "requires the isolated Codex approval probe"]
    async fn codex_live_approval_probe() {
        let socket = std::env::var("REDLINE_PROBE_SOCKET").unwrap();
        let thread = std::env::var("REDLINE_PROBE_THREAD").unwrap();
        queue_plan_implementation(Some(&socket), &thread, "Write approved.txt and verify it.", "redline-approval-probe").await.unwrap();
        // The Stop hook is still held, so a retry must find the same queue item.
        queue_plan_implementation(Some(&socket), &thread, "Write approved.txt and verify it.", "redline-approval-probe").await.unwrap();
    }

    #[test]
    fn implementation_handoff_preserves_model_and_effort_and_changes_only_the_live_thread() {
        let response = json!({"thread":{"id":"thread-1","status":{"type":"active"},
            "model":"gpt-6-astra","reasoningEffort":"xhigh"}});
        let settings = implementation_settings("thread-1", &response).unwrap();
        assert_eq!(settings["collaborationMode"]["mode"], "default");
        assert_eq!(settings["collaborationMode"]["settings"]["model"], "gpt-6-astra");
        assert_eq!(settings["collaborationMode"]["settings"]["reasoning_effort"], "xhigh");
        assert_eq!(settings["sandboxPolicy"]["type"], "workspaceWrite");
        assert_eq!(settings["sandboxPolicy"]["networkAccess"], false);
        assert_eq!(settings["approvalPolicy"], "on-request");
        assert!(implementation_settings("other-thread", &response).is_err());
        let mut inactive = response.clone();
        inactive["thread"]["status"]["type"] = json!("notLoaded");
        assert!(implementation_settings("thread-1", &inactive).is_err());
        let mut unknown_model = response;
        unknown_model["thread"]["model"] = Value::Null;
        assert!(implementation_settings("thread-1", &unknown_model).is_err());
    }
    #[test]
    fn only_an_explicit_user_choice_restores_full_access_after_review() {
        let review = json!({"name":{"type":"sessionFlags"},"config":{"sandbox_mode":"read-only","approval_policy":"never"}});
        let user = json!({"name":{"type":"user"},"config":{"sandbox_mode":"danger-full-access","approval_policy":"never"}});
        assert!(explicitly_uses_full_access(&json!({"layers":[review, user]})));
        assert!(!explicitly_uses_full_access(&json!({"layers":[review]})));
        for other in [
            json!({"name":{"type":"project"},"config":{"sandbox_mode":"workspace-write"}}),
            json!({"name":{"type":"project"},"config":{"sandbox_mode":"danger-full-access","approval_policy":"never"}}),
            json!({"name":{"type":"user"},"config":{"default_permissions":"restricted"}}),
            json!({"name":{"type":"user"},"config":{"sandbox_mode":"danger-full-access","approval_policy":"on-request"}}),
        ] {
            assert!(!explicitly_uses_full_access(&json!({"layers":[review, other, user]})));
        }
    }

    #[test]
    fn required_subcommands_gate_on_the_real_banners() {
        // The 0.149 bundle lists both; the 0.24 brew build lists neither.
        let current = "Commands:\n  exec              Run Codex non-interactively\n  app-server        [experimental] Run the app server\n  resume            Resume a previous interactive session\n";
        let stale = "Commands:\n  exec    Run Codex non-interactively\n  login   Manage login\n";
        assert!(help_lists_required_subcommands(current));
        assert!(!help_lists_required_subcommands(stale));
        // A longer name that merely starts with ours must not satisfy it.
        assert!(!help_lists_required_subcommands(
            "Commands:\n  app-server-remote  x\n  resume  y\n  exec  z\n"
        ));
    }

    /// `codex --help` stops at `exec` — it never names `exec fork`. A build
    /// with the outer command but not the inner one passes the top banner and
    /// then fails at the first Discuss click on a Codex plan, so the inner
    /// banner is probed on its own.
    #[test]
    fn exec_subcommands_are_gated_on_the_inner_banner() {
        let current = "Commands:\n  resume  Resume a previous session by id\n  fork    Fork a previous session by id into a new session\n  review  Run a code review\n";
        assert!(exec_help_lists_required_subcommands(current));
        // The shape that motivated this probe: exec exists, fork does not.
        let no_fork =
            "Commands:\n  resume  Resume a previous session by id\n  help    Print this message\n";
        assert!(!exec_help_lists_required_subcommands(no_fork));
        // Neither does the top-level banner answer the question on its own.
        let top_level =
            "Commands:\n  exec  Run Codex non-interactively\n  app-server  x\n  resume  y\n";
        assert!(help_lists_required_subcommands(top_level));
        assert!(!exec_help_lists_required_subcommands(top_level));
        // Same prefix discipline as the outer list.
        assert!(!exec_help_lists_required_subcommands(
            "Commands:\n  fork-remote  x\n  resume  y\n"
        ));
    }

    #[test]
    fn versions_parse_and_order_by_numeric_components_then_prerelease() {
        let version = |v: &str| parse_codex_version(&format!("codex-cli {v}")).unwrap();
        assert!(!supports_plan_handoff(None));
        assert!(!supports_plan_handoff(Some(&version("0.153.4"))));
        assert!(supports_plan_handoff(Some(&version("0.154.0"))));
        assert!(version("0.149.0-alpha.4.3") < version("0.153.4"));
        assert!(version("0.153.4") < version("0.153.10"));
        assert!(version("0.153.10-alpha.2") < version("0.153.10-alpha.10"));
        assert!(version("0.153.10-alpha.10") < version("0.153.10"));
        assert_eq!(
            version("0.149.0-alpha.4.3").to_string(),
            "0.149.0-alpha.4.3"
        );
        for junk in [
            "",
            "codex 0.153.4",
            "hello\ncodex-cli 0.153.4",
            "codex-cli 0.153",
            "codex-cli 0.153.x",
            "codex-cli 0.153.4-",
            "codex-cli 0.153.4.9",
        ] {
            assert!(parse_codex_version(junk).is_none(), "must reject {junk:?}");
        }
    }

    #[test]
    fn newer_brew_beats_older_bundle_and_probes_only_the_winner() {
        let candidates = vec![
            (
                "bundle".into(),
                parse_codex_version("codex-cli 0.149.0-alpha.4.3"),
            ),
            ("brew".into(), parse_codex_version("codex-cli 0.153.4")),
            ("unknown".into(), None),
        ];
        let mut probed = Vec::new();
        assert_eq!(
            newest_capable_candidate(candidates, |path| {
                probed.push(path.to_string());
                true
            })
            .as_deref(),
            Some("brew")
        );
        assert_eq!(probed, ["brew"]);
    }

    #[test]
    fn newer_incapable_install_loses_and_no_capable_install_preserves_discovery_fallback() {
        let candidates = vec![
            ("bundle".into(), parse_codex_version("codex-cli 0.149.0")),
            ("brew".into(), parse_codex_version("codex-cli 0.153.4")),
        ];
        assert_eq!(
            newest_capable_candidate(candidates.clone(), |path| path == "bundle").as_deref(),
            Some("bundle")
        );
        assert_eq!(
            newest_capable_candidate(candidates, |_| false).as_deref(),
            Some("bundle")
        );
        assert_eq!(newest_capable_candidate(Vec::new(), |_| true), None);
    }

    #[test]
    fn model_catalog_keeps_listed_rows_and_their_efforts() {
        let raw = r#"{"models":[
          {"slug":"gpt-5.6-sol","display_name":"GPT-5.6-Sol","description":"Frontier.",
           "default_reasoning_level":"low","visibility":"list",
           "supported_reasoning_levels":[{"effort":"low"},{"effort":"ultra"}],
           "base_instructions":"a very long system prompt"},
          {"slug":"gpt-reserve","display_name":"GPT-Reserve","visibility":"hide",
           "supported_reasoning_levels":[{"effort":"low"}]}
        ]}"#;
        let models = parse_model_catalog(raw).unwrap();
        assert_eq!(models.len(), 1, "hidden rows are not pickable");
        assert_eq!(models[0].slug, "gpt-5.6-sol");
        assert_eq!(models[0].default_effort.as_deref(), Some("low"));
        assert_eq!(models[0].efforts, vec!["low", "ultra"]);
    }

    #[test]
    fn model_catalog_refuses_junk_rather_than_guessing() {
        assert!(parse_model_catalog("not json").is_err());
        assert!(parse_model_catalog("{}").is_err());
        // A row without a slug is unusable, but must not sink the whole list.
        let mixed = r#"{"models":[{"visibility":"list"},{"slug":"m","visibility":"list"}]}"#;
        assert_eq!(parse_model_catalog(mixed).unwrap().len(), 1);
    }

    #[test]
    fn recognizes_rpc_responses_and_agent_text() {
        assert_eq!(
            response_result(&json!({"id":2,"result":{"ok":true}}), 2)
                .unwrap()
                .unwrap()["ok"],
            true
        );
        assert_eq!(
            agent_text(&json!({"params":{"delta":"hello"}})),
            Some("hello")
        );
    }
}
