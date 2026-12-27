// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Source-level invariants for Reattach, the same way `boot.test.ts` pins the
// dock's deferral. What it does step by step is `reattach.test.ts`'s; these
// are about which imperative call the app hands it, and each one is a
// regression that would be silent: a resume that quietly takes a tile, a
// second way back that skips the checks, a tab that opens with no record of
// what opened it.

const read = (p: string) => readFileSync(join(process.cwd(), "src", p), "utf8");
const app = read("App.tsx");
const tabs = read("components/TerminalTabs.tsx");
const io = read("lib/reattachIo.ts");
const hook = read("lib/useReattach.ts");
const ctl = read("lib/reattachController.ts");

describe("a resume runs in the background", () => {
  it("opens its terminal without showing it or taking a tile", () => {
    // The reviewer must not be dropped in front of a resumed session replaying
    // its own control messages: valid history that reads as an accidental
    // double-send.
    expect(io).toContain("openTerminal: (cwd) => app.current.openTerminal(cwd, true),");
    expect(read("lib/reattach.ts")).not.toContain("showTerminal");
  });

  it("a background terminal still spawns: the fleet adds it, only the wall leaves it off", () => {
    // The tab still exists, so its <TerminalView> still mounts and its PTY
    // still spawns — a terminal on no wall is display:none, not unmounted. If
    // this ever became "don't create the tab", the resume would silently
    // never run.
    const open = app.slice(app.indexOf("const openTerminal = useCallback("), app.indexOf("}, [ensureTerminalReady, showTerminal]);"));
    expect(open).toContain("(await ensureTerminalReady())?.openSessionTerminal(cwd)");
    expect(open).toContain("if (id && !background) showTerminal(id);");
    const start = tabs.indexOf("openSessionTerminal: (cwd: string | null) => {");
    expect(start).toBeGreaterThan(-1);
    const body = tabs.slice(start, tabs.indexOf("return id;", start));
    expect(body).toContain("setTabs((prev) => [...prev, { id, cwd }]);");
    expect(body).not.toContain("onPlaceRef");
  });
});

describe("showing the terminal", () => {
  it("promotes the EXISTING terminal instead of opening another", () => {
    // Another `openSessionTerminal` here would resume the same conversation a
    // second time — two claudes racing to hold one plan.
    const start = app.indexOf("const showRawTerminal = async (");
    expect(start).toBeGreaterThan(-1);
    const body = app.slice(start, app.indexOf("\n  };", start));
    expect(body).toContain('showTerminal(terminalId, false, "cli")');
    expect(body).not.toContain("openSessionTerminal");
    expect(body).not.toContain("openTerminal(");
  });

  it("is offered only while the terminal is live", () => {
    // Live: on the dock, its shell not ended.
    expect(app).toContain("const terminalLive = (id: string | null | undefined) => !!id && !!liveTermIds?.includes(id) && !termStatuses.get(id)?.ended;");
    expect(app).toContain("const planShowTerminal = planChromeTerminalId && terminalLive(planChromeTerminalId)");
    expect(app.match(/onShowTerminal=\{terminalLive\(/g)).toHaveLength(2);
    expect(app).toContain("onRevealPending={!terminalLive(frontDoorFlight?.terminalId) ? null : () => {");
    expect(app).toContain("terminalLive={liveTermIds && terminalLive(agentTerm)}");
  });
});

describe("one way back", () => {
  it("every surface presses the same button's function", () => {
    // The plan's panes, the Agent pane, Undo approval: one attempt per plan
    // and every check above hold for all of them.
    expect(app).toContain("onReattach: (sessionId, stop) => void reattach((c) => c.press(sessionId, { stop })),");
    expect(app).toContain("void reattach((c) => c.press(sessionId, { undone: true }));");
    for (const src of [app, hook, ctl]) expect(src).not.toMatch(/"(arm_restore|plan_cli_release|prepare_restore|codex_restore_live)"/);
  });

  it("a build in the same conversation frees it first: never a second copy beside an open one", () => {
    const build = app.slice(app.indexOf("const buildApproved = "), app.indexOf("buildResumeBuildCommand(sessionId", app.indexOf("const buildApproved = ")));
    expect(build).toContain("c.free(sessionId)");
    const resume = app.slice(app.indexOf("const resumeCliSession = async"), app.indexOf("claude --resume", app.indexOf("const resumeCliSession = async")));
    expect(resume).toContain("c.free(sessionId)");
  });
});

describe("the automatic one", () => {
  it("a PTY's exit asks the daemon to reconcile; only its detach triggers", () => {
    // One started off the exit would close on the first summary that says the
    // session is not detached.
    const exit = hook.slice(hook.indexOf('listen<{ id: string }>("pty-exit"'), hook.indexOf("// The journal of what opened"));
    expect(exit).toContain('invoke("report_agent_exit", { sessionId })');
    expect(exit).not.toContain("load(");
  });

  it("the reviewer's own closes and interrupts are recorded where they happen", () => {
    const api = read("components/agent/convo/api.ts");
    const forget = tabs.slice(tabs.indexOf("const forgetTab = useCallback("), tabs.indexOf('invoke("pty_kill", { id })'));
    expect(forget).toContain("noteTerminalClosed(id);");
    const interrupt = tabs.slice(tabs.indexOf("const handleInterrupt = useCallback("), tabs.indexOf("term_attention_interrupted"));
    expect(interrupt).toContain("noteTerminalInterrupted(id);");
    const stop = api.slice(api.indexOf("export async function interruptTerminal("), api.indexOf("await ptyInterrupt(terminalId);"));
    expect(stop).toContain("noteTerminalInterrupted(terminalId);");
  });
});

describe("plans that open themselves", () => {
  it("everything an arrival moves is recorded as Redline's; the notice's Open is the reviewer's", () => {
    const arrival = app.slice(app.indexOf('listen<PlanReceivedEvent>("plan-received"'), app.indexOf('"session-detached"'));
    expect(arrival).toContain('void refreshSummaries().then((list) => byRedline("its plan arrived", () => {');
    // Asked before anything moves: the launch's own set is about to be renamed.
    expect(arrival.indexOf("stillAtLaunch(wbNow")).toBeLessThan(arrival.indexOf('type: "rekeySession", from: launchSet'));
    expect(arrival).toContain("quiet: !here");
    // Back under a new id: its panes move before the refresh, which would
    // otherwise find them on a session that is gone.
    expect(arrival.indexOf("from: planKey(previous)")).toBeGreaterThan(0);
    expect(arrival.indexOf("from: planKey(previous)")).toBeLessThan(arrival.indexOf("void refreshSummaries().then((list) => byRedline("));
    expect(arrival).toContain("quiet: !ownChatLaunch");
  });

  it("nothing opens at startup or after a delete", () => {
    const boot = app.slice(app.indexOf("// A plan that arrived while the window was still coming up"), app.indexOf('markOnce("rl:session-ready")'));
    expect(boot).toContain("if (!wbReload) setActiveId(null);");
    expect(boot).not.toContain("setActiveId(boot");
    const del = app.slice(app.indexOf("async function deleteSession("), app.indexOf("\n  }\n", app.indexOf("async function deleteSession(")));
    expect(del).toContain("setActiveId(null);");
    expect(del.match(/setActiveId\(/g)).toHaveLength(1);
  });

  it("archiving takes its panes, then its agent and terminal", () => {
    const archive = app.slice(app.indexOf("async function archiveSession("), app.indexOf("\n  }\n", app.indexOf("async function archiveSession(")));
    expect(archive.indexOf('const onIt = await invoke<boolean>("archive_session"')).toBeLessThan(archive.indexOf("c.archived(id, onIt)"));
    expect(archive).toContain('byRedline("it was archived"');
  });
});
