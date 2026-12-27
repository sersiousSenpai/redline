// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { SavedProject } from "../workbench/project";

/** App's Files panel gave the page's chat a repo (`detail`: its path). By
 *  name there: this module loads with the browser. */
const PAGE_REPO_EVENT = "redline-page-repo";

/** The repo each page chat keeps for itself (BC-43), read once per chat.
 *  `saved` is undefined while `chat`'s is being read, and null when it keeps
 *  none yet: its tab's session answers then (`workbench/project.ts`). */
export function useChatRepos(chat: string | null, onError: (message: string) => void) {
  const [repos, setRepos] = useState<Record<string, SavedProject>>({});
  const known = useRef(repos);
  known.current = repos;
  const put = useCallback((id: string, saved: SavedProject) => {
    // By hand as well, so a second write in this tick sees the first.
    known.current = { ...known.current, [id]: saved };
    setRepos(known.current);
  }, []);
  /** What `id` keeps, read once. A write made while it was read wins. */
  const load = useCallback(async (id: string): Promise<SavedProject> => {
    if (!(id in known.current)) {
      const saved = (await invoke<SavedProject>("browse_thread_project", { browseId: id }).catch(() => null)) ?? null;
      if (!(id in known.current)) put(id, saved);
    }
    return known.current[id];
  }, [put]);
  /** Put a chat in a repo, or in none. On screen at once, so a message sent
   *  this instant carries it; taken back when it could not be saved. */
  const move = useCallback((id: string, path: string | null) => {
    const before = known.current[id];
    put(id, { path });
    void invoke("browse_thread_set_project", { browseId: id, projectPath: path }).catch((error) => { put(id, before ?? null); onError(String(error)); });
  }, [put, onError]);
  useEffect(() => { if (chat) void load(chat); }, [chat, load]);
  useEffect(() => {
    const pick = (event: Event) => { if (chat) move(chat, (event as CustomEvent<string>).detail); };
    window.addEventListener(PAGE_REPO_EVENT, pick);
    return () => window.removeEventListener(PAGE_REPO_EVENT, pick);
  }, [chat, move]);
  return { saved: chat ? repos[chat] : null, load, move, put };
}
