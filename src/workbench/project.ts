// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
//
// Which repo is this tab? One answer, read off the tab itself: the plan's,
// the chat's, the page's, the folder a terminal is in, what Home's chip says.
// Never the tab you were on before, and never a folder kept somewhere out of
// sight. Files, Changes, ⌘P, new terminals and the chats all ask here, so
// what one of them acts on is what the others show. Pure: App hands in what
// each thing keeps for itself (`ProjectSources`).

import { launchIdOf, paneIdsOf, sessionIdOf, type AnyPane, type SessionKey, type Tab, type TabSet, type WorkbenchState } from "./model";

/** A repo something keeps for itself. `{ path: null }` is its own "No repo";
 *  null or undefined is nothing saved, so whoever owns it is asked instead. */
export type SavedProject = { path: string | null } | null | undefined;

/** The page in front, as its repo is worked out. */
export interface PageProject {
  /** The repo saved on the page's own chat. */
  saved?: SavedProject;
  /** The session the page was opened in (`lib/browserOwner`), if any. */
  owner?: string | null;
}

/** What each thing keeps, by id. Undefined = nothing is known of it. */
export interface ProjectSources {
  /** A plan session's repo. */
  session: (sessionId: string) => string | null | undefined;
  /** The repo a launch went into, while its plan has not arrived. */
  launch: (launchId: string) => string | null | undefined;
  /** The repo a terminal is in now; undefined in the home folder. */
  terminal: (ptyId: string) => string | null | undefined;
  /** A chat's saved repo; null is "No repo". */
  chat: (companionId: string) => string | null | undefined;
  /** A draft's repo; null is "Home". */
  draft: (draftId: string) => string | null | undefined;
  page: PageProject | null;
  /** The repo the Review pane has open. */
  review: string | null;
  /** The repo the chip of the door in front names, guess included. */
  home: string | null;
  /** The repos plans and chats are in, for a file's. */
  known: readonly string[];
  /** Folders seen or picked, asked where none of those holds the file: one of
   *  them can be a folder inside a repo. */
  folders?: readonly string[];
}

const trim = (path: string) => path.replace(/\/+$/, "") || "/";

/** What a repo is called on screen. */
export const repoName = (path: string) => trim(path).split("/").pop() || path;

/** The known repo `path` is inside: the deepest, so a repo kept within
 *  another folder of yours is still itself. */
export function knownProjectOf(path: string, known: readonly string[]): string | undefined {
  let best: string | undefined;
  for (const repo of known) {
    const root = trim(repo);
    if ((path === root || path.startsWith(`${root}/`)) && root.length > (best?.length ?? 0)) best = root;
  }
  return best;
}

/** The repo of the session behind a set's or a page owner's key. */
export function projectOfKey(key: string | null | undefined, from: ProjectSources): string | null | undefined {
  if (!key) return undefined;
  const session = sessionIdOf(key as SessionKey);
  if (session) return from.session(session);
  const launch = launchIdOf(key as SessionKey);
  return launch ? from.launch(launch) : undefined;
}

/** A page's repo: the one its own chat saved, else its session's. */
export function projectOfPage(page: PageProject | null | undefined, from: ProjectSources): string | null | undefined {
  return page?.saved ? page.saved.path : projectOfKey(page?.owner, from);
}

/** One pane's repo. Null is "No repo", said by the pane itself; undefined is
 *  a pane that keeps none (Memory, Localhost, a page no session opened). */
export function projectOfPane(pane: AnyPane, from: ProjectSources): string | null | undefined {
  switch (pane.kind) {
    case "plan":
      return from.session(pane.data.sessionId);
    case "chat":
      if (pane.data.source === "companion") return from.chat(pane.data.companionId);
      return (pane.data.sessionId ? from.session(pane.data.sessionId) : undefined) ?? from.terminal(pane.data.terminalId);
    case "browser":
      return projectOfPage(from.page, from);
    case "drafter":
      return from.draft(pane.data.draftId);
    case "review":
      return from.review;
    case "door":
      return pane.data.project ? pane.data.project.path : from.home;
    case "terminals": {
      const focused = pane.data.tiles[pane.data.focus] ?? pane.data.tiles[0];
      return focused ? from.terminal(focused) : undefined;
    }
    case "file":
      return knownProjectOf(pane.data.path, from.known) ?? knownProjectOf(pane.data.path, from.folders ?? []);
    default:
      return undefined;
  }
}

/** Which repo is this tab? The focused pane's own; when it keeps none, the
 *  pane beside it in the same tab; then the session whose set the tab is in.
 *  Null is "No repo". */
export function projectOfTab(set: TabSet, tab: Tab, key: SessionKey, from: ProjectSources): string | null {
  for (const id of [tab.focusedPaneId, ...paneIdsOf(tab.root)]) {
    const pane = set.panes[id];
    const own = pane && projectOfPane(pane, from);
    if (own !== undefined) return own;
  }
  return projectOfKey(key, from) ?? null;
}

/** The tab in front's repo. */
export function activeProject(state: WorkbenchState, from: ProjectSources): string | null {
  const set = state.sets[state.activeKey];
  const tab = set?.activeTabId ? set.tabs[set.activeTabId] : undefined;
  return set && tab ? projectOfTab(set, tab, state.activeKey, from) : projectOfKey(state.activeKey, from) ?? null;
}
