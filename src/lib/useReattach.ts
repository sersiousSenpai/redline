// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian

// Reattach's wiring — the boot path's whole share of it. The rules are
// `reattach` and `autoResume`; the state and the timer are
// `reattachController`, loaded on the first detach or the first press.
//
// What it listens to:
// - `session-detached`: the daemon reconciled a plan session to Detached — a
//   wait ran out, a held hook's connection dropped, the revise watchdog found
//   the agent dead, a delivery found nobody. It says which. A crash is what
//   the automatic reattach starts on; everything else waits for the button.
// - `plan-received`: a plan that came back ends its attempt.
// - `pty-exit` of the terminal a plan session runs in, while it is in review
//   and not yet detached: a revising agent holds no hook, so nothing drops,
//   and the watchdog would take a minute and a half to notice. The exit asks
//   the daemon to reconcile now (`report_agent_exit`, the watchdog's own
//   liveness gate), and its detach is the trigger above. Never a reattach
//   started off the exit itself: until the daemon says Detached, it would
//   close on the first summary that says the session is not detached.
//
// Non-plan terminal agents (a Claude or Codex shell the reviewer started,
// with no plan row) are out of scope: there is no held plan to come back to.

import { useCallback, useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

import type { DetachReason, PlanReceivedEvent } from "../types";
import type { ControllerDeps, ReattachController } from "./reattachController";
import { noteTerminalExited } from "./userStops";
import type { WorkbenchStore } from "../workbench/store";

export interface ReattachDeps extends ControllerDeps {
  workbench: WorkbenchStore;
  liveTermIds: readonly string[] | null;
  openTerminal: (cwd: string | null, background: boolean) => Promise<string | null>;
  closeTerminal: (id: string) => void;
  bind: (rows: { sessionId: string; terminalId: string }[]) => void;
  refresh: () => unknown;
  toast: (message: string, ms: number) => void;
}

/** Run something on the controller, loading it first. */
export type WithReattach = <T>(use: (c: ReattachController) => T | Promise<T>) => Promise<T | undefined>;

export function useReattach(deps: ReattachDeps): WithReattach {
  const ref = useRef(deps);
  ref.current = deps;
  const ctl = useRef<ReattachController | null>(null);
  const loading = useRef<Promise<ReattachController> | null>(null);
  const load = useCallback(
    () =>
      (loading.current ??= Promise.all([import("./reattachController"), import("./reattachIo")]).then(
        ([m, io]) => (ctl.current = m.createController(ref, io.createIo(ref))),
        (e) => {
          loading.current = null;
          throw e;
        },
      )),
    [],
  );

  useEffect(() => {
    let gone = false;
    const offs: (() => void)[] = [];
    const keep = (p: Promise<() => void>) =>
      void p.then((off) => (gone ? off() : offs.push(off))).catch(() => {});
    keep(
      listen<{ sessionId: string; reason: DetachReason }>("session-detached", ({ payload }) => {
        void load().then((c) => c.detached(payload.sessionId, payload.reason)).catch(() => {});
      }),
    );
    keep(listen<PlanReceivedEvent>("plan-received", ({ payload }) => ctl.current?.planReceived(payload.previousSessionId ?? payload.sessionId, payload.restored)));
    keep(
      listen<{ id: string }>("pty-exit", (e) => {
        const { summaries, sessionTerminals } = ref.current;
        const id = e.payload.id;
        // Mostly the reviewer typing `exit` / Ctrl-D into the shell the
        // agent ran in: theirs, never reported as a death.
        if (noteTerminalExited(id)) return;
        for (const [sessionId, terminalId] of sessionTerminals) {
          if (terminalId !== id) continue;
          const s = summaries.find((x) => x.sessionId === sessionId);
          if (!s || s.status !== "in_review" || s.archivedAt || s.attachState === "detached") continue;
          void invoke("report_agent_exit", { sessionId }).catch(() => {});
        }
      }),
    );
    // The journal of what opened and closed. A plan the reviewer closed with
    // nothing left waiting on it takes its leftover terminal along.
    keep(import("./planTabs").then((m) => m.watchPlanTabs(ref.current.workbench, {
      closed(sessionId, by) {
        if (by === "you" && ref.current.summaries.some((s) => s.sessionId === sessionId && s.attachState === "detached"))
          void load().then((c) => c.closed(sessionId)).catch(() => {});
      },
    })));
    return () => {
      gone = true;
      for (const off of offs) off();
    };
  }, [load]);

  useEffect(() => ctl.current?.sync(), [deps.summaries]);

  return useCallback(
    (use) =>
      load()
        .then(use)
        .catch((e) => {
          ref.current.toast(`Couldn't reattach: ${e}`, 6000);
          return undefined;
        }),
    [load],
  );
}
