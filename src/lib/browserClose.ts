// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
//
// What closing a Browser tab takes with it. One set of pages serves every
// session (`browserOwner`), and the last Browser tab open anywhere takes them
// all: with no strip left to show a page, nothing could stop its sound. While
// another is open, a page stays when that one is where it belongs: its own
// session's, or Home's, which lists every page.

import { useCallback, useSyncExternalStore } from "react";

import { HOME_KEY, type WorkbenchState } from "../workbench/model";
import type { WorkbenchStore } from "../workbench/store";

/** Where the browser's panes are, a "set⇥pane" line each. A string, so the
 *  store's reader renders only when a pane opens, closes or moves. */
export function browserPanes(state: WorkbenchState): string {
  return Object.entries(state.sets)
    .flatMap(([key, set]) => Object.values(set?.panes ?? {}).filter((pane) => pane.kind === "browser").map((pane) => `${key}\t${pane.id}`))
    .sort()
    .join("\n");
}

/** `browserPanes`, live. Null without a workbench: nothing closes then. */
export function useBrowserPanes(workbench: WorkbenchStore | undefined): string | null {
  const read = () => (workbench ? browserPanes(workbench.getState()) : null);
  return useSyncExternalStore(useCallback((listener) => workbench?.subscribe(listener) ?? (() => {}), [workbench]), read, read);
}

/** The pages that go with a change in the panes, or null when no Browser tab
 *  closed: one that moved to another set (a launch becoming its plan's
 *  session) kept its pane, and a set with another one still shows its pages. */
export function pagesLeaving<T extends { owner?: string }>(tabs: readonly T[], before: string | null, after: string): readonly T[] | null {
  if (!after) return before === "" ? null : tabs;
  const parse = (panes: string) => panes.split("\n").filter(Boolean).map((line) => line.split("\t"));
  const left = parse(after), keys = new Set(left.map(([key]) => key)), ids = new Set(left.map(([, id]) => id));
  const closed = new Set(parse(before ?? "").filter(([key, id]) => !ids.has(id) && !keys.has(key)).map(([key]) => key));
  if (!closed.size) return null;
  return tabs.filter(({ owner = HOME_KEY }) => closed.has(owner) || !(keys.has(owner) || keys.has(HOME_KEY)));
}
