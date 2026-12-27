// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian

// Every plan that opens in a tab or leaves one, and whether the reviewer or
// Redline did it, in the journal (`tab_opened`, `tab_closed`): plans must not
// open themselves, and if one ever does, this says what did it.
//
// Redline's own sites say so as they dispatch (`byRedline`). Anything else is
// the reviewer's when it follows their hand, or is a verb only they have.
// What is left is Redline's too, and recorded as unexplained: that row is the
// one to look for.

import { invoke } from "@tauri-apps/api/core";

import { openPlans } from "../workbench/openPlans";
import { redlineCause, type WorkbenchStore } from "../workbench/store";

export type By = "you" | "redline";

/** A change this soon after a click or a key is what it did. */
export const HAND_MS = 1_500;

/** The tab strip's and the native menu's verbs: the menu's shortcuts never
 *  reach the page as keys. */
const VERBS = new Set(["closeTab", "closePane", "closeWall", "reopenClosed", "selectTab", "selectAdjacentTab"]);

export function whoDidIt(why: string | null, action: string, sinceHand: number): { by: By; detail: string } {
  if (why) return { by: "redline", detail: `${action}: ${why}` };
  if (sinceHand <= HAND_MS || VERBS.has(action)) return { by: "you", detail: action };
  return { by: "redline", detail: `${action}: unexplained` };
}

export function watchPlanTabs(
  store: WorkbenchStore,
  on: { closed: (sessionId: string, by: By) => void },
  record = (sessionId: string, opened: boolean, by: By, detail: string) =>
    void invoke("record_tab_event", { sessionId, opened, by, detail }).catch(() => {}),
): () => void {
  let open = openPlans(store.getState());
  let hand = -Infinity;
  const touched = (e: Event) => {
    if (e.isTrusted) hand = Date.now();
  };
  const inputs = ["pointerdown", "pointerup", "keydown"] as const;
  for (const type of inputs) window.addEventListener(type, touched, true);
  const off = store.subscribe(() => {
    const now = openPlans(store.getState());
    if (now.size === open.size && [...now].every((id) => open.has(id))) return;
    const before = open;
    open = now;
    const { by, detail } = whoDidIt(redlineCause(), store.lastAction(), Date.now() - hand);
    for (const id of now) if (!before.has(id)) record(id, true, by, detail);
    for (const id of before) {
      if (now.has(id)) continue;
      record(id, false, by, detail);
      on.closed(id, by);
    }
  });
  return () => {
    off();
    for (const type of inputs) window.removeEventListener(type, touched, true);
  };
}
