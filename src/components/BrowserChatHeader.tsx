// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown, Pin, SquarePen, X } from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { contextLine, type ResolvedConversation } from "../lib/browserChat/scope";
import { userTurnParts } from "../lib/browserChat/transcript";
import { relativeTime } from "../lib/memoryStatus";
import { repoName } from "../workbench/project";
import { BrowserMenuItem, BrowserPopover } from "./BrowserSurfaces";
import { ProjectPicker, type ProjectOption } from "./ProjectPicker";

/** A page chat as `browse_chats` lists it. */
interface ListedChat {
  browseId: string;
  /** Its first message. */
  opening: string;
  at: number;
  repo: string | null;
}

/** Where chats are, for the list: the tab number of each one kept on an open
 *  tab, and the ones another workspace is on, which are left to it. */
export interface ChatPlaces {
  kept: Record<string, number>;
  elsewhere: string[];
}

/** What a chat is called: the first line of how it opened. */
export function chatTitle(opening: string | undefined): string {
  if (!opening) return "New chat";
  const { text, chips } = userTurnParts(opening);
  return text.split("\n").find((line) => line.trim())?.trim() || chips[0]?.label || "New chat";
}

/** The page chat's header: which chat this is, and under it which page and
 *  which repo it is about, always (BC-12, BC-43). The title opens the Chats
 *  list (BC-42); the pin keeps this chat on this tab (BC-3). */
export function BrowserChatHeader({ conversation, opening, repo, projectOptions, places, onRepo, onNewChat, onOpenChat, onToggleKept, onClose, children }: {
  conversation: ResolvedConversation;
  /** The chat's first message; null while it is being read. */
  opening: string | null | undefined;
  /** The repo it works in; undefined while that is being read. */
  repo?: { path: string | null };
  projectOptions: ProjectOption[];
  places: ChatPlaces;
  onRepo: (path: string | null) => void;
  onNewChat: () => void;
  onOpenChat: (browseId: string) => void;
  onToggleKept: () => void;
  onClose: () => void;
  /** The ⋯ menu's button. */
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const titleRef = useRef<HTMLButtonElement>(null);
  const kept = conversation.kind === "kept";
  const where = contextLine(conversation);
  return <header className="rb-chat-header" data-browser-chat-header>
    <div className="rb-chat-row">
      <button ref={titleRef} type="button" className="rb-chat-name" title="Chats" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span>{opening !== null && chatTitle(opening)}</span><ChevronDown size={13} aria-hidden/>
      </button>
      <button type="button" className="rb-icon-button" aria-label="Keep on this tab" aria-pressed={kept} onClick={onToggleKept}
        title={kept ? "Kept on this tab. Click to let it follow you again." : "Keep this chat on this tab. A new one follows you."}><Pin size={15} fill={kept ? "currentColor" : "none"}/></button>
      {children}
      <button type="button" className="rb-icon-button" aria-label="Close discussion" onClick={onClose}><X size={16}/></button>
    </div>
    <div className="rb-chat-row">
      <div className="rb-thread-context rb-chat-where" title={where.join(" · ")}>{where.map((part) => <span key={part}>{part}</span>)}</div>
      {repo && <ProjectPicker value={repo.path} none="No repo" options={projectOptions} onChange={onRepo}/>}
    </div>
    {open && <BrowserPopover anchor={titleRef} title="Chats" width={300} start onClose={() => setOpen(false)}>
      <BrowserMenuItem icon={<SquarePen size={15}/>} onClick={() => { setOpen(false); onNewChat(); }}>New chat</BrowserMenuItem>
      <ChatList on={conversation.browseId} places={places} onOpen={(id) => { setOpen(false); onOpenChat(id); }}/>
    </BrowserPopover>}
  </header>;
}

function ChatList({ on, places, onOpen }: { on: string; places: ChatPlaces; onOpen: (browseId: string) => void }) {
  const [chats, setChats] = useState<ListedChat[] | string | null>(null);
  useEffect(() => {
    let live = true;
    invoke<ListedChat[]>("browse_chats").then((list) => { if (live) setChats(list ?? []); }, (error) => { if (live) setChats(String(error)); });
    return () => { live = false; };
  }, []);
  if (typeof chats === "string") return <p className="rb-chat-note" role="alert">{chats}</p>;
  const shown = chats?.filter((chat) => !places.elsewhere.includes(chat.browseId));
  if (!shown?.length) return shown ? <p className="rb-chat-note">No earlier chats yet.</p> : null;
  const now = Date.now();
  return <><div className="rb-menu-rule"/>{shown.map((chat) => <BrowserMenuItem key={chat.browseId} selected={chat.browseId === on} onClick={() => onOpen(chat.browseId)}>
    <span className="rb-chat-line">{chatTitle(chat.opening)}</span>
    <small className="rb-chat-line">{[chat.repo ? repoName(chat.repo) : "No repo", places.kept[chat.browseId] && `Kept on tab ${places.kept[chat.browseId]}`, relativeTime(chat.at, now)].filter(Boolean).join(" · ")}</small>
  </BrowserMenuItem>)}</>;
}
