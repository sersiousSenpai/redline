// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
import type { ReactNode } from "react";

import type { LiveSession } from "../collab/liveSession";
import { useMemoryTrouble } from "../hooks/useMemoryTrouble";
import { Button } from "./ui/Button";

export interface SettingsLinksProps {
  /** Close the menu, give the gear its focus back, then go. */
  go: (run: () => void) => void;
  /** Absent when the workspace has Memory off. */
  onOpenMemory?: () => void;
  /** Absent when the workspace has live sessions off. */
  live?: LiveSession | null;
  onOpenIntegrationHooks?: () => void;
}

/** One row that leads somewhere: what it is, a line about it when there is
 *  something to say, and its buttons. */
function LinkRow({ label, note, children }: { label: string; note?: ReactNode; children: ReactNode }) {
  return (
    <div className="px-3 py-2 font-sans" style={{ borderBottom: "1px solid var(--color-rule)" }}>
      <div className="flex items-center justify-between gap-3">
        <span style={{ fontSize: "var(--rl-text-xs)", fontWeight: 600, color: "var(--color-ink-muted)", whiteSpace: "nowrap" }}>{label}</span>
        <div className="flex items-center gap-1.5">{children}</div>
      </div>
      {note && (
        <div className="flex items-center gap-1.5" style={{ marginTop: 5, fontSize: "11px", lineHeight: 1.4, color: "var(--color-ink-muted)" }}>{note}</div>
      )}
    </div>
  );
}

function MemoryRow({ onOpen }: { onOpen: () => void }) {
  const trouble = useMemoryTrouble();
  return (
    <LinkRow
      label="Memory"
      note={trouble && (
        <>
          <span aria-hidden style={{ flex: "none", width: 7, height: 7, borderRadius: "50%", background: "var(--color-warning)" }} />
          Its integrity check failed
        </>
      )}
    >
      <Button ariaLabel="Open Memory" onClick={onOpen}>Open</Button>
    </LinkRow>
  );
}

/** Join a session from anywhere; in one, see it and get out of it from
 *  anywhere (a guest may have no plan of their own open to do it from). */
function LiveRow({ live, go }: { live: LiveSession; go: SettingsLinksProps["go"] }) {
  const { joined, sharing } = live;
  const note = joined
    ? <span className="truncate" title={joined.title}>Joined {joined.title}{joined.ownerName ? `, shared by ${joined.ownerName}` : ""}</span>
    : sharing ? "You are sharing a plan" : null;
  return (
    <LinkRow label="Live session" note={note}>
      {joined ? (
        <>
          <Button ariaLabel="Show the live session" onClick={() => go(live.onOpenJoined)}>Show</Button>
          <Button ariaLabel="Leave the live session" onClick={() => go(live.onLeave)}>Leave</Button>
        </>
      ) : (
        <>
          {sharing && <Button ariaLabel="Manage the live session" onClick={() => go(live.onInvite)}>Manage…</Button>}
          <Button ariaLabel="Join a live session" onClick={() => go(live.onJoin)}>Join…</Button>
        </>
      )}
    </LinkRow>
  );
}

/** Settings' last rows: the ones that open something. In the rows' lazy
 *  chunk, so the boot path pays for none of them. */
export function SettingsLinks({ go, onOpenMemory, live, onOpenIntegrationHooks }: SettingsLinksProps) {
  return (
    <>
      {onOpenMemory && <MemoryRow onOpen={() => go(onOpenMemory)} />}
      {live && <LiveRow live={live} go={go} />}
      {onOpenIntegrationHooks && (
        <LinkRow label="Integration hooks">
          <Button ariaLabel="Review integration hooks" onClick={() => go(onOpenIntegrationHooks)}>Review…</Button>
        </LinkRow>
      )}
    </>
  );
}
