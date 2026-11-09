# Terminal recovery freeze — November 8, 2026

The installed `fde7fb5` build repeatedly froze during ordinary use, including
window dragging. This investigation captured the running application rather
than attributing the hang only to potentially blocking commands.

## Runtime evidence

- macOS logs recorded main-renderer unresponsiveness at 21:29, 21:30 and 21:36
  PST. A subsequent live reproduction held WebContent at about 100% CPU while
  its resident memory grew from roughly 280 MB to over 1.3 GB.
- Native samples of renderer PID 52922 spent almost all main-thread samples in
  `MicrotaskQueue::performMicrotaskCheckpoint` → `HTMLElement.offsetWidth` →
  style/layout resolution. The host process's main thread was mostly idle.
- A temporary layout-read diagnostic reproduced the stall in a second
  installed run. It recorded repeated xterm `WidthCache._measure` →
  `DomRenderer._setDefaultSpacing` → `_handleOptionsChanged` calls without
  yielding to a timer, including the 1,000th read in the same burst.
- A follow-up diagnostic captured the caller with **six** terminals mounted.
  Source-map resolution identified `TerminalView.tsx:499` (the theme assignment
  inside `repaint`) and `terminalRendering.ts:23` (the fleet recovery microtask).
  The diagnostic and source maps were removed from the final source/build.

Local investigation artifacts are in `/tmp/redline-freeze-*`, including native
samples, build logs and test logs. They are temporary files, not repository
fixtures. The temporary diagnostic friction records were exported to
`/tmp/redline-freeze-layout-traces.json` and removed from the app's crash counts;
real crash records were retained. These traces contain code stacks and element
classes, not terminal output or document content.

## Changes

- Coalesce terminal recovery at the next animation frame. Native callbacks may
  arrive in separate script evaluations; a microtask can run after each one,
  repeatedly doing fleet-wide work before input/paint. Keep the scheduling
  guard set throughout recovery to prevent reentrant recovery chains.
- Do not reassign every terminal's theme during recovery. Atlas invalidation
  already clears the WebGL model; visible terminals still refit and repaint.
  Actual theme changes retain their existing effect. Hidden DOM renderers no
  longer rebuild CSS and synchronously measure glyphs for recovery events.
- Preserve drawer maximization when revealing/adding/docking terminals,
  including when adding terminals spills into another wall. Resize the drawer
  once per animation frame and persist its height once on release. Preserve
  the stage-view snapshot when only terminal/drawer state changes.
- Route browser reading-list, review annotation/question/viewed-state and
  relay/terminal-settings commands through the existing ordered background
  queue. Startup logs independently confirmed these SQLite reads ran on the UI
  thread. This is a separate blocking risk, not the sampled renderer loop.

## Validation

227 targeted frontend tests passed across terminal recovery/lifecycle, drawer,
terminal layer, workbench stage, selectors and reducers. The recovery regression
checks separate microtask checkpoints, reentrant requests, disposed renderers,
and hidden-terminal recovery without theme writes; real theme changes still
apply. Drawer tests cover burst dragging, lost capture, cancellation on hide,
and maximization across multiple terminal groups.

All 33 backend performance guards passed, including ordered off-main routing
for the commands identified by the live logs. TypeScript checking passed.
Production builds use the repository's signed bundle/atomic-install workflow.

Installed `rel-1794204862-fde7fb5` (`git:fde7fb5+local`) and reopened it. All 13
performance reads over two minutes returned successfully. Renderer CPU samples
were 0–0.8%, footprint about 216–228 MB, and RSS about 213–224 MiB, without the
previous sustained growth. This is a short post-install observation, not a
long-running workload benchmark; the user's drag/add-terminal confirmation was
still pending when recorded.
