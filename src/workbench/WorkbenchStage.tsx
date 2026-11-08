// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
//
// The centre of the window under the workbench: the active set's tab strip
// and, below it, the active tab's panes — a pane, or the one split the app
// makes today (a document-family pane beside a surface, the tile; D24), laid
// out from the tab's `LayoutNode` tree with the divider below. App hands in
// `renderPane`, which dispatches a pane to its body in `./panes/*`, so this
// file knows kinds and layout and nothing about what a plan is.
//
// Kept tabs: the active tab and the three most recently shown stay mounted.
// A hidden kept tab is `inert` and skips layout and paint (styles.css), so its
// webviews, editors and terminals keep their state without laying out or
// painting, and switching back mounts nothing. Visibility reaches panes
// through `useDeferredValue`, so the strip and the tab paint before any
// pane reacts to being shown (a native webview coming forward, a review
// poll resuming). Singleton bodies never mount inside a tab — only their
// slots do (`SingletonSlot`).

import { createContext, useContext, lazy, memo, Suspense, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Columns2, Equal, Maximize2, Minimize2, Rows2, SquareArrowOutUpRight, X } from "lucide-react";

import { ErrorBoundary } from "../components/ErrorBoundary";
import { RowMenu, type RowAction } from "../components/RowMenu";
import { rafCoalesce } from "../lib/raf";
import { beginResizeSession, endResizeSession } from "../lib/resizeSession";
import { activeTabOf, isSplit, layoutMinWidth, normalizeWeights, paneIdsOf, paneTitle, shownPaneIds, type AnyPane, type PaneInit, type LayoutNode, type Tab, type TabSet } from "./model";
import { focusPaneKeyOf, isEqualizeKey } from "../lib/keymap";
import { dropTargetAt, paneBoxes, type DropTarget } from "./drop";
import { MIN_SPLIT_SHARE, type WorkbenchAction } from "./reducer";
import { beginMeasure, endMeasure } from "./perf";
import type { PaneStatus } from "./status";
import { useWorkbench, type WorkbenchStore } from "./store";
import type { TabStripItem } from "./TabStrip";
import { PANE_PRESS_EVENT } from "../lib/pressRelease";
import { TerminalDrawer } from "./TerminalDrawer";

/** Lazy, with a null fallback and warmed as this module evaluates: the strip
 *  is the first thing a tab switch paints, and nothing on the boot path
 *  needs its drag, rename and menu code before the first frame. */
const loadTabStrip = () => import("./TabStrip");
const TabStrip = lazy(() => loadTabStrip().then((m) => ({ default: m.TabStrip })));
if (typeof window !== "undefined") void loadTabStrip().catch(() => {});

/** How many tabs beyond the active one stay mounted. */
export const KEPT_TABS = 3;
const WorkspaceContext = createContext<WorkbenchStore | null>(null);

export interface PaneContext {
  /** The pane is in the active tab, after the deferred frame: the pane's
   *  own "am I on screen" (the browser's native show, a review's polls). */
  visible: boolean;
  /** The pane is the tab's focused pane. */
  focused: boolean;
  /** The pane's tab is the active tab (undeferred: the DOM's view). */
  active: boolean;
}

/** What App says about a pane beyond its kind: a richer title (the plan's
 *  heading), a status in the shared vocabulary, a small count. */
export interface PaneDescription {
  title?: string;
  status?: PaneStatus;
  count?: number;
}

export interface WorkbenchStageProps {
  store: WorkbenchStore;
  renderPane: (pane: AnyPane, ctx: PaneContext) => ReactNode;
  describePane?: (pane: AnyPane) => PaneDescription;
  /** Fired on split-divider drag start/end (the browser hides meanwhile). */
  onSplitDragging?: (dragging: boolean) => void;
  /** The strip's right-hand cluster. */
  right?: ReactNode;
  /** ⌘T: App opens the door tab (it knows the active pane's destination). */
  onNewTab: () => void;
  onNewTerminal?: () => void;
  terminalLabels?: ReadonlyMap<string, string>;
  sessionLabels?: ReadonlyMap<string, string>;
  /** A tab's ×: App closes it (it asks first when a wall in it is still
   *  running). Absent, the tab just closes. */
  onCloseTab?: (tabId: string) => void;
  /** The pane menu's Split right / down: App splits the focused pane with a
   *  door (it mints the door's draft), as ⌘D / ⌘⇧D. Absent, no split rows. */
  onSplit?: (direction: "row" | "column") => void;
  /** The pane menu's Close pane: App closes it (asking for a running wall).
   *  Absent, the pane just closes. */
  onClosePane?: (paneId: string) => void;
  /** The widest the stage can be at this window (D40): a merge whose panes
   *  cannot all keep their minimums in it is refused, and `onNoRoom` says
   *  so. Absent, merges are not measured. */
  room?: () => number;
  onNoRoom?: () => void;
}

const selectSet = (s: ReturnType<WorkbenchStore["getState"]>): TabSet | null => s.sets[s.activeKey] ?? null;
const selectKey = (s: ReturnType<WorkbenchStore["getState"]>) => s.activeKey;

export function WorkbenchStage({ store, renderPane, describePane, onSplitDragging, right, onNewTab, onNewTerminal, terminalLabels, sessionLabels, onCloseTab, onSplit, onClosePane, room, onNoRoom }: WorkbenchStageProps) {
  const set = useWorkbench(store, selectSet);
  const activeKey = useWorkbench(store, selectKey);
  const drawerMaximized = useWorkbench(store, s => !!s.drawer?.open && !!s.drawer.maximized);
  const activeTabId = set?.activeTabId ?? null;
  // The tab whose panes count as visible: one deferred frame behind the
  // DOM, so a switch paints before the panes react to it.
  const visibleTabId = useDeferredValue(activeTabId);

  // Kept tabs, most recently shown first, per set.
  const keptRef = useRef(new Map<string, string[]>());
  const kept = useMemo(() => {
    if (!set) return [] as string[];
    const list = keptRef.current.get(activeKey) ?? [];
    const next = activeTabId ? [activeTabId, ...list.filter((id) => id !== activeTabId && set.tabs[id])] : list.filter((id) => set.tabs[id]);
    const trimmed = next.slice(0, KEPT_TABS + 1);
    keptRef.current.set(activeKey, trimmed);
    return trimmed;
  }, [set, activeKey, activeTabId]);

  // Bodies live in stable per-pane portals. Layout changes move their host
  // nodes, preserving editors, drafts and scroll offsets across reparenting.
  const paneHosts = useRef(new Map<string, HTMLDivElement>());
  const retained = kept.flatMap(tabId => {
    const tab = set?.tabs[tabId];
    if (!tab || !set) return [];
    const shown = new Set(shownPaneIds(tab));
    return paneIdsOf(tab.root).flatMap(id => {
      const pane = set.panes[id]; if (!pane) return [];
      let host = paneHosts.current.get(id);
      if (!host) { host = document.createElement("div"); host.className = "rl-wb-pane-runtime"; paneHosts.current.set(id, host); }
      const active = tabId === activeTabId && shown.has(id) && !drawerMaximized;
      return [{ pane, host, ctx: { active, focused: tab.focusedPaneId === id, visible: active && tabId === visibleTabId } }];
    });
  });
  useEffect(() => {
    const live = new Set(retained.map(item => item.pane.id));
    for (const [id, host] of paneHosts.current) if (!live.has(id)) { host.remove(); paneHosts.current.delete(id); }
  });
  const renderSlot = (pane: AnyPane) => <RetainedPaneSlot host={paneHosts.current.get(pane.id)!} />;

  const dispatch = store.dispatch;
  // A merge measured against the stage's room (D40): refused, it leaves the
  // quiet hint instead of a tab whose panes cannot keep their minimums.
  const merge = useCallback(
    (action: Extract<WorkbenchAction, { type: "mergeTab" }>) => {
      const before = store.getState();
      store.dispatch(room ? { ...action, room: room() } : action);
      if (room && store.getState() === before) onNoRoom?.();
    },
    [store, room, onNoRoom],
  );
  const onSelect = useCallback((tabId: string) => {
    beginMeasure("wb:tab-switch");
    dispatch({ type: "selectTab", tabId });
  }, [dispatch]);
  const onClose = useCallback((tabId: string) => (onCloseTab ? onCloseTab(tabId) : dispatch({ type: "closeTab", tabId })), [dispatch, onCloseTab]);
  const onReorder = useCallback((tabId: string, to: number) => dispatch({ type: "reorderTab", tabId, to }), [dispatch]);
  const onReopen = useCallback(() => dispatch({ type: "reopenClosed" }), [dispatch]);
  const onRename = useCallback(
    (tabId: string, title: string) => {
      const s = store.getState();
      const current = s.sets[s.activeKey];
      const tab = current?.tabs[tabId];
      if (!current || !tab) return;
      dispatch({ type: "renamePane", paneId: tab.focusedPaneId, title });
    },
    [dispatch, store],
  );
  const onFocusPane = useCallback((paneId: string) => dispatch({ type: "focusPane", paneId }), [dispatch]);
  const onMoveToNewTab = useCallback(
    (tabId: string) => {
      const s = store.getState();
      const tab = s.sets[s.activeKey]?.tabs[tabId];
      if (tab) dispatch({ type: "movePaneToTab", paneId: tab.focusedPaneId });
    },
    [dispatch, store],
  );
  const onMerge = useCallback(
    (tabId: string, dir: -1 | 1) => {
      const s = store.getState();
      const order = s.sets[s.activeKey]?.order ?? [];
      const into = order[order.indexOf(tabId) + dir];
      // Into the tab on its left it lands on that tab's right, and the
      // other way: the strip's order, read across the split.
      if (into) merge({ type: "mergeTab", tabId, intoTabId: into, edge: dir < 0 ? "right" : "left" });
    },
    [merge, store],
  );

  // Merge by drag: a tab dragged down out of the strip lights the half of
  // the pane under it that it would take; let go there, it merges. The tab
  // in front cannot merge into itself. While a tab hangs over the stage the
  // webviews show their snapshots (a resize session), so the page under the
  // pointer is the DOM's and the drop zone paints over it.
  const tabsRef = useRef<HTMLDivElement | null>(null);
  const [drop, setDrop] = useState<{ tabId: string; target: DropTarget } | null>(null);
  const dragSession = useRef(false);
  const endDragSession = useCallback(() => {
    if (!dragSession.current) return;
    dragSession.current = false;
    endResizeSession();
  }, []);
  useEffect(() => endDragSession, [endDragSession]);

  // ⌃⌘ + an arrow: the pane that way ON SCREEN (the rendered boxes, not the
  // tree: a column beside a row has more than one neighbour a tree walk
  // could pick). ⌘⌥= evens every split of the tab. Capture phase, ahead of
  // xterm's arrows; a lone pane leaves the keys alone. The stage's own keys,
  // so they ride its chunk, not the boot path.
  useEffect(() => {
    const onPaneKey = (e: KeyboardEvent) => {
      const dir = focusPaneKeyOf(e);
      const even = !dir && isEqualizeKey(e);
      if (!dir && !even) return;
      const s = store.getState();
      const current = s.sets[s.activeKey];
      const tab = current ? activeTabOf(current) : null;
      if (!tab || !isSplit(tab.root)) return;
      e.preventDefault();
      e.stopPropagation();
      if (dir) dispatch({ type: "focusPane", dir, rects: paneBoxes(tabsRef.current, tab.id) });
      else dispatch({ type: "equalize" });
    };
    // The same chords pressed in a web page, forwarded (browser_signals.js →
    // BrowserPane's `redline:pane-key`).
    const fromPage = (e: Event) => {
      const value = (e as CustomEvent<string>).detail;
      const dir = value === "focus-left" ? "left" : value === "focus-right" ? "right" : value === "focus-up" ? "up" : value === "focus-down" ? "down" : null;
      if (!dir && value !== "equalize") return;
      const s = store.getState();
      const current = s.sets[s.activeKey];
      const tab = current ? activeTabOf(current) : null;
      if (!tab || !isSplit(tab.root)) return;
      if (dir) dispatch({ type: "focusPane", dir, rects: paneBoxes(tabsRef.current, tab.id) });
      else dispatch({ type: "equalize" });
    };
    window.addEventListener("keydown", onPaneKey, true);
    window.addEventListener("redline:pane-key", fromPage);
    return () => {
      window.removeEventListener("keydown", onPaneKey, true);
      window.removeEventListener("redline:pane-key", fromPage);
    };
  }, [dispatch, store]);
  const targetAt = useCallback(
    (tabId: string, at: { x: number; y: number }): DropTarget | null => {
      const s = store.getState();
      const current = s.sets[s.activeKey];
      if (!current?.activeTabId || current.activeTabId === tabId) return null;
      return dropTargetAt(paneBoxes(tabsRef.current, current.activeTabId, true), at.x, at.y);
    },
    [store],
  );
  const onDragOut = useCallback(
    (tabId: string, at: { x: number; y: number } | null) => {
      if (!at) {
        endDragSession();
        setDrop(null);
        return;
      }
      if (!dragSession.current) {
        dragSession.current = true;
        beginResizeSession();
      }
      const target = targetAt(tabId, at);
      if (!target) {
        setDrop(null);
        return;
      }
      setDrop((prev) =>
        prev && prev.tabId === tabId && prev.target.paneId === target.paneId && prev.target.edge === target.edge && prev.target.zone.width === target.zone.width && prev.target.zone.height === target.zone.height ? prev : { tabId, target },
      );
    },
    [endDragSession, targetAt],
  );
  const onDropOut = useCallback(
    (tabId: string, at: { x: number; y: number }) => {
      const target = targetAt(tabId, at);
      endDragSession();
      setDrop(null);
      if (target) merge({ type: "mergeTab", tabId, paneId: target.paneId, edge: target.edge });
    },
    [merge, endDragSession, targetAt],
  );
  const onResize = useCallback((tabId: string, path: number[], weights: number[]) => dispatch({ type: "resizeSplit", tabId, path, weights }), [dispatch]);

  const [paneDrop, setPaneDrop] = useState<{ paneId: string; edge: "left" | "right" | "top" | "bottom" | "center"; zone: {left:number;top:number;width:number;height:number} } | null>(null);
  useEffect(() => { const clear = () => setPaneDrop(null); window.addEventListener("dragend", clear); return () => window.removeEventListener("dragend", clear); }, []);
  const nativeTarget = (x: number, y: number) => {
    const current = store.getState().sets[store.getState().activeKey];
    if (!current?.activeTabId) return null;
    const boxes = paneBoxes(tabsRef.current, current.activeTabId, true);
    const target = dropTargetAt(boxes, x, y);
    if (!target) return null;
    const box = boxes[target.paneId];
    const fx = (x - box.left) / box.width, fy = (y - box.top) / box.height;
    return fx > .25 && fx < .75 && fy > .25 && fy < .75 ? { ...target, edge: "center" as const, zone: box } : target;
  };
  useEffect(() => {
    const ours = (event: DragEvent) => [...(event.dataTransfer?.types ?? [])].some(type => type === "application/x-redline-pane" || type === "application/x-redline-surface");
    const over = (event: DragEvent) => {
      if (!ours(event)) return;
      const target = nativeTarget(event.clientX, event.clientY);
      setPaneDrop(target);
      if (target) { event.preventDefault(); if (event.dataTransfer) event.dataTransfer.dropEffect = "move"; }
    };
    const dropPane = (event: DragEvent) => {
      if (!ours(event) || !event.dataTransfer) return;
      const target = nativeTarget(event.clientX, event.clientY); setPaneDrop(null); endDragSession();
      if (!target) return;
      event.preventDefault();
      let paneId = event.dataTransfer.getData("application/x-redline-pane");
      if (!paneId) {
        try {
          const pane = JSON.parse(event.dataTransfer.getData("application/x-redline-surface")) as PaneInit;
          if (pane.kind !== "plan" && pane.kind !== "chat") return;
          store.dispatch({ type: "openInActive", pane });
          const current = store.getState().sets[store.getState().activeKey];
          paneId = current?.activeTabId ? current.tabs[current.activeTabId].focusedPaneId : "";
        } catch { return; }
      }
      if (paneId) store.dispatch({ type: "placePane", paneId, targetId: target.paneId, edge: target.edge });
    };
    const start = (event: DragEvent) => { if (ours(event) && !dragSession.current) { dragSession.current = true; beginResizeSession(); } };
    window.addEventListener("dragstart", start); window.addEventListener("dragover", over); window.addEventListener("drop", dropPane); window.addEventListener("dragend", endDragSession);
    return () => { window.removeEventListener("dragstart", start); window.removeEventListener("dragover", over); window.removeEventListener("drop", dropPane); window.removeEventListener("dragend", endDragSession); };
  });

  const tabs: TabStripItem[] = useMemo(() => {
    if (!set) return [];
    // The tour's anchors: the first Agent and terminals tab.
    const toured = new Set<string>();
    const tourOf = (pane: AnyPane): string | undefined => {
      const id = pane.kind === "terminals" ? "terminals-tab" : pane.kind === "chat" && pane.data.source === "agent" ? "agent-tab" : undefined;
      if (!id || toured.has(id)) return undefined;
      toured.add(id);
      return id;
    };
    return set.order.flatMap((id) => {
      const tab = set.tabs[id];
      if (!tab || tab.docked) return [];
      const panes = paneIdsOf(tab.root).map((p) => set.panes[p]).filter((p): p is AnyPane => Boolean(p));
      // The tab wears its focused pane's identity, and the worst status of
      // all its panes.
      const lead = isSplit(tab.root) && tab.root.session ? panes.find(p => p.kind === "plan") ?? panes[0] : set.panes[tab.focusedPaneId] ?? panes[0];
      if (!lead) return [];
      const described = panes.map((p) => describePane?.(p) ?? {});
      const statuses = described.map((d) => d.status).filter((s): s is PaneStatus => Boolean(s));
      const status: PaneStatus | undefined = statuses.includes("needs") ? "needs" : statuses.includes("working") ? "working" : statuses.length && statuses.every((s) => s === "exited") ? "exited" : undefined;
      const leadIndex = Math.max(0, panes.indexOf(lead));
      const item: TabStripItem = { id, kind: lead.kind, title: described[leadIndex]?.title ?? paneTitle(lead), status, preview: lead.preview, count: described[leadIndex]?.count, tour: tourOf(lead), split: isSplit(tab.root) };
      return [item];
    });
  }, [set, describePane]);

  if (!set) return <div className="rl-wb-stage" />;
  return (
    <WorkspaceContext.Provider value={store}><div className="rl-wb-stage" data-wb-key={activeKey}>
      <Suspense fallback={<div className="rl-wb-strip" aria-hidden />}>
        <TabStrip
          tabs={tabs}
          activeTabId={activeTabId}
          onSelect={onSelect}
          onClose={onClose}
          onReorder={onReorder}
          onRename={onRename}
          onNew={onNewTab}
          onReopen={onReopen}
          canReopen={set.closed.length > 0}
          onDragOut={onDragOut}
          onDropOut={onDropOut}
          onMoveToNewTab={onMoveToNewTab}
          onMerge={onMerge}
          right={
            <>
              {right}
              <PaneMenu store={store} onSplit={onSplit} onClosePane={onClosePane} />
            </>
          }
        />
      </Suspense>
      <div className="rl-wb-tabs" ref={tabsRef} style={drawerMaximized ? { display: "none" } : undefined}>
        {paneDrop && createPortal(<div className="rl-wb-drop-zone" data-drop-edge={paneDrop.edge} style={paneDrop.zone} aria-hidden />, document.body)}
        {kept.map((tabId) => {
          const tab = set.tabs[tabId];
          if (!tab) return null;
          const active = tabId === activeTabId;
          return (
            <TabBody
              key={`${activeKey}:${tabId}`}
              tab={tab}
              panes={set.panes}
              active={active}
              visible={active && tabId === visibleTabId && !drawerMaximized}
              renderPane={renderSlot}
              onFocusPane={onFocusPane}
              onResize={onResize}
              onSplitDragging={onSplitDragging}
            />
          );
        })}
        {/* On the body, fixed: over the terminal layer and any webview
            snapshot, whatever stacking context the stage sits in. */}
        {drop &&
          createPortal(
            <div
              className="rl-wb-drop-zone"
              data-drop-edge={drop.target.edge}
              data-drop-pane={drop.target.paneId}
              aria-hidden
              style={{ left: drop.target.zone.left, top: drop.target.zone.top, width: drop.target.zone.width, height: drop.target.zone.height }}
            />,
            document.body,
          )}
      </div>
      {retained.map(({pane, host, ctx}) => createPortal(<ErrorBoundary region={pane.kind} fallback={(error, reset) => <PaneFallback region={pane.kind} error={error} reset={reset} />}>{renderPane(pane, ctx)}</ErrorBoundary>, host, pane.id))}
      <TerminalDrawer store={store} onNew={onNewTerminal} terminalLabels={terminalLabels} sessionLabels={sessionLabels} />
    </div></WorkspaceContext.Provider>
  );
}

function RetainedPaneSlot({ host }: { host: HTMLDivElement }) {
  const slot = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = slot.current;
    if (!node || !host) return;
    node.appendChild(host);
    return () => { if (host.parentNode === node) node.removeChild(host); };
  }, [host]);
  return <div ref={slot} className="rl-wb-pane-runtime" />;
}

const selectFocusedTab = (s: ReturnType<WorkbenchStore["getState"]>) => {
  const set = s.sets[s.activeKey];
  return set ? activeTabOf(set) : null;
};

/** The strip's ⋯ (the design's pane menu): what can be done to the focused
 *  pane — split it, zoom it, even out the tab, move it to a tab of its own,
 *  close it. Each row names its key. */
function PaneMenu({ store, onSplit, onClosePane }: { store: WorkbenchStore; onSplit?: (direction: "row" | "column") => void; onClosePane?: (paneId: string) => void }) {
  const tab = useWorkbench(store, selectFocusedTab);
  const [open, setOpen] = useState(false);
  const actions = useMemo<RowAction[]>(() => {
    if (!tab) return [];
    const split = isSplit(tab.root);
    const paneId = tab.focusedPaneId;
    const out: RowAction[] = [];
    const focused = store.getState().sets[store.getState().activeKey]?.panes[paneId];
    if (focused?.kind === "chat" && focused.data.source === "agent") out.push({ label: "Move CLI to terminal drawer", onSelect: () => store.dispatch({ type: "demoteAgent", paneId }) });
    if (focused?.kind === "terminals") out.push({ label: "Move to terminal drawer", onSelect: () => store.dispatch({ type: "dockPane", paneId, docked: true }) });
    if (onSplit) {
      out.push(
        { label: "Split right", icon: <Columns2 size={14} aria-hidden />, shortcut: "⌘D", onSelect: () => onSplit("row") },
        { label: "Split down", icon: <Rows2 size={14} aria-hidden />, shortcut: "⌘⇧D", onSelect: () => onSplit("column") },
      );
    }
    if (split) {
      const current = store.getState().sets[store.getState().activeKey];
      for (const targetId of shownPaneIds(tab).filter(id => id !== paneId)) {
        const title = current?.panes[targetId] ? paneTitle(current.panes[targetId]) : "pane";
        out.push({ label: `Swap with ${title}`, onSelect: () => store.dispatch({ type: "placePane", paneId, targetId, edge: "center" }) });
        out.push({ label: `Move right of ${title}`, onSelect: () => store.dispatch({ type: "placePane", paneId, targetId, edge: "right" }) });
        out.push({ label: `Move below ${title}`, onSelect: () => store.dispatch({ type: "placePane", paneId, targetId, edge: "bottom" }) });
      }
      out.push(
        { label: tab.zoomed ? "Put the tab back" : "Zoom the pane", icon: tab.zoomed ? <Minimize2 size={14} aria-hidden /> : <Maximize2 size={14} aria-hidden />, shortcut: "⌘⇧↩", divided: out.length > 0, onSelect: () => store.dispatch({ type: "zoomPane" }) },
        { label: "Even out the splits", icon: <Equal size={14} aria-hidden />, shortcut: "⌘⌥=", onSelect: () => store.dispatch({ type: "equalize" }) },
        { label: "Move to a new tab", icon: <SquareArrowOutUpRight size={14} aria-hidden />, divided: true, onSelect: () => store.dispatch({ type: "movePaneToTab", paneId }) },
        { label: "Close pane", icon: <X size={14} aria-hidden />, onSelect: () => (onClosePane ? onClosePane(paneId) : store.dispatch({ type: "closePane", paneId })) },
      );
    }
    return out;
  }, [tab, onSplit, onClosePane, store]);
  if (!tab || actions.length === 0) return null;
  return <RowMenu open={open} onOpenChange={setOpen} actions={actions} label="the pane" triggerClassName="rl-wb-right-btn rl-wb-pane-menu" />;
}

const TabBody = memo(function TabBody({ tab, panes, active, visible, renderPane, onFocusPane, onResize, onSplitDragging }: {
  tab: Tab;
  panes: Record<string, AnyPane>;
  active: boolean;
  visible: boolean;
  renderPane: (pane: AnyPane, ctx: PaneContext) => ReactNode;
  onFocusPane: (paneId: string) => void;
  onResize: (tabId: string, path: number[], weights: number[]) => void;
  onSplitDragging?: (dragging: boolean) => void;
}) {
  // `wb:tab-switch` ends when THIS tab's panes have committed as the active
  // ones and the next frame has painted them — the pane's paint, not the
  // strip's.
  useLayoutEffect(() => {
    if (!active) return;
    const frame = requestAnimationFrame(() => endMeasure("wb:tab-switch"));
    return () => cancelAnimationFrame(frame);
  }, [active]);
  // Focus follows the tab. `inert` keeps a hidden tab from TAKING focus but
  // does not move a focus it already holds, so a door left focused in a tab
  // just hidden went on swallowing typing meant elsewhere (a tile's ▾ menu):
  // hiding blurs whatever inside had it. Shown, the tab's focused pane
  // takes the caret — unless something live already has it (a terminal the
  // wall just focused, a field the user is in), so this never steals.
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const shownOnce = useRef(false);
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    if (!active) {
      const held = document.activeElement;
      if (held instanceof HTMLElement && body.contains(held)) held.blur();
      return;
    }
    // The first show is boot or a new tab, whose bodies place their own
    // caret (the door's box on ⌘T).
    if (!shownOnce.current) {
      shownOnce.current = true;
      return;
    }
    const frame = requestAnimationFrame(() => {
      const held = document.activeElement;
      // An element no longer drawn (inside a layer gone display:none, like a
      // hidden terminal's textarea) is a stray caret too.
      const stray = !held || held === document.body || !!held.closest("[inert], [data-hidden]") || undrawn(held);
      if (!stray) return;
      body.querySelector<HTMLElement>(".rl-wb-pane[data-focused]")?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [active]);
  return (
    <div
      ref={bodyRef}
      className="rl-wb-tab-body"
      data-hidden={active ? undefined : ""}
      // `inert` keeps a hidden kept tab out of focus and the accessibility
      // tree; React 19 forwards the boolean.
      inert={!active}
      role="tabpanel"
      data-wb-tab={tab.id}
      data-zoomed={tab.zoomed ? "" : undefined}
    >
      <LayoutView node={tab.root} path={[]} tab={tab} panes={panes} active={active} visible={visible} renderPane={renderPane} onFocusPane={onFocusPane} onResize={onResize} onSplitDragging={onSplitDragging} />
    </div>
  );
});

function LayoutView({ node, path, tab, panes, active, visible, renderPane, onFocusPane, onResize, onSplitDragging }: {
  node: LayoutNode;
  path: number[];
  tab: Tab;
  panes: Record<string, AnyPane>;
  active: boolean;
  visible: boolean;
  renderPane: (pane: AnyPane, ctx: PaneContext) => ReactNode;
  onFocusPane: (paneId: string) => void;
  onResize: (tabId: string, path: number[], weights: number[]) => void;
  onSplitDragging?: (dragging: boolean) => void;
}) {
  const store = useContext(WorkspaceContext);
  if (!isSplit(node)) {
    const pane = panes[node.pane];
    if (!pane) return null;
    const focused = tab.focusedPaneId === pane.id;
    // A zoomed tab shows its zoomed pane over the whole tab; the others stay
    // mounted (their state, their editors) but are off screen to their
    // bodies too: no webview, no wall pinned over them.
    const zoomedHere = tab.zoomed === pane.id;
    const hiddenByZoom = !!tab.zoomed && !zoomedHere;
    const shown = active && !hiddenByZoom;
    return (
      <PaneBox paneId={pane.id} kind={pane.kind} focused={focused} zoomed={zoomedHere} onFocusPane={onFocusPane}>
        <ErrorBoundary region={pane.kind} fallback={(err, reset) => <PaneFallback region={pane.kind} error={err} reset={reset} />}>
          {renderPane(pane, { visible: visible && !hiddenByZoom, focused, active: shown })}
        </ErrorBoundary>
      </PaneBox>
    );
  }
  const children = node.children.map((child, i) => (
    <LayoutView key={paneIdsOf(child).join(":")} node={child} path={[...path, i]} tab={tab} panes={panes} active={active && (!node.session || !node.selected || paneIdsOf(child).includes(node.selected))} visible={visible && (!node.session || !node.selected || paneIdsOf(child).includes(node.selected))} renderPane={renderPane} onFocusPane={onFocusPane} onResize={onResize} onSplitDragging={onSplitDragging} />
  ));
  if (node.session) {
    const ids = paneIdsOf(node);
    const select = (paneId?: string) => store?.dispatch({ type: "sessionView", session: node.session!, paneId });
    return <div className="rl-session-views">
      <div className="rl-session-view-tabs" role="toolbar" aria-label="Session views">
        {ids.map(id => {
          const pane = panes[id];
          const agent = pane?.kind === "chat" && pane.data.source === "agent";
          const label = pane?.kind === "plan" ? "Plan" : pane?.kind === "chat" ? (agent ? "Conversation" : ids.some(other => panes[other]?.kind === "chat" && (panes[other] as Extract<AnyPane, {kind:"chat"}>).data.source === "agent") ? "Earlier conversation" : "Conversation") : pane ? paneTitle(pane) : "View";
          return <button key={id} type="button" title={label} data-tour={agent ? "agent-tab" : undefined} aria-pressed={node.selected === id} onClick={() => select(id)}>{label}</button>;
        })}
        <button type="button" aria-pressed={!node.selected} onClick={() => select()} title="Show plan and conversation side by side"><Columns2 size={14} /> Side by side</button>
      </div>
      <SplitView column={false} selected={node.selected ? node.children.findIndex(child => paneIdsOf(child).includes(node.selected!)) : undefined} weights={node.weights} mins={node.children.map(child => layoutMinWidth(child, panes))} onWeightsChange={weights => onResize(tab.id, path, weights)} onDraggingChange={onSplitDragging}>{children}</SplitView>
    </div>;
  }
  return (
    <SplitView
      column={node.direction === "column"}
      weights={node.weights}
      mins={node.direction === "row" ? node.children.map((child) => layoutMinWidth(child, panes)) : undefined}
      onWeightsChange={(weights) => onResize(tab.id, path, weights)}
      onDraggingChange={onSplitDragging}
    >
      {children}
    </SplitView>
  );
}

/** A pane's box. Focus follows the pointer into it: a press anywhere inside
 *  makes it the tab's focused pane, heard in the DOM's capture phase on the
 *  box itself. Not React's `onPointerDownCapture`: a singleton's body (the
 *  plan, the browser, the companion chat) is a portal mounted elsewhere in
 *  React's tree and only moved into this box in the DOM, so React never
 *  routed its presses here — a click in the plan's text left the focus on
 *  the other pane (W5 walk). A focused document beside a surface keeps the
 *  surface on screen (`view.ts`: the surface never follows focus). */
function PaneBox({ paneId, kind, focused, zoomed, onFocusPane, children }: {
  paneId: string;
  kind: string;
  focused: boolean;
  zoomed: boolean;
  onFocusPane: (paneId: string) => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || focused) return;
    const press = () => onFocusPane(paneId);
    el.addEventListener("pointerdown", press, true);
    // A press its document never saw: a click in a browser page, told by
    // the page (BrowserPane).
    el.addEventListener(PANE_PRESS_EVENT, press);
    return () => {
      el.removeEventListener("pointerdown", press, true);
      el.removeEventListener(PANE_PRESS_EVENT, press);
    };
  }, [paneId, focused, onFocusPane]);
  return (
    <div
      ref={ref}
      className="rl-wb-pane"
      data-pane-kind={kind}
      data-pane-id={paneId}
      data-focused={focused ? "" : undefined}
      data-zoomed={zoomed ? "" : undefined}
      // Focusable by script only (the stage hands it the caret when its tab
      // is shown), never a Tab stop.
      tabIndex={-1}
    >
      <button className="rl-pane-grip" type="button" draggable aria-label="Move pane" title="Drag to an edge to split, or the center to swap"
        onDragStart={event => { event.dataTransfer.setData("application/x-redline-pane", paneId); event.dataTransfer.effectAllowed = "move"; }}
        onDragEnd={() => window.dispatchEvent(new Event("redline:pane-drag-ended"))}>⠿</button>
      {children}
    </div>
  );
}

/** `el` sits under a `display: none` ancestor (or is one): focused, it is
 *  a caret nobody can see. Walked only on a tab's show. */
function undrawn(el: Element): boolean {
  for (let at: Element | null = el; at && at !== document.body; at = at.parentElement) {
    if (getComputedStyle(at).display === "none") return true;
  }
  return false;
}

/** The narrowest share a child of a split keeps while a divider drags
 *  (`MIN_SPLIT_SHARE`, which the reducer keeps too). A weight of 0 is not a
 *  weight, and a pane goes by its own ✕, not by a drag to the edge. */
export const MIN_SHARE = MIN_SPLIT_SHARE;

/** The divider's thickness, in px: one rule (D38). Its grab zone overhangs
 *  it on both sides without taking layout (`.rl-split-divider::before`). */
const DIVIDER = 1;

/** A split of any arity: its children laid out by weight (each child's
 *  `flex-grow`, over a zero basis, so the dividers' own pixels come off the
 *  top) and never below its minimum across a row (D40: `min-width`, which
 *  flex honours over the weight), and a divider in every gap. A drag moves the two children either
 *  side of its divider and no other: the pair's total share is fixed, each
 *  keeps `MIN_SHARE` of the whole split. The live shares are written straight
 *  onto the pair's `flex-grow`, so a drag frame costs two style writes plus
 *  layout and re-renders no pane; the split's weights take the result once,
 *  on release. A drag holds a resize session (`lib/resizeSession`), so every
 *  native webview shows its snapshot meanwhile, and `onDraggingChange` tells
 *  App. A double-click evens the pair. */
export function SplitView({ column, weights, mins, selected, onWeightsChange, onDraggingChange, children }: {
  selected?: number;
  column: boolean;
  weights: readonly number[];
  /** Each child's hard stop across the split, px (D40; a row split's): a
   *  child never draws below it, and a divider stops there. */
  mins?: readonly number[];
  onWeightsChange: (next: number[]) => void;
  onDraggingChange?: (dragging: boolean) => void;
  children: ReactNode[];
}) {
  const cells = useRef<(HTMLDivElement | null)[]>([]);
  const n = children.length;
  const shares = normalizeWeights(weights, n);
  const startDrag = (gap: number, e: ReactPointerEvent) => {
    e.preventDefault();
    const a = cells.current[gap];
    const b = cells.current[gap + 1];
    if (!a || !b) return;
    // Captured, so a fast drag that leaves the seam keeps tracking.
    const handle = e.currentTarget as HTMLElement;
    const pointerId = e.pointerId;
    handle.setPointerCapture?.(pointerId);
    onDraggingChange?.(true);
    beginResizeSession();
    // Nothing but this drag moves the pair: read it once, not per event.
    const ra = a.getBoundingClientRect();
    const rb = b.getBoundingClientRect();
    const origin = column ? ra.top : ra.left;
    const span = column ? ra.height + rb.height : ra.width + rb.width;
    const total = shares[gap] + shares[gap + 1];
    const startShare = total > 0 ? shares[gap] / total : 0.5;
    // The pair's stops: each keeps MIN_SHARE of the whole split and, across
    // a row, its own minimum in px (D40). A pair already at its floors stays
    // where it is.
    const floor = Math.min(0.5, MIN_SHARE / total);
    const lo = Math.min(startShare, Math.max(floor, span > 0 ? (mins?.[gap] ?? 0) / span : 0));
    const hi = Math.max(startShare, Math.min(1 - floor, span > 0 ? 1 - (mins?.[gap + 1] ?? 0) / span : 1));
    let pending = startShare;
    const write = (r: number) => {
      a.style.flexGrow = String(r * total);
      b.style.flexGrow = String((1 - r) * total);
    };
    const apply = rafCoalesce(write);
    const move = (ev: PointerEvent) => {
      if (span <= 0) return;
      const pos = (column ? ev.clientY : ev.clientX) - origin - DIVIDER / 2;
      pending = Math.max(lo, Math.min(hi, pos / span));
      apply(pending);
    };
    // Every way a drag ends ends it once: a release commits; a cancel (the
    // OS took the pointer) or a lost capture puts the split back. Either
    // way the resize session closes, or the webview would stay on its
    // snapshot.
    let done = false;
    const finish = (commit: boolean) => {
      if (done) return;
      done = true;
      apply.cancel();
      // The exact rest position lands before the commit: no frame where the
      // DOM and the state disagree.
      write(commit ? pending : startShare);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", escape, true);
      handle.removeEventListener("lostpointercapture", cancel);
      if (handle.hasPointerCapture?.(pointerId)) handle.releasePointerCapture?.(pointerId);
      if (commit) onWeightsChange(pairAt(shares, gap, pending));
      onDraggingChange?.(false);
      endResizeSession();
    };
    const up = () => finish(true);
    const cancel = () => finish(false);
    // Esc mid-drag puts the split back where it was, and is the drag's alone:
    // captured at the window and stopped there, so no door, pane or menu
    // also takes it as its own dismissal (an untouched door closing under
    // the drag left its pane blank).
    const escape = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape") return;
      ev.preventDefault();
      ev.stopPropagation();
      finish(false);
    };
    window.addEventListener("keydown", escape, true);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    handle.addEventListener("lostpointercapture", cancel);
  };
  const out: ReactNode[] = [];
  children.forEach((child, i) => {
    if (i > 0 && selected === undefined) {
      const gap = i - 1;
      out.push(
        <div
          key={`d${gap}`}
          onPointerDown={(e) => startDrag(gap, e)}
          onDoubleClick={() => onWeightsChange(pairAt(shares, gap, 0.5))}
          title="Drag to resize · double-click to even"
          className="rl-split-divider shrink-0"
          role="separator"
          aria-orientation={column ? "horizontal" : "vertical"}
          data-split-gap={gap}
          style={{ flex: `0 0 ${DIVIDER}px`, cursor: column ? "row-resize" : "col-resize", touchAction: "none" }}
        />,
      );
    }
    out.push(
      <div
        key={`c${i}`}
        ref={(el) => {
          cells.current[i] = el;
        }}
        className="rl-wb-split-cell flex flex-col overflow-hidden min-w-0 min-h-0"
        inert={selected !== undefined && selected !== i}
        style={{ display: selected !== undefined && selected !== i ? "none" : undefined, flexGrow: selected === undefined ? shares[i] : 1, flexShrink: 1, flexBasis: 0, minWidth: selected === undefined && mins?.[i] ? `${mins[i]}px` : undefined }}
      >
        {child}
      </div>,
    );
  });
  cells.current.length = n;
  return <div className={`rl-wb-split flex-1 min-w-0 min-h-0 flex ${column ? "flex-col" : "flex-row"}`} data-split-arity={n}>{out}</div>;
}

/** `shares` with the pair at `gap`, `gap + 1` re-divided: `r` of their
 *  total to the first. */
function pairAt(shares: readonly number[], gap: number, r: number): number[] {
  const next = shares.slice();
  const total = next[gap] + next[gap + 1];
  next[gap] = r * total;
  next[gap + 1] = (1 - r) * total;
  return next;
}

function PaneFallback({ region, error, reset }: { region: string; error: Error; reset: () => void }) {
  return (
    <div className="rl-wb-pane-fallback" role="alert">
      <p>The {region} pane hit an error: {error.message}</p>
      <button type="button" onClick={reset}>Try again</button>
    </div>
  );
}

// The singleton slots live in `./singleton` (the pane modules read them on
// the boot path); re-exported for the stage's own readers.
export { Singleton, SingletonElsewhere, SingletonSlot } from "./singleton";

/** The focused visible pane of the active tab, for App's door/drafter rules. */
export function focusedPaneOf(set: TabSet | null | undefined): AnyPane | null {
  const tab = set ? activeTabOf(set) : null;
  return tab && set ? (set.panes[tab.focusedPaneId] ?? null) : null;
}
