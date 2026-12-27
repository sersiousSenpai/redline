// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
import { invoke } from "@tauri-apps/api/core";

// One `memory_status` read at a time for the whole page. The Settings gear's
// dot and the Memory surface both re-read on the same `memory-changed` and
// `classmem-changed` events, and the surface reads again on every show: each
// used to send its own call, and three at once were the lock holders in the
// 2026-10-29 beach ball. A caller that arrives while a read is out shares it.
// (The backend single-flights and caches too, memstatus.rs; this saves the
// round trips.)
let inFlight: Promise<unknown> | null = null;

export interface MemoryStatus {
  live: boolean;
  itemCount: number;
  backlog: number;
  lastOrganizedTs: number | null;
  lastOrganizedSummary: string | null;
  chainOk: boolean;
  /** Where the live check first failed, when it did. */
  chainFirstBadSeq?: number | null;
  /** The last FULL walk of the chain (every 6 h, or "Check again"): it sees an
   *  edit to an event the live check already passed. Null before the first. */
  deepCheck?: { ok: boolean; checked: number; firstBadSeq: number | null; at: number } | null;
  compactedCount: number;
  reclaimedBytes: number;
  lastCompactionTs: number | null;
  /** Structural proposals in the gardener's work queue, waiting for a run
   *  (B3). A fact about the gardener, never a count to review. */
  queuedProposals: number;
  /** Corpus composition — rows and bytes per role. The number that was missing:
   *  92.6% of the lake's searchable bytes were machine text and nothing
   *  reported it, so the only symptom was that search "felt wrong". */
  corpusRoles?: { role: string; rows: number; bytes: number }[];
  corpusBytes?: number;
  corpusUserBytes?: number;
  /** Which tier wrote the surviving gists. A summarizer that silently stopped
   *  running shows here as a rising `deterministic` count, instead of hiding
   *  behind a healthy-looking reclaim number. */
  keeperGistSource?: { agent: number; deterministic: number };
  /** Cold compactions that are still reversible, and what the copies cost. */
  archivedCount?: number;
  archivedBytes?: number;
  /** Ask turns that were handed a server-side prefetch, and how many of them
   *  answered without curling — the honest A/B for the one-turn design. */
  askPrefetch?: { hits: number; turns: number };
  /** The semantic index. `pending` is reported beside `chunks` so a half-built
   *  index is VISIBLE rather than silently degrading recall, and
   *  `provider: "absent"` says the arm cannot run on this machine at all —
   *  which is a fact about the machine, not about the user's history. */
  embeddings?: {
    provider: string;
    model: string | null;
    chunks: number;
    pending: number;
  };
}

/** Coarse "N ago" for the Memory page. Pure, so it's unit-tested. */
export function relativeTime(ts: number | null, now: number): string {
  if (!ts) return "not yet";
  const s = Math.max(0, Math.floor((now - ts) / 1000));
  if (s < 60) return "just now";
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  return `${d}d ago`;
}

/** What is wrong with the record, in words, or null when both checks pass:
 *  the live one (what grew since it last looked) and the last full walk. The
 *  gear's dot, Settings' Memory row and the Memory page all read this one. */
export function memoryTrouble(status: MemoryStatus | null, now: number): string | null {
  const deep = status?.deepCheck;
  const event = (seq: number | null | undefined) => (seq == null ? "An event" : `Event ${seq.toLocaleString()}`);
  if (status && !status.chainOk) {
    return `${event(status.chainFirstBadSeq)} doesn’t match its recorded hash. It, or one before it, was changed after it was saved.`;
  }
  if (deep && !deep.ok) {
    return `${event(deep.firstBadSeq)} doesn’t match its recorded hash. It was changed after it was saved. Found by the full check, ${relativeTime(deep.at, now)}.`;
  }
  return null;
}

export function readMemoryStatus<T>(): Promise<T> {
  if (!inFlight) {
    const read = invoke<T>("memory_status");
    inFlight = read;
    const settle = () => {
      if (inFlight === read) inFlight = null;
    };
    read.then(settle, settle);
  }
  return inFlight as Promise<T>;
}
