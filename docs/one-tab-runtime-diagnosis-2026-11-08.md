# One-tab runtime diagnosis — 2026-11-08

Worktree: `/Users/yusufalbazian/redline-wt/one-tab`. Investigation was read-only against existing diagnostics and production data. No Redline restart, install, process interruption, trust approval, or commit was performed. Times below are local America/Los_Angeles (PST on this date).

## Observed evidence and confidence

| Evidence | Observation | Interpretation |
| --- | --- | --- |
| macOS unified log, 2026-11-08 16:55:41.501 | `WebProcessProxy::didBecomeUnresponsive` and `WebPageProxy::processDidBecomeUnresponsive`, Redline PID 17731, renderer PID 17750, pageProxyID 7, webPageID 8 | High confidence that the main WebKit renderer stalled. No sampled Rust/JS stack or IPC correlation identifies the triggering operation. |
| Same log, 15:52:32.370–.377 | `NSSpellServer ... timed out`; `NSXPCSpellServerTimeoutException` | A separate native text-service timeout. Not proof of the plan-navigation failure. |
| Same log, 16:40:43.018, 16:40:58.351, 16:41:28.562 | Client-navigation activity timeout; provisional page load failed with error -1001, pageID 19502 | Browser loading evidence, distinct from the main page's later stall. |
| Same log, 16:58:27.040 | CoreAnalytics exit-handler messages | Existing process-exit evidence; the investigation did not initiate it. |
| `~/Library/Logs/DiagnosticReports/redline-2026-11-04-183818.ips` | `EXC_CRASH`, `SIGABRT`, faulting thread 0; capture 2026-11-04 18:38:15.3795 -0800 | Historical crash, not a hang sample for November 8. |
| `~/Library/Application Support/com.redline.app/boot-error.txt` | Old startup failure: missing `comments.research` column; file timestamp October 4 | Historical schema failure; not evidence for current navigation freezes. |
| `src-tauri/src/ptyd.rs`, `pty.rs`, `lib.rs` before fix | `pty_screen_tail` performed helper `Tail` RPC with a five-second reply timeout and was absent from off-main routing | High confidence in a concrete UI-thread blocking risk. Medium/low confidence that it caused the recorded renderer stall without a correlated stack. |
| Companion read commands before fix | `plan_origin_chat`, `companion_get_thread`, `companion_graduations`, `companion_list`, context/project reads accessed SQLite/history on the UI thread | Confirmed blocking/allocation risk; exact contribution to the recorded stall is unproven. |

The main `get_session`, `list_sessions`, `prepare_restore`, and `resume_startup_cwd` commands were already routed to the blocking pool. Their synchronous Rust signatures alone were not a cause. No new claim of a restore deadlock is made.

A read-only SQLite inventory found 753 revisions, largest plan 118,581 characters, at most 13 revisions per session, and 246 companion messages with a largest body of 21,447 characters. These are workload bounds, not latency measurements.

## Exact diagnostic commands and locations

The native runtime source is the macOS unified log store, read through `/usr/bin/log`; a standalone current Redline application log was not found. Rust tracing is configured to stdout/stderr, so a GUI launch does not imply a persistent tracing file.

Commands used (relative time windows are relative to the investigation, not a reproducible historical boundary):

```sh
/usr/bin/log show --last 1d --style compact --predicate 'process == "redline"' 2>/dev/null | tail -35
/usr/bin/log show --last 6h --style compact --predicate 'process == "redline" AND (eventMessage CONTAINS[c] "unresponsive" OR eventMessage CONTAINS[c] "timed out" OR eventMessage CONTAINS[c] "timeout" OR eventMessage CONTAINS[c] "terminated")'
```

The six-hour query was run by Python `subprocess.run(..., capture_output=True, text=True, timeout=45)`; it returned 18 lines including the header. An earlier exploratory predicate included `hang`, which also matched `Change`; that noisy query was replaced by the exact predicate above. Logs were not cleared or changed.

To revisit the relevant interval, while retained by macOS:

```sh
/usr/bin/log show --start '2026-11-08 15:45:00' --end '2026-11-08 17:00:00' --style compact --predicate 'process == "redline" AND (eventMessage CONTAINS[c] "unresponsive" OR eventMessage CONTAINS[c] "timed out" OR eventMessage CONTAINS[c] "timeout" OR eventMessage CONTAINS[c] "terminated")'
```

Other inspected locations:

- `/Users/yusufalbazian/Library/Logs/DiagnosticReports/redline-2026-11-04-183818.ips`
- `/Users/yusufalbazian/Library/Application Support/com.redline.app/boot-error.txt`
- `/private/tmp/rlcx.rACa09S6/server.log` (empty when inspected; Codex launcher server output)
- `/Users/yusufalbazian/.claude/debug/latest` (old symlink; no current debug transcript established)
- `/Users/yusufalbazian/Library/Application Support/com.redline.app/redline.db` (inventory only, SQLite URI `mode=ro` plus `PRAGMA query_only=1`; no raw user content emitted)

## Backend changes

- Added blocking-pool routing for the terminal-tail helper RPC and companion navigation/history reads. Existing restore routing remains intact.
- Added `pty_startup_status({terminalId})`, returning `status: "blocked"` with `blocker: "workspace_trust"`, or `status: "unknown"`. Unknown is not ready. Helper observations use a bounded 12 KiB local cache with `try_lock`, not a helper RPC. Local PTYs use their existing bounded replay. The command itself is off-main.
- Recognition requires both actual Claude trust choices and only a known footer afterward. Later output or a clear-screen invalidates the old prompt. This is a conservative startup observation, separate from provider activity/status. The frontend polls only while startup is unbound and offers Open CLI. No trust selection is sent.
- `companion_list` adds `latestPlan: null | {sessionId,title,versionNumber,status}` through durable session-tree/revision SQL. It does not load the chat thread or revision history. Title extraction reads at most 4,096 characters of the latest revision. Companion turns include at most 12,000 characters of linked plan text, marked reference data rather than implementation authorization. Character limits may occupy more bytes in UTF-8.
- Registered the other backend agent's `convo_activity_page` command and routed it off-main; that agent owns `src-tauri/src/convo/**`.

## Approve & build: supported protocol and review

Installed Claude executable resolved to `/Users/yusufalbazian/.local/share/claude/versions/2.1.319`. The supported-hook reference was fetched read-only from:

- https://code.claude.com/docs/en/hooks.md
- https://code.claude.com/docs/en/hooks#pretooluse-decision-control
- https://code.claude.com/docs/en/hooks#permissionrequest-decision-control
- https://code.claude.com/docs/en/hooks#permission-update-entries

Fetch used: `curl -Ls https://code.claude.com/docs/en/hooks.md -o /tmp/redline-hooks-reference.md`. This temporary documentation copy is not a production log.

The former embedded PreToolUse `allow` plus `updatedInput` satisfied ExitPlanMode and skipped the PermissionRequest phase that can apply mode updates. The fallback PermissionRequest reply also selected `acceptEdits`, not auto.

The implementation retains the review hold. After an explicit embedded approval, the returned PreToolUse decision is `ask`. The following matching PermissionRequest receives `allow`, the original object `updatedInput`, and only `updatedPermissions: [{type:"setMode",mode:"auto",destination:"session"}]`. No persistent preference or bypass-permissions mode is selected. External terminals retain their previous PreToolUse behavior; resumed Build already launches with `--permission-mode auto`. The existing `convo_set_mode` only implements plan mode; calling it with auto is not a safe substitute.

Follow-up risk review found and fixed premature/malformed marker consumption:

- Arm only when producing the embedded approved hook response, not when the Approve button records its decision.
- Require `PermissionRequest` + `ExitPlanMode` + valid object input before consumption. `{}` is valid; missing/null/string/array input is not. Malformed ExitPlanMode requests return an empty hook response without spending approval.
- Match session and exact approved input; compare tool-use IDs when both phases supply one. Unrelated calls leave the marker available.
- Expire after 60 seconds; consume a valid approval once. Wrong tools/events, expired markers and replays do not receive automatic approval.

Remaining limits: this is an in-memory one-shot, not an acknowledged delivery protocol. A dropped response after consumption cannot be replayed automatically; the native prompt is the safe fallback. If a CLI omits the tool-use ID, two identical-input ExitPlanMode calls in the same session cannot be distinguished by an absent identifier. A changed input, absent ask hook, missing terminal header, process-ownership lookup failure, expiry, or provider policy may prevent the automatic transition. An empty `{}` hook reply is not approval. The UI must show the provider-observed mode and Open CLI when needed, not infer auto mode from Redline's approved/building status.

## Validation and caveat

The earlier implementation passed 17 focused Rust tests: startup recognition/cache (2), ask behavior (8), durable linked-plan query (1), embedded approval transition (1), off-main routing/registration guards (2), restore/external-approval regressions (3). `git diff --check` was clean.

The follow-up marker bug adds focused coverage for malformed/changed inputs, wrong event/tool/call, omitted-ID compatibility, expiry and replay. Follow-up results: all 9 `asks::tests::` tests passed; both `build_approval` tests passed on the resulting binary. No broader suite was rerun.

Build command, from this worktree's `src-tauri` directory:

```sh
CARGO_TARGET_DIR=/Users/yusufalbazian/redline/src-tauri/target cargo test -p redline --lib asks::tests:: -- --nocapture
```

The initial command was accidentally invoked from the worktree root and stopped immediately because no Cargo.toml exists there; it was rerun from `src-tauri`. No full suite is claimed. Existing compiler warnings are unrelated.

No live Claude approval/trust smoke test or installed-app verification was performed. Unit tests and current documentation establish protocol construction, not observed acceptance by a live installed CLI. The unexecuted GUI checklist is `/Users/yusufalbazian/redline-wt/GUI-WALK-20261108-one-tab.md`. No further tests are planned unless another bug is found.
