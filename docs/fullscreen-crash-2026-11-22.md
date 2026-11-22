# Fullscreen crash — November 22, 2026

## Reproduction and cause

The installed `git:94a8125` release exited with code 101 when toggling native
fullscreen with the Browser pane selected and its restored localhost page
unable to complete its first navigation. The failure was reproduced with the
installed executable's stderr captured:

```text
thread 'main' panicked at wry-0.55.1/src/wkwebview/mod.rs:1349:40:
called `Option::unwrap()` on a `None` value
```

That line unwraps `WKWebView.URL()`. A page that has not committed a navigation,
including a failed first load, can legitimately have no URL. Thumbnail capture
used `view.url().ok()` to build its cache key. Tauri dispatches that getter to
the event-loop thread, so the panic closes the application before `.ok()` can
handle anything. Resizing asks for these thumbnails to stand in for native
browser views. The element picker had the same unsafe URL read.

The existing `webview_current_url` helper already handles nil native URLs.
Both remaining direct callers now use it. A missing URL makes capture return
a normal error before touching the snapshot cache or replacing a thumbnail;
the picker reports that inspection is unavailable. Pages that have loaded
retain their normal snapshot and inspection paths.

## Verification

- 38 browser-related Rust tests and 6 thumbnail tests passed.
- The regression guard rejects both pre-fix callers of the known panicking
  getter. Native fullscreen behavior also requires checking the signed app;
  the source guard alone does not exercise WebKit.
- TypeScript and the production build passed. The signed bundle passed strict
  signature verification and an isolated startup probe against a SQLite backup
  (398 plans and 96 drafts readable, frontend interactive in 2.252 seconds).
- Installed `rel-1795338839-94a8125` (`git:94a8125+local`) through the atomic
  activation helper. Repeated native fullscreen entry/exit with the failed
  localhost page (four transitions) and a loaded local fixture (two transitions).
  The app stayed alive; the fixture resized and accepted typing in fullscreen,
  retaining the input after exiting fullscreen.
- Inspection of the failed page returned the normal unavailable message.
  Inspection of the loaded fixture entered selection mode and cancelled
  normally. Opening the page menu, closing the test tab, and restoring the
  original tab also succeeded. The installed run logged no panic, and its
  liveness and main-renderer performance reads returned successfully.

Local diagnostic output: `/tmp/redline-crash-investigation.log` and
`/tmp/redline-fullscreen-backtrace.log`. These are temporary local artifacts;
the latter confirms the panic location but has no symbolized release stack.
Post-fix tracing is in `/tmp/redline-fullscreen-fixed.log`. The previous app
bundle is retained at `/tmp/redline-crash-previous/Redline.app` for rollback.
