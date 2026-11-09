# Activity visual scenes

`activity-one`, `activity-two`, `activity-many` and their `activity-split-*`
variants run the real App and conversation components with synthetic normalized
wire snapshots from `scripts/activity-visual-scenes.mjs`. These are visual test
data, not captured provider executions and not proof of provider support.
Provider provenance/limitations live in `src-tauri/src/convo/fixtures/README.md`.

The single-agent scene stays compact. Two agents show the product-path and
3D-lifecycle tasks with a long name. Many agents include an explicit failure,
a completed summary, unavailable usage, and a child with unavailable updates.
Extra captures select the failed agent and the long task; the many-agent final
frame selects a child with unavailable updates. At 900px the app intentionally
uses its narrow Agent fallback after requesting side-by-side; 1440px shows the
actual Plan/Agent split. Only main-agent usage is supplied; no child totals are added. Expanded scenes
exercise the 40% pane-height budget, independent overflow and the visible
composer. The fake paging endpoint returns one older action. No prompts or
approval responses are sent.

Run light/dark at both sizes:

```sh
node scripts/app-visual-qa.mjs --scene activity-one,activity-two,activity-many,activity-split-one,activity-split-two,activity-split-many,chat --theme aurora,basic --size 1440x900,900x640 --out /tmp/redline-activity-qa --keep-going
```

The Chat scene checks the native ChatRoom composer (`data-chat-composer`),
not the optional Monochat composer. Session Agent/Plan controls are view chips
inside one session tab. Sidebar collapse is owned by the sidebar toolbar.

## Session-chain walkthroughs

`draft-plan-chain` uses the real Front Door → Draft UI, clicks the draft's
Plan button, waits for the real launch callback to record `draftId` and submit
the command to the fake PTY, then injects a synthetic plan correlated with that
actual `launchId` through `qa.arriveDraftPlan()`. It verifies the original tab
identity and tab count, returns to Draft to check one editor and retained text,
and returns to Plan. The generated plan is fixture text, not provider output.

`split-two-plans` dispatches browser DragEvents from the actual second sidebar
plan row to the first plan pane's right edge. The real App native-drop handlers
must produce two distinct plan panes and a divider in the original tab.
This covers application event wiring, not OS-level pointer drag delivery.

```sh
node scripts/app-visual-qa.mjs --scene draft-plan-chain,split-two-plans --theme aurora --size 1440x900 --out /tmp/redline-chain-qa-final --keep-going
```
