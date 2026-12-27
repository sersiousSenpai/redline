// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian

// What a reattach reaches: the daemon's commands, the terminal dock, and the
// app around it. The order it all runs in is `reattach`'s.

import { invoke } from "@tauri-apps/api/core";

import { integrationHealth } from "./integrationHealth";
import { providerRestoreBlockers } from "./readiness";
import type { ReattachIo, Release } from "./reattach";
import type { RestorePrep } from "./restoreHarness";
import { deliverToTerminal, PROMPT_TIMEOUT_MS, SHELL_PROMPT } from "./terminalHandoff";
import { tauriHandoffDeps } from "./terminalSeams";
import type { ReattachDeps } from "./useReattach";
import { planIsOpen, terminalIsOpen } from "../workbench/openPlans";

export function createIo(app: { readonly current: ReattachDeps }): ReattachIo {
  const atShell = (id: string) => invoke<boolean>("pty_at_shell", { id });
  return {
    find: (sessionId) => app.current.summaries.find((s) => s.sessionId === sessionId),
    isOpen: (sessionId) => planIsOpen(app.current.workbench.getState(), sessionId),
    terminalOf: (sessionId) => app.current.sessionTerminals.get(sessionId) ?? null,
    async health(harness) {
      const { preflight: p, codexHook } = await integrationHealth.refresh({ backend: harness, extension: false });
      return {
        bins: {
          claudeBin: p.claude.path ?? null,
          codexBin: p.codex?.path ?? null,
          cursorBin: p.providers?.cursor?.path ?? null,
          antigravityBin: p.providers?.antigravity?.path ?? null,
        },
        blockers: providerRestoreBlockers(harness, p, codexHook?.installed),
      };
    },
    codexLive: (sessionId, prompt, stop) => invoke("codex_restore_live", { sessionId, prompt, stop }),
    release: (sessionId, terminalId, backend, mayEnd) => invoke<Release>("plan_cli_release", { sessionId, terminalId, backend, mayEnd }),
    unarchive: (sessionId) => invoke("archive_session", { sessionId, archived: false }),
    // Where the conversation can be resumed from: for Claude the directory it
    // STARTED in, which is not always the plan's project. Failing to find out
    // is `unchecked`, never `missing`: that is a real warning, and would be a
    // lie here.
    prepare: (sessionId, projectPath, backend) =>
      invoke<RestorePrep | null>("prepare_restore", { sessionId, projectPath, backend })
        .catch(() => null)
        .then((prep) => prep ?? { cwd: projectPath, history: "unchecked", relocated: false, primed: false }),
    arm: (sessionId, armed) => invoke("arm_restore", { sessionId, armed }),
    atShell,
    usable: async (id) => (await atShell(id)) && !!app.current.liveTermIds?.includes(id),
    terminalIsOpen: (id) => terminalIsOpen(app.current.workbench.getState(), id),
    closeTerminal: (id) => app.current.closeTerminal(id),
    openTerminal: (cwd) => app.current.openTerminal(cwd, true),
    bind(sessionId, terminalId) {
      app.current.bind([{ sessionId, terminalId }]);
      // Before the resumed CLI's own SessionStart, so it binds as it starts.
      void import("../components/agent/convo/api").then((api) => api.convoPrebind(terminalId, sessionId)).catch(() => {});
    },
    async type(sessionId, terminalId, data, freshShell, ready) {
      const journal = (stage: string, detail?: string) =>
        void invoke("record_handoff_event", { sessionId, stage, detail: detail ?? null }).catch(() => {});
      const done = freshShell
        ? // Held until the shell has drawn its prompt, so the command is echoed
          // once (`SHELL_PROMPT`); a prompt nobody recognised is no reason to wait.
          await deliverToTerminal({ ...tauriHandoffDeps, journal }, terminalId, [
            { stage: "launch", data, awaitBefore: SHELL_PROMPT, awaitTimeoutMs: PROMPT_TIMEOUT_MS, fallbackSettleMs: 0, ready },
          ])
        : await ready().then(() => tauriHandoffDeps.writeChecked(terminalId, data)).then(
            () => (journal("handoff_launch_written"), { ok: true as const }),
            (e: unknown) => ({ ok: false as const, stage: "launch" as const, reason: String(e) }),
          );
      if (!done.ok) journal("handoff_failed", `${done.stage}: ${done.reason}`);
      return done;
    },
    async clipboard(text) {
      await navigator.clipboard.writeText(text);
    },
    refresh: () => void app.current.refresh(),
    toast: ({ message, ms }) => app.current.toast(message, ms),
  };
}
