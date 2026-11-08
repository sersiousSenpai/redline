// SPDX-License-Identifier: Apache-2.0
import { isSplit, paneIdsOf, type LayoutNode, type TabSet, type WorkbenchState, type SessionKey } from "./model";

export function revealSessionView(node: LayoutNode, paneId: string): LayoutNode {
  if (!isSplit(node)) return node;
  if (node.session && node.selected && paneIdsOf(node).includes(paneId)) return node.selected === paneId ? node : { ...node, selected: paneId };
  const children = node.children.map(child => revealSessionView(child, paneId));
  return children.every((child, i) => child === node.children[i]) ? node : { ...node, children };
}

export function mapSession(node: LayoutNode, session: string, selected?: string): LayoutNode {
  if (!isSplit(node)) return node;
  if (node.session === session) return { ...node, selected };
  return { ...node, children: node.children.map(child => mapSession(child, session, selected)) };
}

function replaceLeaf(node: LayoutNode, id: string, replacement: LayoutNode): LayoutNode {
  return isSplit(node) ? { ...node, children: node.children.map(child => replaceLeaf(child, id, replacement)) } : node.pane === id ? replacement : node;
}

/** Combine only automatically separate views. Explicit side-by-side layouts
 * already containing both views are left alone. The conversation tab's id
 * survives plan arrival, preserving the user's place in the strip. */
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
      // Never dismantle two user-arranged layouts just because their sessions match.
      if (isSplit(pt.root) && !pt.root.session && isSplit(ct.root)) continue;
      const keep = isSplit(pt.root) && !pt.root.session ? pt : ct;
      const remove = keep === pt ? ct : pt;
      const selected = set.activeTabId === pt.id ? plan.id : conversation.id;
      const group: LayoutNode = { split: true, direction: "row", children: isSplit(pt.root) && pt.root.session ? [...pt.root.children, { pane: conversation.id }] : [{ pane: plan.id }, { pane: conversation.id }], weights: isSplit(pt.root) && pt.root.session ? [...pt.root.weights, .4] : [.6, .4], session: conversation.id, selected };
      const root = replaceLeaf(keep.root, keep === pt ? plan.id : conversation.id, group);
      const tabs = { ...set.tabs, [keep.id]: { ...keep, root, focusedPaneId: set.activeTabId === remove.id ? selected : keep.focusedPaneId } };
      delete tabs[remove.id];
      set = { ...set, tabs, order: set.order.filter(id => id !== remove.id), activeTabId: set.activeTabId === remove.id ? keep.id : set.activeTabId, recent: set.recent?.filter(id => id !== remove.id) };
      }
    }
    if (set !== sets[key]) sets = { ...sets, [key]: set };
  }
  return sets === state.sets ? state : { ...state, sets };
}

/** Selection through a sidebar, palette, or restore opens the correct face. */
export function revealFocusedViews(set: TabSet): TabSet {
  const tab = set.activeTabId && set.tabs[set.activeTabId];
  if (!tab) return set;
  const root = revealSessionView(tab.root, tab.focusedPaneId);
  return root === tab.root ? set : { ...set, tabs: { ...set.tabs, [tab.id]: { ...tab, root } } };
}
