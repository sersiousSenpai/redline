// SPDX-License-Identifier: Apache-2.0
import { isSplit, normalizeWeights, paneIdsOf, type LayoutNode, type TabSet, type WorkbenchState, type SessionKey } from "./model";

type Group = Extract<LayoutNode, { split: true }>;
export function groupOf(node: LayoutNode, paneId: string): Group | undefined {
  if (!isSplit(node) || !paneIdsOf(node).includes(paneId)) return undefined;
  return node.children.map(child => groupOf(child, paneId)).find(Boolean) ?? (node.session ? node : undefined);
}
export function revealSessionView(node: LayoutNode, paneId: string): LayoutNode {
  if (!isSplit(node)) return node;
  const children = node.children.map(child => revealSessionView(child, paneId));
  const selected = node.session && node.selected && paneIdsOf(node).includes(paneId) ? paneId : node.selected;
  return selected === node.selected && children.every((child, i) => child === node.children[i]) ? node : { ...node, selected, children };
}
export function mapSession(node: LayoutNode, session: string, selected?: string): LayoutNode {
  if (!isSplit(node)) return node;
  if (node.session === session) return { ...node, selected };
  return { ...node, children: node.children.map(child => mapSession(child, session, selected)) };
}
export function replaceWorkNode(node: LayoutNode, target: LayoutNode, replacement: LayoutNode): LayoutNode {
  if (node === target) return replacement;
  return isSplit(node) ? { ...node, children: node.children.map(child => replaceWorkNode(child, target, replacement)) } : node;
}
export function workLeaf(node: LayoutNode, id: string): LayoutNode | undefined {
  return isSplit(node) ? node.children.map(child => workLeaf(child, id)).find(Boolean) : node.pane === id ? node : undefined;
}
export function workHomeOf(ids: string[], set: TabSet): string {
  return ids.find(id => { const p = set.panes[id]; return p?.kind === "chat" && p.data.source === "companion"; })
    ?? ids.find(id => set.panes[id]?.kind === "drafter")
    ?? ids.find(id => set.panes[id]?.kind === "chat") ?? ids[0];
}
/** Repair references after pruning/extraction without converting ordinary splits. */
export function normalizeWorkTabs(set: TabSet): TabSet {
  let tabs = set.tabs;
  const repair = (node: LayoutNode): LayoutNode => {
    if (!isSplit(node)) return node;
    const children = node.children.map(repair);
    const ids = paneIdsOf(node);
    const session = node.session && !ids.includes(node.session) ? workHomeOf(ids, set) : node.session;
    const selected = node.selected && !ids.includes(node.selected) ? session ?? ids[0] : node.selected;
    return session === node.session && selected === node.selected && children.every((c, i) => c === node.children[i]) ? node : { ...node, children, session, selected };
  };
  for (const tab of Object.values(set.tabs)) {
    const root = repair(tab.root);
    const ids = paneIdsOf(root);
    const home = tab.home && !ids.includes(tab.home) ? workHomeOf(ids, set) : tab.home ?? (isSplit(root) ? root.session : undefined);
    if (root !== tab.root || home !== tab.home) tabs = { ...tabs, [tab.id]: { ...tab, root, home } };
  }
  return tabs === set.tabs ? set : { ...set, tabs };
}

/** Assemble automatic views, leaving independently arranged split branches intact. */
export function joinSessionViews(state: WorkbenchState): WorkbenchState {
  let sets = state.sets;
  for (const key of Object.keys(sets) as SessionKey[]) {
    let set = sets[key]!;
    for (const plan of Object.values(set.panes)) {
      if (plan.kind !== "plan") continue;
      for (const conversation of Object.values(set.panes).filter(p => p.kind === "chat" && p.data.sessionId === plan.data.sessionId)) {
        const pt = Object.values(set.tabs).find(t => paneIdsOf(t.root).includes(plan.id));
        const ct = Object.values(set.tabs).find(t => paneIdsOf(t.root).includes(conversation.id));
        if (!pt || !ct || pt.id === ct.id || pt.sessionDetached || ct.sessionDetached) continue;
        const pg = groupOf(pt.root, plan.id) ?? workLeaf(pt.root, plan.id)!;
        const cg = groupOf(ct.root, conversation.id) ?? workLeaf(ct.root, conversation.id)!;
        // Removing a whole tab must never discard its unrelated split branches.
        if (pg !== pt.root && cg !== ct.root) continue;
        const keep = pg !== pt.root ? pt : cg !== ct.root ? ct : conversation.kind === "chat" && conversation.data.source === "companion" ? ct : isSplit(pg) && pg.session ? pt : ct;
        const remove = keep === pt ? ct : pt;
        const target = keep === pt ? pg : cg;
        const ids = [...new Set([...paneIdsOf(pg), ...paneIdsOf(cg)])];
        const home = workHomeOf(ids, set);
        const selected = set.activeTabId === remove.id ? remove.focusedPaneId : keep.focusedPaneId;
        const group: LayoutNode = { split: true, direction: "row", children: ids.map(pane => ({ pane })), weights: normalizeWeights([], ids.length), session: home, selected: ids.includes(selected) ? selected : home };
        const root = replaceWorkNode(keep.root, target, group);
        const tabs = { ...set.tabs, [keep.id]: { ...keep, home: keep.home ?? home, root, focusedPaneId: set.activeTabId === remove.id ? selected : keep.focusedPaneId } };
        delete tabs[remove.id];
        set = { ...set, tabs, order: set.order.filter(id => id !== remove.id), activeTabId: set.activeTabId === remove.id ? keep.id : set.activeTabId, recent: set.recent?.filter(id => id !== remove.id) };
      }
    }
    set = normalizeWorkTabs(set);
    if (set !== sets[key]) sets = { ...sets, [key]: set };
  }
  return sets === state.sets ? state : { ...state, sets };
}

/** Focus changes reveal a hidden face, but preserve explicit side-by-side. */
export function revealFocusedViews(set: TabSet): TabSet {
  const tab = set.activeTabId && set.tabs[set.activeTabId];
  if (!tab) return set;
  const root = revealSessionView(tab.root, tab.focusedPaneId);
  return root === tab.root ? set : { ...set, tabs: { ...set.tabs, [tab.id]: { ...tab, root } } };
}
