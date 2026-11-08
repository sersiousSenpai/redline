// SPDX-License-Identifier: Apache-2.0
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { SeatRosterEntry } from "./AgentSeats";

/** Helpers are identified by their recorded origin (seat), never by a
 * conversation's editable title. Opening this view starts no agent work. */
export default function WorkspaceActivity({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [rows, setRows] = useState<SeatRosterEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const node = dialog.current; node?.showModal();
    let alive = true;
    const refresh = () => { void invoke<SeatRosterEntry[]>("get_seat_roster").then(value => { if (alive) { setRows(value.filter(row => row.seat !== "plan" && (row.spawns > 0 || row.lastRunAt)).sort((a,b) => (b.lastRunAt ?? 0) - (a.lastRunAt ?? 0))); setError(null); } }, e => { if (alive) setError(String(e)); }); };
    refresh(); const timer = window.setInterval(refresh, 10000);
    return () => { alive = false; clearInterval(timer); node?.close(); };
  }, []);
  return <dialog ref={dialog} className="rl-workspace-activity" onCancel={onClose} aria-labelledby="workspace-activity-title">
    <header><h2 id="workspace-activity-title">Activity</h2><button autoFocus onClick={onClose} aria-label="Close activity">×</button></header>
    <p>Background helpers and their most recent recorded work.</p>
    {error ? <p role="alert">{error}</p> : rows.length ? <ol>{rows.map(row => <li key={row.seat}><strong>{row.seat.replace(/[-_]/g, " ")}</strong><time>{row.lastRunAt ? new Date(row.lastRunAt).toLocaleString() : "Recorded usage"}</time><p>{row.charter}</p><small>{row.spawns} runs · {(row.inputTokens + row.outputTokens).toLocaleString()} tokens</small></li>)}</ol> : <p>No background activity recorded.</p>}
  </dialog>;
}
