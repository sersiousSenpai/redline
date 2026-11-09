# One-tab work and visible agent activity

Implemented in `feat/one-tab-views`, isolated at `/Users/yusufalbazian/redline-wt/one-tab`. The production checkout and running application are not updated by this work.

## Changes

- Unsent feedback, edit, reopen and change-request fields retain their state across navigation. Failed saves retain text; a completed older save cannot clear newer typing.
- A piece of work retains Chat, Draft, Agent and Plan views within one tab. Independent work groups can be split; view chips name the companion views and toggle back to a single view. Conversation DOM and scroll position survive movement into the rail.
- The sidebar collapse control sits beside Home, Browser and Localhost. Approval fronts Agent Chat, with CLI available for its bound terminal. Awaited revisions can advance from an older viewed revision without unrelated arrivals taking typing focus.
- Provider activity tracks observed parent/child lifecycle, actions and available usage. A bounded panel above the composer supports receipts and older activity. Missing or partial telemetry is explicit; launch acknowledgements do not imply completion.
- Workspace-trust prompts are detected from bounded terminal output and surfaced in Chat with Open CLI. Trust is never answered automatically.
- Embedded Claude approval requests session auto mode through the supported permission hook. Matching, expiry and single-use checks protect the handoff. Actual mode still comes from the provider.
- Blocking terminal-tail RPC and companion database reads move off the UI thread. Non-scrolling frame containers use clipping, geometry observers follow late document mounts, and comment changes no longer trigger repeated focus scrolling.
- File-drop targets share feedback and delivery rules. The native fallback handles modern file URLs and empty legacy lists without duplicate delivery.
- Drafter chrome is lazy-loaded; conservative Terser compression keeps the existing size ceilings unchanged.

## Validation and remaining native checks

Automated unit suites, production compilation, strict size checks and fixture walkthrough results are recorded with the final implementation delivery. Activity fixture evidence is in `/tmp/redline-activity-qa-final/report.json`: 28 runs, 344 probes, 44 captures, no console errors or missing IPC mocks. These are synthetic provider observations, not a real-agent walkthrough. Existing sidebar contrast warnings remain.

The runtime investigation confirmed a main WebKit stall at 16:55:41 on November 8. It identified concrete UI-thread blocking risks, but did not establish the exact cause of the screenshot's blank cutoff. See [runtime diagnosis](one-tab-runtime-diagnosis-2026-11-08.md).

Real Finder/screenshot drags, typing-driven WebKit scrolling, and an actual Claude approval→auto transition still require the native walkthrough. Its checklist is `/Users/yusufalbazian/redline-wt/GUI-WALK-20261108-one-tab.md`. The candidate boot probe validates startup and storage reads only; it cannot replace those checks.

An offscreen, nonpersistent native WKWebView diagnostic passed six synthetic cases (326/640/900px frame heights, each with hidden/clip overflow). It preserved ancestor offsets during 20-line textarea growth, retained the scroller through hide/show, and hit-tested content through the viewport bottom. Evidence: `/tmp/redline-wk-scroll.zZQDFJ/report.json`, source `probe.swift`, and `snapshot.png`. It used no window, focus, keyboard or mouse input. Both overflow modes passed, so this does **not** reproduce the cutoff or validate real typing-driven caret reveal in React/Tiptap.

The actual-App fixture walkthrough also verified Draft → Plan in the original tab, returning to exactly one draft editor with the authored text intact, and returning to Plan (`/tmp/redline-draft-chain-verified/report.json`, 10/10 probes, clean harness). A generic plan-tab drop produced two distinct plan documents and a divider in the original tab (`/tmp/redline-chain-qa-final/report.json`, split scene 10/10). Secondary draft panes show independent read-only previews; the focused draft owns the editing/saving callbacks.

Final automated suites: 5,048 frontend tests across 391 files passed; Rust library 1,641 passed, 28 ignored, no failures. Logs: `/tmp/redline-one-tab-tests-final.log` and `/tmp/redline-backend-final-verified.log`. TypeScript, the final production Vite build, the Tauri release build and both helper release builds passed.


Final strict size gate passed without budget changes: release executable 38.99 MB / 41.40 MB; boot JS 99.8% of its 629,000-byte ceiling; distribution 9.57 MB / 9.625 MB. Full output: `/tmp/redline-one-tab-size-final.log`. Native build log: `/tmp/redline-one-tab-release-verified.log`.

The final executable passed its disposable native startup probe on port 55587: database migration, daemon bind, frontend IPC, representative reads and clean shutdown; interactive at 2,261 ms. It exited zero after 2,514 ms. Evidence: `/tmp/redline-one-tab-boot-result.log`; detailed report and log at `/var/folders/cw/9cr_94rn76dbkfks6yggdlj00000gn/T/redline-one-tab-boot-k8105t44/`. The installed app and production data were not replaced or restarted.
