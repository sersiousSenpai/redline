// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { LiveSession } from "../../collab/liveSession";
import type { CollabProviderHandle } from "../../collab/provider";
import type { ReviewSession } from "../../types";

vi.mock("@tauri-apps/api/core", () => ({ invoke: async () => null }));
vi.mock("@tauri-apps/api/event", () => ({ listen: () => Promise.resolve(() => {}) }));
import PlanPane, { type PlanPaneProps } from "./PlanPane";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root, host: HTMLDivElement;
const q = (s: string) => host.querySelector(s);

const session = {
  sessionId: "s1",
  status: "in_review",
  revisions: [
    { versionNumber: 1, receivedAt: 1, comments: [{ id: "c1", type: "feedback", status: "submitted", body: "x" }], threadStart: true },
    { versionNumber: 2, receivedAt: 2, comments: [] },
  ],
} as unknown as ReviewSession;

function props(over: Partial<PlanPaneProps> = {}): PlanPaneProps {
  return {
    sessionId: "s1",
    session,
    latestVersion: 2,
    viewing: null,
    contents: { open: false, onToggle: vi.fn() },
    footer: {
      author: "Claude",
      canSubmit: false,
      canApprove: true,
      waiting: false,
      waitingAsk: false,
      onSubmit: vi.fn(),
      onApprove: vi.fn(),
      onApproveLater: vi.fn(),
      approval: null,
      buildTargets: [],
      terminals: 1,
      onShowTerminal: vi.fn(),
    },
    notices: {
      askModeViolation: false,
      onDismissAskMode: vi.fn(),
      warning: null,
      onDismissWarning: vi.fn(),
      detached: null,
    },
    planMenu: { onExport: vi.fn(), onExportDocx: vi.fn(), onSaveObsidian: vi.fn(), onShare: vi.fn(), onInvite: null, onMove: vi.fn() },
    onShowTerminal: vi.fn(),
    children: <div data-body>the plan</div>,
    ...over,
  };
}
const render = (p: PlanPaneProps) => act(async () => root.render(<PlanPane {...p} />));

describe("PlanPane", () => {
  beforeEach(() => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  it("draws the pane pose: Contents, the version, the ⋯, the body, and the footer's verbs — no Full screen or Close", async () => {
    await render(props());
    const head = q(".rl-plan-head")!;
    expect(head.getAttribute("data-pose")).toBe("pane");
    expect(head.textContent).toContain("Contents");
    expect(head.textContent).toContain("v2");
    expect(head.textContent).not.toContain("Full screen");
    expect(head.textContent).not.toContain("Close plan");
    expect(q('[aria-label="More plan actions"]')).not.toBeNull();
    expect(q("[data-body]")?.textContent).toBe("the plan");
    const foot = q(".rl-plan-foot")!;
    expect(foot.getAttribute("data-pose")).toBe("pane");
    expect(foot.textContent).toContain("Approve");
    expect(foot.textContent).toContain("Send marks to Claude");
  });

  it("reads its tally off the session: marks from an earlier version, and answers an approval would accept", async () => {
    const withV1 = (comments: object[]) => ({ ...session, revisions: [{ ...session.revisions[0], comments }, session.revisions[1]] }) as unknown as ReviewSession;
    const answered = (id: string) => ({ id, type: "feedback", status: "resolved", body: "x", resolution: { body: "Done.", appearedInVersion: 2, acceptedAt: null } });
    await render(props({ session: withV1([answered("c1"), answered("c2")]) }));
    expect(q(".rl-plan-foot-status")!.textContent).toBe("Claude answered 2 comments. Approving accepts them.");
    expect(q(".rl-plan-notices")).toBeNull();
    await render(props({ session: withV1([answered("c1"), { id: "c2", type: "feedback", status: "reopened", body: "x" }]) }));
    expect(q(".rl-plan-foot-status")!.textContent).toContain("1 mark to send · 1 feedback");
    // The same on v1: a Send carries it whichever version is on screen.
    await render(props({ session: withV1([answered("c1"), { id: "c2", type: "feedback", status: "reopened", body: "x" }]), viewing: { viewing: 1, latest: 2, onGoToLatest: vi.fn() } }));
    expect(q(".rl-plan-foot-status")!.textContent).toContain("1 mark to send · 1 feedback");
  });

  it("the version pill shows while an older version is on screen, and Go to latest is its one action", async () => {
    const onGoToLatest = vi.fn();
    await render(props({ viewing: { viewing: 1, latest: 2, onGoToLatest } }));
    expect(q("[data-version-pill]")?.textContent).toContain("Viewing v1");
    await act(async () => (q(".rl-version-pill-go") as HTMLButtonElement).click());
    expect(onGoToLatest).toHaveBeenCalledOnce();
  });

  it("a detached session reads as ended in the footer and offers the restore in the notices", async () => {
    await render(props({
      notices: {
        ...props().notices,
        detached: {
          restoring: false, status: null, failure: null,
          copy: { lede: "The session ended.", body: "Your plan is safe." },
          decision: { harness: "claude-code", legacy: false, chosen: false, label: "Claude Code" },
          onHarness: vi.fn(), blockers: [], onFix: vi.fn(async () => true), onRestore: vi.fn(), onCopyResume: vi.fn(), onDismiss: vi.fn(),
        },
      },
    }));
    expect(host.textContent).toContain("The session ended.");
    expect(q(".rl-plan-foot")?.textContent).toContain("session for this plan ended");
  });

  it("the ⋯ opens the shared popover: portalled out of the 28px header, fixed, with a height budget, and Escape closes it", async () => {
    await render(props());
    const more = q('[aria-label="More plan actions"]') as HTMLButtonElement;
    await act(async () => more.click());
    const panel = document.body.querySelector<HTMLElement>(".rl-plan-menu-panel");
    expect(panel).not.toBeNull();
    expect(host.contains(panel)).toBe(false);
    expect(panel!.style.position).toBe("fixed");
    expect(panel!.style.maxHeight).toMatch(/px$/);
    expect(panel!.querySelectorAll("[role=menuitem]").length).toBeGreaterThan(0);
    expect(more.getAttribute("aria-expanded")).toBe("true");
    await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect(document.body.querySelector(".rl-plan-menu-panel")).toBeNull();
  });

  describe("a live session, in the plan's own menu", () => {
    const states = new Map<number, unknown>([
      [1, { user: { name: "Ada", color: "#5b9fe4", role: "owner", inviteHash: "h0" } }],
      [2, { user: { name: "Lin", color: "#5dc585", inviteHash: "h1" } }],
    ]);
    const room = (self: number) => ({ awareness: { clientID: self, getStates: () => states, on: () => {}, off: () => {} } }) as unknown as CollabProviderHandle;
    const live = (over: Partial<LiveSession>): LiveSession => ({
      sharing: null, sharedRoom: null, joined: null, joinedRoom: null,
      onInvite: vi.fn(), onJoin: vi.fn(), onOpenJoined: vi.fn(), onLeave: vi.fn(), onStop: vi.fn(), onRevokePeer: vi.fn(), ...over,
    });
    const open = async (over: Partial<PlanPaneProps>, l: LiveSession) => {
      await render(props({ ...over, planMenu: { ...props().planMenu, onInvite: vi.fn(), live: l } }));
      await act(async () => (q('[aria-label="More plan actions"]') as HTMLButtonElement).click());
      return document.querySelector<HTMLElement>(".rl-plan-menu-panel")!;
    };
    const items = (panel: HTMLElement) => [...panel.querySelectorAll(".rl-plan-menu-item")].map((b) => b.firstChild!.textContent);
    afterEach(async () => { await act(async () => root.render(null)); });

    it("the owner sees who is here, removes someone, and stops sharing", async () => {
      const l = live({ sharing: "s1", sharedRoom: room(1) });
      const panel = await open({}, l);
      expect(q("[data-plan-live]")?.textContent).toBe("Live · 2");
      expect([...panel.querySelectorAll(".rl-plan-person-name")].map((n) => n.textContent)).toEqual(["Ada", "Lin"]);
      expect(panel.querySelectorAll(".rl-plan-person-remove")).toHaveLength(1);
      await act(async () => (panel.querySelector('[aria-label="Remove Lin from the session"]') as HTMLButtonElement).click());
      expect(l.onRevokePeer).toHaveBeenCalledWith("h1");
      expect(items(panel).slice(0, 2)).toEqual(["Manage live session…", "Stop sharing"]);
      expect(items(panel)).not.toContain("Invite to a live session…");
      await act(async () => ([...panel.querySelectorAll(".rl-plan-menu-item")][1] as HTMLButtonElement).click());
      expect(l.onStop).toHaveBeenCalledOnce();
    });

    it("a guest, whose window has no such session, sees who is here and can leave, connected or not", async () => {
      const joined = { key: "joined:s9:0", title: "Auth plan", version: 1 };
      const l = live({ joined, joinedRoom: room(2) });
      const panel = await open({ sessionId: "s9", session: null, latestVersion: null }, l);
      expect(q("[data-plan-live]")?.textContent).toBe("Joined · 2");
      expect(panel.querySelector(".rl-plan-person-remove")).toBeNull();
      expect(items(panel)).toEqual(["Leave live session"]);
      await act(async () => (panel.querySelector(".rl-plan-menu-item") as HTMLButtonElement).click());
      expect(l.onLeave).toHaveBeenCalledOnce();
      // Removed by the owner: no room any more, and still a way out.
      const off = await open({ sessionId: "s9", session: null, latestVersion: null }, live({ joined }));
      expect(off.textContent).toContain("Connecting…");
      expect(items(off)).toEqual(["Leave live session"]);
    });

    it("any other plan keeps its menu, and says when another plan is the one shared", async () => {
      expect(items(await open({}, live({})))).toContain("Invite to a live session…");
      await act(async () => root.render(null));
      const panel = await open({}, live({ sharing: "other" }));
      expect(q("[data-plan-live]")).toBeNull();
      expect(panel.textContent).toContain("You are sharing another plan");
    });
  });
});
