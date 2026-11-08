// SPDX-License-Identifier: Apache-2.0
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { Comment, ReviewSession } from "../../types";
import type { PlanPaneProps } from "../../components/plan/PlanPane";
import type { PlanEditorActions } from "../../components/PlanEditor";
import { PlanBody, type PlanBodyProps, loadPlanPane } from "./plan";

const Chrome = lazy(loadPlanPane);
export type PlanAction = "submit" | "approve" | "later" | "reopen" | "share" | "invite" | "restore" | "talk" | `build:${string}`;

/** Each tile owns its data, editor and scroll position. Global review controls
 * are borrowed only while they are bound to this exact session. */
export function ScopedPlan({ sessionId, version, active, body, chrome, onAction }: {
  sessionId: string; version: number | null; active: boolean;
  body: PlanBodyProps; chrome: Omit<PlanPaneProps, "children">;
  onAction: (action: PlanAction) => void;
}) {
  const [loaded, setLoaded] = useState<ReviewSession | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [viewed, setViewed] = useState<number | null>(version);
  const [focused, setFocused] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const document = useRef<HTMLElement>(null);
  const actions = useRef<PlanEditorActions | null>(null);
  const generation = useRef(0);
  const joined = body.joinedRoom?.config.sessionId === sessionId;
  const reload = useCallback(async () => {
    const seq = ++generation.current;
    try {
      const value = await invoke<ReviewSession | null>("get_session", { id: sessionId });
      if (seq === generation.current) { setLoaded(value); setError(value ? null : "This plan is no longer available."); }
    } catch (e) { if (seq === generation.current) setError(String(e)); }
  }, [sessionId]);
  useEffect(() => {
    if (joined) return;
    void reload();
    const stops = ["plan-received", "comments-changed", "session-status-changed"].map(name => listen<{sessionId: string}>(name, event => { if (event.payload.sessionId === sessionId) void reload(); }));
    return () => { ++generation.current; stops.forEach(stop => { void stop.then(fn => fn()); }); };
  }, [sessionId, reload, joined]);
  useEffect(() => setViewed(version), [version]);
  const bound = active && body.activeId === sessionId && chrome.session?.sessionId === sessionId;
  useEffect(() => { if (bound && chrome.session) setLoaded(chrome.session); }, [bound, chrome.session]);
  const session = bound ? chrome.session : loaded;
  const latest = session?.revisions[session.revisions.length - 1];
  const revisions = session?.revisions ?? [];
  const start = revisions.reduce((last, revision, i) => revision.threadStart ? i : last, 0);
  const thread = revisions.slice(start);
  const selected = bound ? body.viewedRevision : revisions.find(r => r.versionNumber === viewed) ?? latest;
  const historical = !!selected && selected !== latest;
  const changeVersion = bound ? body.setViewedVersionNumber : setViewed;
  const props: PlanBodyProps = {
    ...body, docScrollerRef: bound ? body.docScrollerRef : scroller, documentRef: bound ? body.documentRef : document,
    planActionsRef: bound ? body.planActionsRef : actions, activeId: sessionId, sessionReady: !!session, shellReady: true, plateMoving: false,
    docSurfaceActive: true, tocDocked: bound && body.tocDocked, joinedRoom: joined ? body.joinedRoom : null,
    joinedActive: joined, collaboratorCollab: joined ? body.collaboratorCollab : undefined,
    ownerCollab: bound ? body.ownerCollab : undefined, latest, sections: latest?.sections ?? [], latestComments: latest?.comments ?? [],
    threadRevisions: thread, viewedRevision: selected, isViewingHistorical: historical, historicalDiff: bound ? body.historicalDiff : undefined,
    setViewedVersionNumber: changeVersion, focusedCommentId: bound ? body.focusedCommentId : focused,
    handleHighlightClick: bound ? body.handleHighlightClick : setFocused,
    addEditorComment: bound ? body.addEditorComment : async request => { const saved = await invoke<Comment>("add_comment", { sessionId, request }); void reload(); return saved; },
    updateComment: bound ? body.updateComment : async (commentId, update) => { try { await invoke("update_comment", { sessionId, commentId, update }); void reload(); return true; } catch (e) { setError(String(e)); return false; } },
    deleteComment: bound ? body.deleteComment : async commentId => { await invoke("delete_comment", { sessionId, commentId }); void reload(); },
  };
  const localChrome: Omit<PlanPaneProps, "children"> = bound ? chrome : {
    ...chrome, sessionId, session, latestVersion: latest?.versionNumber ?? null, comments: thread.flatMap(r => r.comments),
    viewing: historical && selected && latest ? { viewing: selected.versionNumber, latest: latest.versionNumber, receivedAt: selected.receivedAt, onGoToLatest: () => setViewed(null) } : null,
    contents: { open: false, onToggle: null },
    notices: { askModeViolation: false, onDismissAskMode: () => {}, warning: null, onDismissWarning: () => setError(null), detached: null, onViewPrior: setViewed },
    footer: { author: session?.backend === "codex" ? "Codex" : "Claude", canApprove: !!session, canSubmit: !!session, waiting: false, waitingAsk: false,
      onSubmit: () => onAction("submit"), onApprove: () => onAction("approve"), onApproveLater: () => onAction("later"),
      approval: session?.status === "approved" ? { version: latest?.versionNumber ?? 1, runState: null, building: false } : null,
      buildTargets: [{ id: "same", label: "Continue this session" }], onBuild: id => onAction(`build:${id}`), onReopen: () => onAction("reopen"), terminals: 0 },
    planMenu: { ...chrome.planMenu, onShare: () => onAction("share"), onInvite: chrome.planMenu.onInvite ? () => onAction("invite") : null }, onShowTerminal: null,
  };
  return <Suspense fallback={null}><Chrome {...localChrome}>{error && !session && !joined ? <div role="alert">{error}<button onClick={() => void reload()}>Retry</button></div> : <PlanBody {...props} />}</Chrome></Suspense>;
}
