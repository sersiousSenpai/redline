// SPDX-License-Identifier: Apache-2.0
// Launch mutations stay with the lazy reducer, outside the boot parser.
import { normalizeWeights, paneIdsOf, type LayoutNode, type PaneInit, type SessionKey, type WorkbenchState } from "./model";
import { groupOf, workHomeOf, workLeaf, replaceWorkNode } from "./sessionLayout";

/** Launch in the originating tab. A second launch parks the previous work
 * in its own tab, retaining every artifact, then starts a fresh view group. */
export function attachWorkView(state: WorkbenchState, action: { sourcePaneId: string; pane: PaneInit; paneId?: string; activate?: boolean; focusTab?: boolean; key?: SessionKey }, newId: (prefix: string) => string): WorkbenchState {
  const key = action.key ?? state.activeKey;
  const set = state.sets[key];
  const tab = set && Object.values(set.tabs).find(t => paneIdsOf(t.root).includes(action.sourcePaneId));
  if (!set || !tab) return state;
  const source = set.panes[action.sourcePaneId];
  if (!source) return state;
  const id = action.paneId ?? newId("pane");
  if (set.panes[id]) return state;
  const previous = groupOf(tab.root, source.id);
  const target = previous ?? workLeaf(tab.root, source.id)!;
  const tabs = { ...set.tabs };
  const order = [...set.order];
  const incomingAgent = action.pane.kind === "chat" && action.pane.data.source === "agent";
  const previousIds = previous ? paneIdsOf(previous) : [source.id];
  // Chat → Draft → Agent is one piece of work. Only a fresh Agent launch
  // separates an earlier session; its source artifacts stay with the home.
  const older = incomingAgent ? previousIds.filter(p => {
    const pane = set.panes[p];
    return p !== source.id && (pane?.kind === "plan" || (pane?.kind === "chat" && pane.data.source === "agent"));
  }) : [];
  if (older.length) {
    const oldId = newId("tab");
    const home = workHomeOf(older, set);
    const root: LayoutNode = older.length === 1 ? { pane: older[0] } : { split: true, direction: "row", children: older.map(pane => ({ pane })), weights: normalizeWeights([], older.length), session: home, selected: older.includes(tab.focusedPaneId) ? tab.focusedPaneId : home };
    tabs[oldId] = { id: oldId, root, home, focusedPaneId: older.includes(tab.focusedPaneId) ? tab.focusedPaneId : home };
    order.splice(order.indexOf(tab.id) + 1, 0, oldId);
  }
  const kept = previousIds.filter(p => !older.includes(p));
  const home = previous?.session && kept.includes(previous.session) ? previous.session : workHomeOf(kept, set);
  const selected = action.activate ? id : kept.includes(tab.focusedPaneId) ? tab.focusedPaneId : home;
  const ids = [...kept, id];
  const group: LayoutNode = { split: true, direction: "row", children: ids.map(pane => ({ pane })), weights: normalizeWeights([], ids.length), session: home, selected };
  tabs[tab.id] = { ...tab, root: replaceWorkNode(tab.root, target, group), home: tab.home && kept.includes(tab.home) ? tab.home : home, focusedPaneId: selected, zoomed: undefined, autoZoomed: undefined };
  const panes = { ...set.panes, [id]: { ...action.pane, id } };
  // A new Agent's eventual plan belongs to every origin conversation in
  // this group, even when the immediate launch source was its draft.
  if (incomingAgent) for (const originId of kept) {
    const origin = panes[originId];
    if (origin.kind === "chat" && origin.data.source === "companion") panes[originId] = { ...origin, data: { ...origin.data, sessionId: action.pane.kind === "chat" ? action.pane.data.sessionId ?? undefined : undefined } };
  }
  return { ...state, sets: { ...state.sets, [key]: { ...set, tabs, order, panes, activeTabId: action.focusTab === false ? set.activeTabId : tab.id } } };

}
