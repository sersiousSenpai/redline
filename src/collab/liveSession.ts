// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
//
// The live session as the window's chrome sees it: what App hands the plan's
// ⋯, Settings and ⌘K, and who is in a room right now. App imports only the
// types; everything else here loads with the menus that show it.

import { useEffect, useState } from "react";

import type { CollabRole, CollabUser } from "./collabConfig";
import type { CollabProviderHandle } from "./provider";
import type { JoinedSessionInfo } from "./useJoinedSession";

export interface LiveSession {
  /** The session this window is sharing, wherever you are now. */
  sharing: string | null;
  /** Its room, while its plan is mounted. */
  sharedRoom: CollabProviderHandle | null;
  /** The room this window has joined, on screen or not. */
  joined: JoinedSessionInfo | null;
  joinedRoom: CollabProviderHandle | null;
  /** Invite someone to the plan on screen, or manage the room being shared. */
  onInvite: () => void;
  onJoin: () => void;
  /** Bring the joined plan forward. */
  onOpenJoined: () => void;
  onLeave: () => void;
  onStop: () => void;
  /** Owner: revoke a peer's invite — transport-side eviction plus a room key
   *  rotation, so the peer can't rejoin or follow future edits. */
  onRevokePeer: (inviteHash: string) => void;
}

/** The backend session a joined room mirrors (`joined:<session>:<thread>`):
 *  the one its Plan tab is keyed on. */
export function joinedSessionOf(key: string): string {
  return key.split(":")[1] ?? "";
}

export interface PresenceEntry {
  clientId: number;
  name: string;
  color: string;
  role?: CollabRole;
  /** SHA-256 of the peer's invite token — the revocation handle. */
  inviteHash?: string;
}

/** What this side says about itself in the room. One record for both writers
 *  (PlanEditor, then CollaborationCursor, which writes `user` over again): the
 *  cursor's own had only a name and a color, so the owner lost the invite a
 *  person came in on, and with it Remove. */
export function presenceUser(c: { user: CollabUser; role: CollabRole; inviteHash?: string }): Omit<PresenceEntry, "clientId"> {
  return { name: c.user.name, color: c.user.color, role: c.role, ...(c.inviteHash ? { inviteHash: c.inviteHash } : {}) };
}

/** Who is in the room right now, from provider awareness. */
export function usePresenceEntries(handle: CollabProviderHandle | null): PresenceEntry[] {
  const [entries, setEntries] = useState<PresenceEntry[]>([]);
  useEffect(() => {
    if (!handle) {
      setEntries([]);
      return;
    }
    const awareness = handle.awareness;
    const read = () => {
      const next: PresenceEntry[] = [];
      for (const [clientId, state] of awareness.getStates()) {
        const user = (state as { user?: PresenceEntry }).user;
        if (!user?.name) continue;
        next.push({
          clientId,
          name: user.name,
          color: user.color ?? "var(--color-ink-muted)",
          role: user.role,
          inviteHash: user.inviteHash,
        });
      }
      next.sort((a, b) => a.clientId - b.clientId);
      setEntries(next);
    };
    read();
    awareness.on("change", read);
    return () => awareness.off("change", read);
  }, [handle]);
  return entries;
}
