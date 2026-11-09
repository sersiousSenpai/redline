// SPDX-License-Identifier: Apache-2.0
import { Columns2 } from "lucide-react";
import { paneTitle, type AnyPane } from "./model";

export interface ViewChipsProps {
  panes: readonly AnyPane[];
  home?: string;
  selected?: string;
  focusedPaneId?: string;
  labels?: Readonly<Record<string, string>>;
  onSelect: (paneId: string) => void;
  onCollapse?: () => void;
  onToggleSplit?: () => void;
}
/** Imported only by lazy workbench/pane chunks. Shared by the stage and
 * conversation toolbars; the caller supplies live status labels and routing. */
export function ViewChips({ panes, home, selected, labels, onSelect, onCollapse, onToggleSplit }: ViewChipsProps) {
  const labelOf = (pane: AnyPane) => labels?.[pane.id] ?? (pane.kind === "chat" ? pane.data.source === "agent" ? "Agent" : "Chat" : paneTitle(pane));
  const splitLabel = panes.map(labelOf).join(" + ");
  return <div className="rl-session-view-tabs" role="toolbar" aria-label="Work views">
    {panes.map(pane => {
      const agent = pane.kind === "chat" && pane.data.source === "agent";
      const label = labelOf(pane);
      return <button key={pane.id} type="button" title={label} data-tour={agent ? "agent-tab" : undefined} aria-pressed={selected === pane.id} onClick={() => onSelect(pane.id)}>{label}</button>;
    })}
    {home && selected && selected !== home && onCollapse && <button type="button" onClick={onCollapse} title="Return to the home conversation">Collapse</button>}
    {onToggleSplit && <button type="button" aria-pressed={!selected} onClick={onToggleSplit} title={selected ? `Show ${splitLabel} side by side` : "Return to a single view"}><Columns2 size={14} aria-hidden />{selected ? `Side by side: ${splitLabel}` : "Single view"}</button>}
  </div>;
}
export default ViewChips;
