// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
//! Which plans are open in a tab, as the reviewer would say it. A plan's own
//! set (`plan:<id>`) is filled quietly when the plan arrives, so a Plan tab
//! waiting in one nobody has been to is not an open plan; any other set's is.

import { sessionIdOf, type AnyPane, type SessionKey, type WorkbenchState } from "./model";

/** Every pane in a set the reviewer has been to, with its set. */
function visited(state: WorkbenchState): AnyPane[] {
  return (Object.keys(state.sets) as SessionKey[])
    .filter((key) => !sessionIdOf(key) || state.activeKey === key || state.mru.includes(key))
    .flatMap((key) => Object.values(state.sets[key]?.panes ?? {}));
}

export function openPlans(state: WorkbenchState): Set<string> {
  return new Set(visited(state).flatMap((pane) => (pane.kind === "plan" ? [pane.data.sessionId] : [])));
}

export const planIsOpen = (state: WorkbenchState, sessionId: string): boolean => openPlans(state).has(sessionId);

/** A terminal the reviewer still has up: a tile of a wall, or an Agent tab. */
export function terminalIsOpen(state: WorkbenchState, terminalId: string): boolean {
  return visited(state).some((pane) =>
    pane.kind === "terminals" ? pane.data.tiles.includes(terminalId) : pane.kind === "chat" && pane.data.source === "agent" && pane.data.terminalId === terminalId,
  );
}
