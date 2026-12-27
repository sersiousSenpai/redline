// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
//
// Whether the side panel is open on the tab in front. It is kept per kind of
// tab (rail.ts), and each kind starts from the one setting they used to
// share, which is only read. Redline also holds it open on single tabs: the
// plan a chat just became, so the chat stays in view beside it, and what was
// opened from the panel itself, so the list you clicked doesn't close under
// you. A held one is that tab's until you fold it, and never saved.

import { useCallback, useRef, useState } from "react";

import { usePersistedState } from "../theme/usePersistedState";
import { planKey } from "./model";
import { RAIL_OPEN_KEY, frontKeys, parseRailOpen, railOpenIn, tabKindOf, type RailOpen } from "./rail";
import { useWorkbench, type WorkbenchStore } from "./store";

export function useRailOpen(store: WorkbenchStore) {
  const [before] = usePersistedState("redline.commentPane.collapsed", false);
  const [stored, setStored] = usePersistedState<RailOpen>(RAIL_OPEN_KEY, {});
  const [held, setHeld] = useState<readonly string[]>([]);
  const kind = useWorkbench(store, tabKindOf);
  const heldHere = useWorkbench(store, (state) => frontKeys(state).some((key) => held.includes(key)));
  // Every write is for the tab in front when it is made, which a dispatch may
  // have changed since the last render.
  const chosen = () => railOpenIn(tabKindOf(store.getState()), parseRailOpen(stored), !before);
  const now = useRef({ chosen, held });
  now.current = { chosen, held };

  const setCollapsed = useCallback((collapsed: boolean) => {
    const state = store.getState();
    const keys = frontKeys(state);
    if (keys.some((key) => now.current.held.includes(key))) {
      if (collapsed) setHeld((all) => all.filter((key) => !keys.includes(key)));
      if (!collapsed || !now.current.chosen()) return;
    }
    setStored((all) => ({ ...parseRailOpen(all), [tabKindOf(state)]: !collapsed }));
  }, [setStored, store]);
  const hold = useCallback((key: string) => setHeld((all) => (all.includes(key) ? all : [...all, key])), []);
  /** The plan a chat just became. */
  const holdPlan = useCallback((sessionId: string) => hold(planKey(sessionId)), [hold]);
  /** The tab in front, opened from the panel: held only where its kind would
   *  have closed it. */
  const holdTab = useCallback(() => {
    const [tabId] = frontKeys(store.getState());
    if (tabId && !now.current.chosen()) hold(tabId);
  }, [hold, store]);

  return { kind, collapsed: !heldHere && !railOpenIn(kind, parseRailOpen(stored), !before), setCollapsed, holdPlan, holdTab };
}
