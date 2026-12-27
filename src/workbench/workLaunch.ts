// SPDX-License-Identifier: Apache-2.0
import { activeTabOf, paneIdsOf, type AnyPane, type PaneInit, type SessionKey, type WorkbenchState } from "./model";
import type { WorkbenchAction } from "./reducer";

export interface WorkLaunchOrigin { key: SessionKey; tabId: string | null; source?: AnyPane; chat: boolean }
/** Capture before probing or spawning: completion must not target a newer tab. */
export function captureWorkLaunchOrigin(state: WorkbenchState, req: { chatId?: string | null; draftId: string | null }): WorkLaunchOrigin {
  const key = state.activeKey, set = state.sets[key], tab = set && activeTabOf(set);
  const focused = tab && set?.panes[tab.focusedPaneId];
  const source = Object.values(set?.panes ?? {}).find(p => req.chatId
    ? p.kind === "chat" && p.data.source === "companion" && p.data.companionId === req.chatId
    : req.draftId ? p.kind === "drafter" && p.data.draftId === req.draftId : false)
    ?? (req.draftId && focused?.kind === "drafter" && !focused.data.draftId ? focused : undefined)
    ?? (!req.chatId && !req.draftId && focused?.kind === "door" && tab && paneIdsOf(tab.root).length === 1 ? focused : undefined);
  const owner = source && Object.values(set!.tabs).find(t => paneIdsOf(t.root).includes(source.id));
  return { key, tabId: owner?.id ?? tab?.id ?? null, source, chat: !!req.chatId };
}

/** Whether the user is still where a plan was launched when it arrives: on
 * the tab it was launched from, or looking at its agent. A plan nobody
 * launched here (a `claude` typed into a terminal) is theirs to see only
 * while that terminal is on screen. */
export function stillAtLaunch(state: WorkbenchState, launch: { origin?: WorkLaunchOrigin | null; launchId?: string | null; terminalId?: string | null }): boolean {
  const { origin, launchId, terminalId } = launch, set = state.sets[state.activeKey], tab = set && activeTabOf(set);
  if (launchId && state.activeKey === `launch:${launchId}`) return true;
  if (origin && origin.key === state.activeKey && origin.tabId === (tab?.id ?? null)) return true;
  if (!terminalId || !set) return false;
  const watched = [...(tab ? paneIdsOf(tab.root) : []), ...(state.drawer?.open && state.drawer.paneId ? [state.drawer.paneId] : [])];
  return watched.some(id => {
    const pane = set.panes[id];
    return pane?.kind === "terminals" ? pane.data.tiles.includes(terminalId) : pane?.kind === "chat" && pane.data.source === "agent" && pane.data.terminalId === terminalId;
  });
}

/** A closed/replaced source gets a quiet tab in its original workspace;
 * it never changes the identity of a different draft or resurrects a set. */
export function launchedWorkAction(state: WorkbenchState, origin: WorkLaunchOrigin, agent: PaneInit): WorkbenchAction | null {
  const set = state.sets[origin.key];
  if (!set) return null;
  const foreground = state.activeKey === origin.key && set.activeTabId === origin.tabId;
  const source = origin.source, current = source && set.panes[source.id];
  const same = current?.kind === source?.kind && JSON.stringify(current?.data) === JSON.stringify(source?.data);
  if (source && same) {
    if (source.kind === "door") return { type: "replacePane", key: origin.key, paneId: source.id, pane: agent };
    return { type: "attachWorkView", key: origin.key, sourcePaneId: source.id, pane: agent, activate: foreground && !origin.chat, focusTab: foreground };
  }
  return { type: "openTab", key: origin.key, pane: agent, activate: foreground && !source };
}

/** Minted drafts belong to the initiating artifact, even if another draft
 * took focus while the database write was pending. */
export function mintedDraftAction(state: WorkbenchState, origin: WorkLaunchOrigin, draftId: string, attach: boolean): { action: WorkbenchAction | null; foreground: boolean } {
  const set = state.sets[origin.key];
  if (!set) return { action: null, foreground: false };
  const foreground = state.activeKey === origin.key && set.activeTabId === origin.tabId;
  const pane: PaneInit = { kind: "drafter", data: { draftId } };
  const source = origin.source, current = source && set.panes[source.id];
  const same = source && current?.kind === source.kind && JSON.stringify(current.data) === JSON.stringify(source.data);
  if (same && attach) return { foreground, action: { type: "attachWorkView", key: origin.key, sourcePaneId: source.id, pane, activate: foreground, focusTab: foreground } };
  if (same && source.kind === "drafter") return { foreground, action: { type: "replacePane", key: origin.key, paneId: source.id, pane } };
  // A source replaced/closed during minting must not redirect the new draft.
  return { foreground: false, action: { type: "openTab", key: origin.key, pane, activate: false } };
}
