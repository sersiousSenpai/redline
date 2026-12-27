// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  letGo,
  normalize,
  reduceChatWorld,
  resolveConversation,
  type ChatEvent,
  type ChatTab,
  type ChatWorld,
  type WorkspaceKey,
} from "../lib/browserChat/scope";
import { joinMessages } from "../lib/fileDropPaths";
import { readSharedDraft, writeSharedDraft } from "./useSharedDraft";
import { CURRENT_CHATS_KEY, KEPT_CHATS_KEY, RETIRED_CHAT_KEYS, readChatIds } from "../lib/browseChatState";

/** What BrowserPane owns and the chat only reads: its tabs, the tab on
 *  screen and the workspace. They drive the native webviews, so they stay
 *  the pane's. */
export interface ChatView {
  workspace: WorkspaceKey;
  tabs: readonly ChatTab[];
  activeId: string;
}

/** The rest of the world: the anchored conversation, each workspace's current
 *  chat and the ones kept on a tab. Only the reducer writes it. */
type ChatSlice = Pick<ChatWorld, "discussionId" | "current" | "kept">;

const sliceOf = ({ discussionId, current, kept }: ChatWorld): ChatSlice => ({ discussionId, current, kept });
const sameSlice = (a: ChatSlice, b: ChatSlice) => a.discussionId === b.discussionId && a.current === b.current && a.kept === b.kept;

function readStored(key: string): unknown {
  try {
    const raw = localStorage.getItem(key);
    return raw == null ? null : JSON.parse(raw);
  } catch {
    return null;
  }
}

function writeStored(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* the slice still works in memory */
  }
}

/** A message with the files it names moved to a page chat's folder: its agent is
 *  refused anyone else's. */
export const adoptFiles = async (browseId: string, text: string): Promise<string> =>
  text.includes("/attachments/") ? invoke<string>("adopt_attachments", { owner: `browse-${browseId}`, text }).catch(() => text) : text;

/** What was typed into a chat nothing was said in, handed to the one that took
 *  its place: that chat is in no list to come back to (BC-45). */
async function handOver(from: string, to: string) {
  for (const part of ["Draft", "Chips"]) {
    const key = `rl.chat${part}.browse.`;
    if (!readSharedDraft(key + from) || (await invoke<unknown[]>("get_browse_thread", { browseId: from })).length) continue;
    const typed = await adoptFiles(to, readSharedDraft(key + from));
    writeSharedDraft(key + from, "");
    // Two lists of chips are one, as their text.
    writeSharedDraft(key + to, (own) => !own ? typed : part === "Draft" ? joinMessages(own, typed) : `${own.slice(0, -1)},${typed.slice(1)}`);
  }
}

/** The page chat's scope as BrowserPane holds it: the structure layer's
 *  `ChatWorld`, assembled at render from the pane's view plus one slice.
 *  Every gesture that moves the conversation is a `dispatch`, so "there is a
 *  current chat before anything renders it" (BC-9) holds in the same step as
 *  the gesture, never in an effect after a render.
 *
 *  `dispatch` reduces from the world as of the last dispatch rather than the
 *  last render, so two gestures in one handler (open a tab, then start a chat
 *  in it) see each other, and it returns that world. The pane still
 *  makes each gesture's tab and page changes itself; the reducer's copy of
 *  them only has to agree, and the next render takes the pane's.
 *
 *  The current and kept chats persist; the anchor never does. */
export function useChatWorld(view: ChatView, mint: () => string) {
  const [slice, setSlice] = useState<ChatSlice>(() =>
    sliceOf(
      normalize(
        {
          ...view,
          discussionId: view.activeId,
          current: readChatIds(readStored(CURRENT_CHATS_KEY)),
          kept: readChatIds(readStored(KEPT_CHATS_KEY)),
        },
        mint,
      ),
    ),
  );
  // With no chat saved for it, the workspace is on that of the tab the pane
  // mounts on, which its restore may not land on: that one is let go for the
  // tab restored (BC-9).
  const guessed = useRef<WorkspaceKey | null | undefined>(undefined);
  if (guessed.current === undefined) guessed.current = readChatIds(readStored(CURRENT_CHATS_KEY))[view.workspace] ? null : view.workspace;
  const world: ChatWorld = { ...view, ...slice };
  const latest = useRef(world);
  latest.current = world;
  const dispatch = useCallback(
    (event: ChatEvent): ChatWorld => {
      let from = latest.current;
      if (guessed.current && event.type !== "workspaces-listed") {
        if (event.type === "workspace-swapped") from = { ...from, current: { ...from.current, [guessed.current]: "" } };
        guessed.current = null;
      }
      const next = reduceChatWorld(from, event, mint);
      latest.current = next;
      const on = resolveConversation(next)?.browseId;
      // A deleted workspace's chats go with it.
      if (on && event.type !== "workspaces-listed") for (const chat of letGo(from, next)) void handOver(chat, on);
      const nextSlice = sliceOf(next);
      setSlice((prev) => (sameSlice(prev, nextSlice) ? prev : nextSlice));
      return next;
    },
    [mint],
  );
  useEffect(() => writeStored(CURRENT_CHATS_KEY, slice.current), [slice.current]);
  useEffect(() => writeStored(KEPT_CHATS_KEY, slice.kept), [slice.kept]);
  useEffect(() => RETIRED_CHAT_KEYS.forEach((key) => localStorage.removeItem(key)), []);
  /** The world as of the last dispatch, for a handler that outlived its render. */
  const now = useCallback(() => latest.current, []);
  return { world, dispatch, now };
}
