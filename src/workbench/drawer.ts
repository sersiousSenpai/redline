// SPDX-License-Identifier: Apache-2.0
import { activeSessionOf, isSplit, paneIdsOf, planKey, type Pane, type SessionKey, type WorkbenchState } from "./model";

export function drawerScope(state: WorkbenchState): SessionKey {
  const session = activeSessionOf(state);
  return session ? planKey(session) : state.activeKey;
}
export function drawerWalls(state: WorkbenchState): { key: SessionKey; pane: Pane<"terminals"> }[] {
  return (Object.keys(state.sets) as SessionKey[]).flatMap(key => {
    const set = state.sets[key]!;
    return set.order.flatMap(id => {
      const tab = set.tabs[id];
      return tab?.docked ? paneIdsOf(tab.root).flatMap(pid => {
        const pane = set.panes[pid];
        return pane?.kind === "terminals" ? [{ key, pane }] : [];
      }) : [];
    });
  });
}
export function selectedDrawerWall(state: WorkbenchState): Pane<"terminals"> | null {
  const scope = drawerScope(state);
  const walls = drawerWalls(state);
  return (state.drawer?.scope === scope ? walls.find(w => w.pane.id === state.drawer?.paneId)?.pane : null)
    ?? walls.find(w => w.key === scope)?.pane ?? null;
}

/** Legacy standalone walls become drawers. Explicitly extracted tabs have
 * docked=false, distinguishing them from automatic terminal tabs. */
export function dockAutomaticWalls(state: WorkbenchState): WorkbenchState {
  let sets = state.sets;
  for (const key of Object.keys(sets) as SessionKey[]) {
    const set = sets[key]!;
    let tabs = set.tabs;
    for (const tab of Object.values(tabs)) {
      if (tab.docked !== undefined || isSplit(tab.root) || set.panes[tab.root.pane]?.kind !== "terminals") continue;
      tabs = { ...tabs, [tab.id]: { ...tab, docked: true } };
    }
    const activeTabId = set.activeTabId && !tabs[set.activeTabId]?.docked ? set.activeTabId : set.order.find(id => !tabs[id]?.docked) ?? null;
    if (tabs !== set.tabs || activeTabId !== set.activeTabId) sets = { ...sets, [key]: { ...set, tabs, activeTabId } };
  }
  return sets === state.sets ? state : { ...state, sets };
}
