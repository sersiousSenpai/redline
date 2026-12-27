// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const app = readFileSync("src/App.tsx", "utf8");
const drafter = readFileSync("src/components/PromptDrafter.tsx", "utf8");
describe("panel mask wiring", () => {
  it("no surface masks the side columns: the panel breaks and the narrow masks are gone (W4)", () => {
    for (const gone of ["setPanelBreaks", "panelMask(", "platePaneMask(", "paneCollapseOnMask(", "maskPanels(", "panelsMasked(", "immersiveHintSeen"]) expect(app).not.toContain(gone);
    // W6: the inert immersive overlay and the doc pin went with the adapter —
    // no shape mask, no hull rail, no break-out bit, no stored pin.
    for (const gone of ["effectiveShape", "isImmersive", "immersiveBroken", "ChromeSlot", "useEdgeReveal", "baseShape", "docPinned", "redline.doc.pinned"]) expect(app).not.toContain(gone);
    // The shape on screen is the user's, straight from the persisted flags
    // through the responsive poses.
    expect(app).toContain("const paneFullscreen = paneFullscreenPref && !paneCollapsed;");
  });
  it("only an owned chat graduation unfolds its conversation rail", () => {
    const arrival = app.slice(app.indexOf('const planUnlisten ='), app.indexOf('const bindFailedUnlisten ='));
    // A chat becoming its own plan keeps the originating conversation visible.
    // Unrelated plan arrivals still cannot change the reader's rail state.
    const graduation = arrival.slice(arrival.indexOf('const ownChatLaunch ='), arrival.indexOf('// A new version of the plan already selected'));
    expect(graduation).toContain('=== "focus" && ownChatLaunch');
    // For that plan alone: it is never saved as the choice for every plan.
    expect(graduation).toContain('if (window.innerWidth >= 1100) { setRailGuest(planKey(payload.sessionId));');
    expect(arrival).not.toContain("setPaneCollapsed");
    expect(arrival.replace(graduation, "")).not.toMatch(/setPaneCollapsed|revealPane|openPane|togglePane|setPanelBreaks/);
    expect(arrival).not.toMatch(/setDockOpenBy|openDock|closeDock|toggleDock|openRailTab|selectRailTab|toggleTalk/);
    // The masked-surface branch of `arrivalFocus`'s "focus": selects, never
    // yanks the surface — its Review action does that, and it is the
    // notices' one way to the plan.
    const maskedArrival = arrival.slice(arrival.indexOf('if (focus === "focus") {'), arrival.indexOf('// flash'));
    expect(maskedArrival.length).toBeGreaterThan(0);
    expect(arrival).toContain("paneMaskedRef.current");
    expect(maskedArrival).not.toContain("selectSurface");
    expect(maskedArrival).toContain('notice(arrivalMessage(title, revision), "Review")');
    const open = arrival.slice(arrival.indexOf("const openArrival = () => {"), arrival.indexOf("const notice ="));
    expect(open).toContain('selectSurfaceRef.current("document")');
    expect(open).toContain("focusIntercepted()");
    expect(arrival).toContain("action: { label, onAction: openArrival }");
    // The arrival-only opener is gone, so it cannot come back under its name.
    expect(app).not.toContain("openPanePref");
  });
  it("an arriving plan waits in a notice only while a surface with no document is in front (W4)", () => {
    // The arrival rule outlived the masks: the browser, Localhost, Memory,
    // and the drafter defer; the document, the tile (the plan beside a
    // surface) and Review (whose rail holds its threads) do not.
    expect(app).toContain('const surfaceInFront = stageSurface !== "document" && stageSurface !== "review" && !view.hasDocument && workspaceImmersive(workspace);');
    expect(app).toContain("paneMaskedRef.current = surfaceInFront;");
  });
  it("the rail's Talk is the conversation's one host: the dock column and the Discuss pill are gone (W4)", () => {
    expect(app).not.toContain("voiceDockRef");
    expect(app).not.toContain("<DiscussPill");
    expect(drafter).not.toContain("<DiscussPill");
    expect(app).toContain('const dockOpen = !paneCollapsed && railTab === "talk";');
    expect(app).toMatch(/railTab === "talk" \? \(/);
    // ⌘J and the page's toggle-monochat signal reach Talk.
    expect(app).toContain('window.addEventListener("redline:toggle-monochat", toggleTalk);');
  });
  it("voice comments expand their card without opening the pane or moving the plan", () => {
    const voice = app.slice(app.indexOf('// When a voice-authored comment'), app.indexOf('// Own-era diff'));
    expect(voice).not.toContain('setPaneCollapsed(false)');
    expect(voice).not.toContain('revealPane()');
    expect(voice).toContain('setAutoOpenCommentId(fresh.id)');
    // Focusing a comment scrolls the plan to it: a capture landing mid-
    // conversation must not move the reader (the panel's Show does, on a click).
    expect(voice).not.toMatch(/setFocusedCommentId|focusComment\(/);
  });
  it("loading a draft's comments cannot open its sidecar", () => {
    const load = drafter.slice(drafter.indexOf('void invoke<DraftComment[]>("draft_comment_list"'), drafter.indexOf('// Project the comments'));
    expect(load).toContain('setComments(list)');
    expect(load).not.toContain('setSidecarOpen');
  });
  it("chat continuations use the source origin and a token before graduation", () => {
    const continuation = app.slice(app.indexOf('const runContinuation ='), app.indexOf('// Seed the Prompt Drafter'));
    expect(continuation).toContain('continuationOrigin(source.conversationKind)');
    expect(app).toContain('isGraduation(arrivingLaunch, payload)');
  });
  it("registers a launch before typing and cannot restore pending after its arrival", () => {
    const launch = app.slice(app.indexOf('const launchPlan ='), app.indexOf('// "Run" on a Localhost'));
    expect(launch.indexOf('launchedPlansRef.current.set(launchId, pending)')).toBeLessThan(launch.indexOf('await deliverToTerminal'));
    expect(launch).toContain('if (launchedPlansRef.current.has(launchId)) setPendingLaunch(pending)');
  });
  it("responsive poses fold the side columns on a narrow window, and every fold gesture goes through them (D18)", () => {
    // D40: the tab on screen's minimum folds what it cannot sit beside.
    expect(app).toContain("const pose = responsivePose({ winWidth, sidebarCollapsed: sidebarCollapsedPref, paneCollapsed: paneCollapsedPref, narrowOpen, stageMin });");
    expect(app).toContain("const sidebarCollapsed = fullCanvas || pose.sidebarCollapsed;");
    expect(app).toContain("const paneCollapsed = fullCanvas || pose.paneCollapsed;");
    // Gestures edit the narrow opening while narrow, the preference otherwise.
    for (const name of ["revealSidebar", "revealPane", "toggleSidebar", "togglePane"]) {
      const body = app.slice(app.indexOf(`const ${name} = useCallback(`)).split("}, [")[0];
      expect(body).toMatch(/set(Rail|Sidebar)Folded\(/);
      expect(body).not.toMatch(/set(Pane|Sidebar)Collapsed\(/);
    }
    // The folded sidebar's icon pose and the folded rail's edge are in flow.
    expect(app).toContain("sidebarEdgeW: fullCanvas ? 0 : SIDEBAR_EDGE_W,");
    expect(app).toContain("paneEdgeW: fullCanvas ? 0 : RAIL_EDGE_W,");
    // A fullscreen rail hides the native webview under it.
    expect(app.slice(app.indexOf("const browserVisible ="), app.indexOf("openMenuCount === 0;"))).toContain("!paneFullscreen &&");
  });
  it("a drafter pane's Discussion is the draft's own threads, and a plan's piles show only for a plan or a review", () => {
    expect(app).toContain('railTab !== "discussion" ? railOtherBody : railKind === "drafter" ? (');
    expect(app).toContain("<div ref={setDrafterDiscussionSlot}");
    expect(app).toContain('discussionContext === "plan" && (railKind === "plan" || railKind === "review") && session && planDiscussable');
    // The drafter pane (W6: workbench/panes/drafter) hands the slot on.
    const pane = readFileSync("src/workbench/panes/drafterImpl.tsx", "utf8");
    expect(pane).toContain("discussionSlot={drafterDiscussionSlot}");
    expect(app).toContain('discussionShown={!paneCollapsed && railTab === "discussion" && railKind === "drafter"}');
    expect(drafter).toMatch(/discussionSlot &&\s*createPortal\(/);
    expect(drafter).toContain("{!onShowDiscussion && sidecarOpen && (");
  });
  it("a live voice conversation keeps the rail on Talk: a clicked mark goes into its composer instead", () => {
    const rule = app.slice(app.indexOf("// Voice stays first-class: while a voice conversation is live in Talk"), app.indexOf("}, [focusedCommentId, focusNonce, selectRailTab]);"));
    expect(rule).toContain("if (talkShownRef.current && discussionLiveRef.current) {");
    expect(rule).toContain('new CustomEvent("redline:talk-context"');
    expect(rule.indexOf('selectRailTab("discussion")')).toBeGreaterThan(rule.indexOf("return;"));
  });
  it("Talk is never empty: a pane with no conversation of its own hosts where it sits, and the picker never moves the centre", () => {
    const memo = app.slice(app.indexOf("const dockContexts = useMemo("), app.indexOf("const dockContext = activeConversation("));
    expect(memo).toContain("if (own.length > 0) return own;");
    expect(memo).toContain('conversationContexts({ ...inputs, surface: "document", plateMode: planDiscussable && activeId ? "plan" : "door" })');
    // ⌘J's palette entry is Talk's; the door has its own.
    expect(app).toContain("toggleDock: toggleTalk,");
    const pick = app.slice(app.indexOf("pickPanelRepo: (path"), app.indexOf("const panelRepo = {"));
    expect(pick).toContain("setPanelPicks(");
    expect(pick).not.toContain("showTerminal");
    expect(pick).not.toContain("selectSurface");
  });
});
