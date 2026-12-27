// SPDX-License-Identifier: Apache-2.0
import { isSplit, normalizeWeights, paneIdsOf, type LayoutNode, type SessionKey, type Tab, type WorkbenchState } from "./model";

/** The tab that takes the place of one leaving `index` of the strip: its
 *  right neighbour, else its left. `order` may still hold the leaver when
 *  `tabs` already says it is docked: the drawer's tabs are not in the strip. */
export function neighbourTab(order: readonly string[], tabs: Readonly<Record<string, Tab>>, index: number): string | null {
  const shown = (id: string) => !!tabs[id] && !tabs[id].docked;
  return order.slice(index).find(shown) ?? order.slice(0, index).reverse().find(shown) ?? null;
}

export type PaneDropEdge = "left" | "right" | "top" | "bottom" | "center";
function replace(node: LayoutNode, id: string, value: LayoutNode): LayoutNode {
  if (!isSplit(node)) return node.pane === id ? value : node;
  const selected = node.selected === id && !isSplit(value) ? value.pane : node.selected;
  return { ...node, selected, children: node.children.map(child => replace(child, id, value)) };
}
function remove(node: LayoutNode, id: string): LayoutNode | null {
  if (!isSplit(node)) return node.pane === id ? null : node;
  const kept = node.children.map((child, i) => ({ node: remove(child, id), weight: node.weights[i] })).filter(item => item.node !== null);
  if (!kept.length) return null;
  if (kept.length === 1) return kept[0].node;
  const children = kept.map(item => item.node!);
  return { ...node, children, weights: normalizeWeights(kept.map(item => item.weight), kept.length), selected: node.selected === id ? paneIdsOf(children[0])[0] : node.selected };
}

/** Move an existing view, never a process. Center drops swap the two views;
 * edge drops remove the source then split the target, including across sets. */
export function placePane(state: WorkbenchState, paneId: string, targetId: string, edge: PaneDropEdge): WorkbenchState {
  if (paneId === targetId) return state;
  const keys = Object.keys(state.sets) as SessionKey[];
  const fromKey = keys.find(key => state.sets[key]?.panes[paneId]);
  const toKey = keys.find(key => state.sets[key]?.panes[targetId]);
  if (!fromKey || !toKey) return state;
  const source = state.sets[fromKey]!, target = state.sets[toKey]!;
  const from = Object.values(source.tabs).find(tab => paneIdsOf(tab.root).includes(paneId));
  const to = Object.values(target.tabs).find(tab => paneIdsOf(tab.root).includes(targetId));
  if (!from || !to || to.docked) return state;
  const sets = { ...state.sets };
  // Clone once per owning set; swaps within a single tab update the same map.
  for (const key of new Set([fromKey, toKey])) {
    const set = sets[key]!; sets[key] = { ...set, tabs: { ...set.tabs }, panes: { ...set.panes }, order: [...set.order] };
  }
  const src = sets[fromKey]!, dst = sets[toKey]!;
  if (edge === "center") {
    if (fromKey === toKey && from.id === to.id) {
      const swap = (node: LayoutNode): LayoutNode => isSplit(node) ? { ...node, selected: node.selected === paneId ? targetId : node.selected === targetId ? paneId : node.selected, children: node.children.map(swap) } : { pane: node.pane === paneId ? targetId : node.pane === targetId ? paneId : node.pane };
      src.tabs[from.id] = { ...from, root: swap(from.root), focusedPaneId: paneId, zoomed: undefined };
    } else {
      src.tabs[from.id] = { ...from, root: replace(from.root, paneId, { pane: targetId }), focusedPaneId: targetId, docked: from.docked && target.panes[targetId].kind === "terminals", zoomed: undefined };
      dst.tabs[to.id] = { ...to, root: replace(to.root, targetId, { pane: paneId }), focusedPaneId: paneId, zoomed: undefined };
    }
    if (fromKey !== toKey) { delete src.panes[paneId]; delete dst.panes[targetId]; src.panes[targetId] = target.panes[targetId]; dst.panes[paneId] = source.panes[paneId]; }
  } else {
    const remaining = remove(from.root, paneId);
    if (remaining) src.tabs[from.id] = { ...from, root: remaining, focusedPaneId: paneIdsOf(remaining)[0], zoomed: undefined };
    else { delete src.tabs[from.id]; src.order = src.order.filter(id => id !== from.id); }
    const current = dst.tabs[to.id];
    if (!current) return state;
    const first = edge === "left" || edge === "top";
    const pair: LayoutNode = { split: true, direction: edge === "left" || edge === "right" ? "row" : "column", children: first ? [{pane:paneId}, {pane:targetId}] : [{pane:targetId}, {pane:paneId}], weights: [.5,.5] };
    dst.tabs[to.id] = { ...current, root: replace(current.root, targetId, pair), focusedPaneId: paneId, zoomed: undefined, autoZoomed: undefined };
    if (fromKey !== toKey) { delete src.panes[paneId]; dst.panes[paneId] = source.panes[paneId]; }
  }
  if (!src.activeTabId || !src.tabs[src.activeTabId]) src.activeTabId = neighbourTab(src.order, src.tabs, source.order.indexOf(from.id));
  dst.activeTabId = to.id;
  return { ...state, sets, activeKey: toKey };
}
