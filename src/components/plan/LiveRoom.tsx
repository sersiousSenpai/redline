// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
//! The live session in the plan's own chrome: "Live · 3" beside its version
//! while the plan is shared or joined, and the people in the room at the top
//! of its ⋯ menu, where the owner can remove one. Both read the provider's
//! awareness. Nothing in it is red.

import { usePresenceEntries } from "../../collab/liveSession";
import type { CollabProviderHandle } from "../../collab/provider";

export interface LiveRoomProps {
  /** Null while the room is still connecting. */
  handle: CollabProviderHandle | null;
  /** This side's role: the owner can remove people. */
  owner: boolean;
  onRevokePeer: (inviteHash: string) => void;
}

export function LiveMark({ handle, owner }: Pick<LiveRoomProps, "handle" | "owner">) {
  const people = usePresenceEntries(handle).length;
  return (
    <span className="rl-plan-head-meta rl-plan-live" data-plan-live title={owner ? "You are sharing this plan live. Manage it in ⋯" : "You joined this plan live. Leave it in ⋯"}>
      <span className="rl-live-dot" aria-hidden />
      {owner ? "Live" : "Joined"}{people > 0 ? ` · ${people}` : ""}
    </span>
  );
}

export function LivePeople({ handle, owner, onRevokePeer }: LiveRoomProps) {
  const people = usePresenceEntries(handle);
  const self = handle?.awareness.clientID ?? -1;
  return (
    <div className="rl-plan-people" role="group" aria-label="In this live session">
      {people.map((p) => (
        <span key={p.clientId} className="rl-plan-person">
          <i aria-hidden style={{ background: p.color }} />
          <span className="rl-plan-person-name" title={p.name}>{p.name}</span>
          {p.clientId === self && <span className="rl-plan-menu-detail">(you)</span>}
          {p.role === "owner" && <span className="rl-plan-menu-detail">owner</span>}
          {owner && p.clientId !== self && p.inviteHash && (
            <button
              type="button"
              className="rl-plan-person-remove"
              aria-label={`Remove ${p.name} from the session`}
              title={`Remove ${p.name}: their invite stops working`}
              onClick={() => onRevokePeer(p.inviteHash!)}
            >
              Remove
            </button>
          )}
        </span>
      ))}
      {!people.some((p) => p.clientId !== self) && (
        <span className="rl-plan-menu-detail">{handle ? "Waiting for others to join…" : "Connecting…"}</span>
      )}
    </div>
  );
}
