// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian

// The browser chat's conversation SCOPE, as data and one reducer.
//
// One chat is current and follows the user from tab to tab; a tab the user
// chose to keep one on shows that instead. Which chat is on screen, which page
// a turn targets, and how every gesture moves those two are decided here and
// nowhere else. BrowserPane holds a `ChatWorld`, dispatches a `ChatEvent` from
// each handler, and renders `resolveConversation(world)`. Nothing else derives
// a chat's id: not the dock descriptor, not the selection seed, not the
// mission pin.
//
// Every event goes through `normalize`, so the scope rules hold by
// construction rather than by an effect that runs after a render:
//   - the anchored and active tabs exist (BC-5),
//   - the workspace on screen has a current chat (BC-9).
//
// Rule ids (BC-n) are catalogued in invariants.ts.

/** "regular" | <missionId> | "mosaic:<id>" — BrowserPane's `workspaceKey`. */
export type WorkspaceKey = string;
export type WorkspaceKind = "regular" | "mission" | "mosaic";
export const MOSAIC_PREFIX = "mosaic:";

export function workspaceKind(key: WorkspaceKey): WorkspaceKind {
  if (key === "regular") return "regular";
  return key.startsWith(MOSAIC_PREFIX) ? "mosaic" : "mission";
}

/** The slice of a browser tab the chat cares about. BrowserPane's own tab
 *  record is a superset, so its tab list passes straight in. */
export interface ChatTab {
  /** Registry id (`t-…`); the native webview label is `browser-${id}`. */
  id: string;
  /** Durable key of the tab. A chat opened in a fresh tab takes it as its own
   *  id, and every message keeps the one it was about (BC-1). */
  browseId: string;
  title: string;
  url: string;
}

export interface ChatWorld {
  workspace: WorkspaceKey;
  /** In strip order: index + 1 is the tab NUMBER the user and agent share. */
  tabs: readonly ChatTab[];
  /** The tab on screen — always the page a turn targets. */
  activeId: string;
  /** The tab whose conversation is anchored. Equals `activeId` except after
   *  an agent opened a tab on the conversation's behalf (BC-5). */
  discussionId: string;
  /** Each workspace's current chat, the one that follows the user (BC-2,
   *  BC-4). Persisted. */
  current: Readonly<Record<WorkspaceKey, string | undefined>>;
  /** The chats kept on a tab, by the tab's browseId (BC-3). Persisted, a
   *  closed tab's too: reopening it brings its chat back. */
  kept: Readonly<Record<string, string>>;
}

export type ChatEvent =
  /** A tab click, a tile focus, a keyboard next/previous tab. */
  | { type: "user-select-tab"; tabId: string }
  /** `POST /v1/browser/focus`: the agent switches the user INTO a tab. */
  | { type: "agent-focus-tab"; tabId: string }
  /** "+", ⌘T, a link the user opens in a new tab. */
  | { type: "user-open-tab"; tab: ChatTab }
  /** `POST /v1/browser/open`, `browse-open-tab`, a page's window.open. */
  | { type: "agent-open-tab"; tab: ChatTab }
  /** A cited source the user clicks in a reply: an open tab is selected, a
   *  new page opens beside the conversation without moving it. */
  | { type: "open-source"; tab: ChatTab; existing: boolean }
  /** The element picker attached an element from this tab. */
  | { type: "inspect"; tabId: string }
  | { type: "close-tab"; tabId: string }
  | { type: "reorder-tabs"; order: readonly string[] }
  /** "New chat": takes the place of the one on screen, which stays in the
   *  Chats list (BC-42). */
  | { type: "new-chat" }
  /** A row of the Chats list. */
  | { type: "open-chat"; browseId: string }
  /** "Keep on this tab", and its undo: that chat follows the user again. */
  | { type: "toggle-kept" }
  /** Plan Search and Agent Websearch: always a FRESH tab and a new chat, which
   *  then follows (BC-6). */
  | { type: "plan-search-opened"; tab: ChatTab }
  /** `redline-open-conversation` and "View result →": the exact chat a link or
   *  a plan names (BC-7). */
  | { type: "open-conversation"; browseId: string }
  | { type: "workspace-swapped"; workspace: WorkspaceKey; tabs: readonly ChatTab[]; activeId: string }
  /** Starting a mission from regular browsing carries the tabs AND the
   *  current chat (BC-4). */
  | { type: "mission-started-from-regular"; missionId: string }
  /** The missions or mosaics that exist, from a fresh read of their list
   *  (null: a kind this read says nothing about): a deleted one's current
   *  chat is forgotten. */
  | { type: "workspaces-listed"; missions: readonly WorkspaceKey[] | null; mosaics: readonly WorkspaceKey[] | null };

export interface ResolvedConversation {
  kind: "current" | "kept";
  /** The chat on screen, which sends go to. */
  browseId: string;
  /** The page a turn grounds on and acts on: always the tab on screen (BC-12). */
  targetLabel: string;
  /** That tab's own key, which the turn's rows keep (BC-24). */
  targetBrowseId: string;
  targetTitle: string;
  targetUrl: string;
  /** 1-based strip position of the target, which is what the user calls it (BC-1). */
  targetNumber: number;
  scope: "pinned-page" | "following-tabs";
  /** Only for a kept chat whose agent opened a tab: the title of the tab it is
   *  kept on. The current chat is simply on the tab in front. */
  anchoredFrom: string | null;
}

const tabById = (w: ChatWorld, id: string) => w.tabs.find((t) => t.id === id);
/** An open event for a page that is already open brings it forward instead
 *  of listing it twice: the pane opens an address once, by URL. */
const withTab = (w: ChatWorld, tab: ChatTab) => (tabById(w, tab.id) ? w.tabs : [...w.tabs, tab]);
/** A full switch: page AND conversation (BC-5). */
const at = (w: ChatWorld, tabId: string): ChatWorld => (tabById(w, tabId) ? { ...w, activeId: tabId, discussionId: tabId } : w);
const follow = (w: ChatWorld, chat: string): ChatWorld => ({ ...w, current: { ...w.current, [w.workspace]: chat } });
const without = (kept: ChatWorld["kept"], drop: (tab: string, chat: string) => boolean) =>
  Object.fromEntries(Object.entries(kept).filter(([tab, chat]) => !drop(tab, chat)));

function anchoredTab(w: ChatWorld): ChatTab | undefined {
  return tabById(w, w.discussionId) ?? tabById(w, w.activeId) ?? w.tabs[0];
}

export function resolveConversation(w: ChatWorld): ResolvedConversation | null {
  const discussion = anchoredTab(w);
  const active = tabById(w, w.activeId) ?? discussion;
  if (!discussion || !active) return null;
  const kept = w.kept[discussion.browseId];
  const chat = kept ?? w.current[w.workspace];
  // Unreachable after `normalize`: a hand-built world with no current chat
  // resolves to nothing rather than to a guess.
  if (!chat) return null;
  return {
    kind: kept ? "kept" : "current",
    browseId: chat,
    targetLabel: `browser-${active.id}`,
    targetBrowseId: active.browseId,
    targetTitle: active.title,
    targetUrl: active.url,
    targetNumber: w.tabs.indexOf(active) + 1,
    scope: kept ? "pinned-page" : "following-tabs",
    anchoredFrom: kept && discussion.id !== active.id ? discussion.title : null,
  };
}

/** The line under the header that says which page the chat is about. Always
 *  there: the chat goes where the user goes, so it says where that is. */
export function contextLine(c: ResolvedConversation): string[] {
  const parts = [`On tab ${c.targetNumber} — ${c.targetTitle}`];
  if (c.anchoredFrom) parts.push(`Kept on ${c.anchoredFrom}`);
  return parts;
}

/** What the dock advertises for the page conversation: the RESOLVED chat and
 *  the page it is about, whether or not the column is open (BC-10). */
export function dockDescriptor(w: ChatWorld): { browseId: string; title: string } | null {
  const c = resolveConversation(w);
  return c ? { browseId: c.browseId, title: c.targetTitle } : null;
}

/** The chats another workspace is on. They stay its own: opening one here
 *  would have two places move the same conversation. */
export function chatsElsewhere(w: ChatWorld, workspace: WorkspaceKey = w.workspace): string[] {
  return Object.entries(w.current).flatMap(([key, chat]) => (key !== workspace && chat ? [chat] : []));
}

/** The other workspace that is on `chat`, where it is opened (BC-7). */
export const chatHome = (w: ChatWorld, chat: string): WorkspaceKey | undefined =>
  Object.keys(w.current).find((key) => key !== w.workspace && w.current[key] === chat);

/** Every chat a workspace is on or a tab keeps. */
const inUse = (w: ChatWorld) => [...Object.values(w.current), ...Object.values(w.kept)];
/** The chats `w` was on that `next` is on nowhere. */
export const letGo = (w: ChatWorld, next: ChatWorld): string[] =>
  inUse(w).filter((chat): chat is string => !!chat && !inUse(next).includes(chat));

/** The page chats a deleted mission takes with it, beside its tabs' own (which
 *  the backend knows): the one it was on and any kept on its tabs. `inUse` go
 *  on elsewhere and stay. */
export function missionChats(w: ChatWorld, missionId: WorkspaceKey, tabs: readonly { browseId?: string | null }[]): { chats: string[]; inUse: string[] } {
  const own = new Set(tabs.map((t) => t.browseId));
  const kept = Object.entries(w.kept);
  return {
    chats: [w.current[missionId], ...kept.flatMap(([tab, chat]) => (own.has(tab) ? [chat] : []))].filter((chat): chat is string => !!chat),
    inUse: [...chatsElsewhere(w, missionId), ...kept.flatMap(([tab, chat]) => (own.has(tab) ? [] : [chat]))],
  };
}

/** The laws every world satisfies after any event. */
export function normalize(w: ChatWorld, mint: () => string): ChatWorld {
  if (!w.tabs.length) return w;
  let next = w;
  if (!tabById(next, next.activeId)) next = { ...next, activeId: next.tabs[0].id };
  if (!tabById(next, next.discussionId)) next = { ...next, discussionId: next.activeId };
  if (!next.current[next.workspace]) {
    // A workspace no chat has followed yet (the first launch of this rule
    // included) is on the chat of the tab in view.
    const own = tabById(next, next.activeId)!.browseId;
    const taken = Object.values(next.kept).includes(own) || chatsElsewhere(next).includes(own);
    next = follow(next, taken ? mint() : own);
  }
  return next;
}

/** Bring a chat on screen, on `tabId`. One kept on an open tab is shown there;
 *  any other takes the place of the chat on screen, kept or current. */
function openChat(w: ChatWorld, chat: string, tabId = w.activeId): ChatWorld {
  const keeper = w.tabs.find((t) => w.kept[t.browseId] === chat);
  if (keeper) return at(w, keeper.id);
  if (chatHome(w, chat)) return w;
  const next = at(w, tabId);
  const here = tabById(next, next.activeId)?.browseId ?? "";
  // The current chat is on every tab that keeps none.
  if (chat === w.current[w.workspace]) return { ...next, kept: without(w.kept, (tab) => tab === here) };
  // A closed tab lets go of it: it goes on here now.
  const kept = without(w.kept, (_, id) => id === chat);
  return w.kept[here] ? { ...next, kept: { ...kept, [here]: chat } } : follow({ ...next, kept }, chat);
}

function step(w: ChatWorld, e: ChatEvent, mint: () => string): ChatWorld {
  switch (e.type) {
    case "user-select-tab":
    case "agent-focus-tab":
      return at(w, e.tabId);
    case "inspect":
      // The picked element's tab is the one on screen; the chat anchors to it.
      return at(w, e.tabId);
    case "user-open-tab":
      return { ...w, tabs: withTab(w, e.tab), activeId: e.tab.id, discussionId: e.tab.id };
    case "agent-open-tab":
      // The page comes forward; the conversation stays (BC-5).
      return { ...w, tabs: withTab(w, e.tab), activeId: e.tab.id };
    case "open-source":
      return e.existing ? at(w, e.tab.id) : { ...w, tabs: withTab(w, e.tab), activeId: e.tab.id };
    case "close-tab": {
      const i = w.tabs.findIndex((t) => t.id === e.tabId);
      if (i < 0) return w;
      const tabs = w.tabs.filter((t) => t.id !== e.tabId);
      if (!tabs.length) return { ...w, tabs };
      const neighbour = tabs[Math.min(i, tabs.length - 1)].id;
      const activeId = w.activeId === e.tabId ? neighbour : w.activeId;
      const discussionId = w.discussionId === e.tabId ? activeId : w.discussionId;
      return { ...w, tabs, activeId, discussionId };
    }
    case "reorder-tabs": {
      // Numbers are positional; durable ids ride along (BC-1). An order that
      // is not exactly the open tabs (one missing, one twice) is ignored
      // rather than allowed to drop a tab.
      const byId = new Map(w.tabs.map((t) => [t.id, t]));
      const tabs = e.order.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []));
      return tabs.length === w.tabs.length && new Set(tabs).size === tabs.length ? { ...w, tabs } : w;
    }
    case "new-chat": {
      const tab = anchoredTab(w)?.browseId ?? "";
      return w.kept[tab] ? { ...w, kept: { ...w.kept, [tab]: mint() } } : follow(w, mint());
    }
    case "open-chat":
      return openChat(w, e.browseId);
    case "toggle-kept": {
      const on = resolveConversation(w);
      if (!on) return w;
      const next = { ...w, discussionId: w.activeId };
      // Let go of, it is the one that follows; kept, a new one does.
      return on.kind === "kept"
        ? follow({ ...next, kept: without(w.kept, (tab, chat) => chat === on.browseId || tab === on.targetBrowseId) }, on.browseId)
        : follow({ ...next, kept: { ...w.kept, [on.targetBrowseId]: on.browseId } }, mint());
    }
    case "plan-search-opened":
      return follow({ ...w, tabs: withTab(w, e.tab), activeId: e.tab.id, discussionId: e.tab.id }, e.tab.browseId);
    case "open-conversation":
      // The chat opens whether or not the tab it began in is still open.
      return openChat(w, e.browseId, w.tabs.find((t) => t.browseId === e.browseId)?.id);
    case "workspace-swapped":
      return { ...w, workspace: e.workspace, tabs: e.tabs, activeId: e.activeId, discussionId: e.activeId };
    case "mission-started-from-regular":
      // No swap: the same tabs (and webviews) become the mission's, and the
      // current chat goes with them; regular starts fresh (BC-4).
      if (w.workspace !== "regular") return w;
      return { ...w, workspace: e.missionId, current: { ...w.current, [e.missionId]: w.current.regular, regular: mint() } };
    case "workspaces-listed":
      return { ...w, current: liveChats(w, e.missions, e.mosaics) };
  }
}

/** Each workspace's current chat while its workspace exists. Regular browsing
 *  and the workspace on screen always keep theirs, and a kind the read did
 *  not list keeps all of its own. Nothing to forget is the same object, so
 *  the slice (and storage) stay as they were. */
function liveChats(w: ChatWorld, missions: readonly WorkspaceKey[] | null, mosaics: readonly WorkspaceKey[] | null): ChatWorld["current"] {
  const alive = (workspace: WorkspaceKey) => {
    const kind = workspaceKind(workspace);
    if (kind === "regular" || workspace === w.workspace) return true;
    const known = kind === "mosaic" ? mosaics : missions;
    return !known || known.includes(workspace);
  };
  const workspaces = Object.keys(w.current);
  return workspaces.every(alive) ? w.current : Object.fromEntries(workspaces.filter(alive).map((workspace) => [workspace, w.current[workspace]]));
}

export function reduceChatWorld(w: ChatWorld, e: ChatEvent, mint: () => string): ChatWorld {
  return normalize(step(w, e, mint), mint);
}

/** Whether an event may move the composer caret. Only a gesture aimed at the
 *  composer does; tab switches, agent actions and background seeds never take
 *  focus (BC-33). */
export function eventTakesFocus(e: ChatEvent): boolean {
  return e.type === "inspect";
}
