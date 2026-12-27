// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { LiveSession } from "../collab/liveSession";
import {
  buildCommands,
  enterTarget,
  fuzzyScore,
  isDecentMatch,
  rankCommands,
  rankScored,
  type CommandDeps,
  type PaletteCommand,
} from "./commands";

describe("fuzzyScore", () => {
  it("returns null when the query is not a subsequence", () => {
    expect(fuzzyScore("xyz", "Document")).toBeNull();
    expect(fuzzyScore("docs", "doc")).toBeNull();
  });
  it("matches the empty query at 0", () => {
    expect(fuzzyScore("", "anything")).toBe(0);
    expect(fuzzyScore("   ", "anything")).toBe(0);
  });
  it("is case-insensitive", () => {
    expect(fuzzyScore("THEME", "Theme: Studio")).toEqual(
      fuzzyScore("theme", "theme: studio"),
    );
  });
  it("treats query spaces as separators, not characters", () => {
    expect(fuzzyScore("theme stu", "Theme: Studio")).not.toBeNull();
  });
  it("scores a prefix above a scattered match", () => {
    const prefix = fuzzyScore("doc", "Document")!;
    const scattered = fuzzyScore("doc", "Reload once")!;
    expect(prefix).toBeGreaterThan(scattered);
  });
  it("rewards word starts", () => {
    const wordStart = fuzzyScore("stu", "Theme: Studio")!;
    const midWord = fuzzyScore("stu", "Restums")!;
    expect(wordStart).toBeGreaterThan(midWord);
  });
});

function cmd(id: string, title: string, detail?: string): PaletteCommand {
  return { id, title, group: "G", detail, run: () => {} };
}

describe("rankCommands", () => {
  const commands = [
    cmd("a", "Go to Document"),
    cmd("b", "Theme: Studio"),
    cmd("c", "Open plan: The studio memo", "redline"),
    cmd("d", "Reset the zoom"),
  ];
  it("browses in registry order on the empty query", () => {
    expect(rankCommands(commands, "").map((c) => c.id)).toEqual([
      "a",
      "b",
      "c",
      "d",
    ]);
  });
  it("filters non-matches and ranks the strong match first", () => {
    const ids = rankCommands(commands, "theme").map((c) => c.id);
    expect(ids[0]).toBe("b");
    expect(ids).not.toContain("a");
  });
  it("searches the detail line too", () => {
    expect(rankCommands(commands, "redline").map((c) => c.id)).toContain("c");
  });
  it("keeps registry order on ties", () => {
    const tied = [cmd("x", "Same title"), cmd("y", "Same title")];
    expect(rankCommands(tied, "same").map((c) => c.id)).toEqual(["x", "y"]);
  });
});

function deps(over: Partial<CommandDeps> = {}): CommandDeps {
  return {
    surfaces: [
      { id: "document", label: "Document", title: "The plan document" },
      { id: "drafter", label: "Drafter", title: "Prompt drafter" },
    ],
    currentSurface: "document",
    sessions: [{ id: "s1", title: "Ship the palette", project: "redline" }],
    themes: [
      { name: "studio", label: "Studio" },
      { name: "terminal", label: "Terminal" },
    ],
    currentTheme: "terminal",
    fonts: [{ name: "san-francisco", label: "San Francisco" }],
    currentFont: "san-francisco",
    actions: {
      draftNewPlan: vi.fn(),
      openSession: vi.fn(),
      selectSurface: vi.fn(),
      snapBack: vi.fn(),
      toggleSidebar: vi.fn(),
      toggleDiscussion: vi.fn(),
      toggleTerminal: vi.fn(),
      setTheme: vi.fn(),
      setFont: vi.fn(),
      zoomReset: vi.fn(),
      replayTour: vi.fn(),
    },
    ...over,
  };
}

describe("buildCommands", () => {
  it("puts the marquee action first", () => {
    expect(buildCommands(deps())[0].id).toBe("draft-new");
  });
  it("maps exactly the surfaces it is handed — a manifest-hidden surface can't appear", () => {
    const d = deps();
    const surfaceIds = buildCommands(d)
      .filter((c) => c.id.startsWith("surface:"))
      .map((c) => c.id);
    expect(surfaceIds).toEqual(["surface:document", "surface:drafter"]);
  });
  it("marks the current surface instead of describing it", () => {
    const byId = new Map(buildCommands(deps()).map((c) => [c.id, c]));
    expect(byId.get("surface:document")?.detail).toBe("showing now");
    expect(byId.get("surface:drafter")?.detail).toBe("Prompt drafter");
  });
  it("routes a session command through openSession with its id", () => {
    const d = deps();
    const session = buildCommands(d).find((c) => c.id === "session:s1")!;
    expect(session.title).toContain("Ship the palette");
    expect(session.detail).toBe("redline");
    session.run();
    expect(d.actions.openSession).toHaveBeenCalledWith("s1");
  });
  it("routes theme and font picks with their closed-list names", () => {
    const d = deps();
    const all = buildCommands(d);
    all.find((c) => c.id === "theme:studio")!.run();
    expect(d.actions.setTheme).toHaveBeenCalledWith("studio");
    all.find((c) => c.id === "font:san-francisco")!.run();
    expect(d.actions.setFont).toHaveBeenCalledWith("san-francisco");
    expect(all.find((c) => c.id === "theme:terminal")?.detail).toBe("current");
  });
  it("hints layout commands with keymap caps", () => {
    const snap = buildCommands(deps()).find((c) => c.id === "snap-back")!;
    expect(snap.keys).toEqual(["⌘", "⇧", "0"]);
  });
  it("keeps groups contiguous so the palette's headers render once each", () => {
    const groups = buildCommands(deps()).map((c) => c.group);
    const runs = groups.filter((g, i) => i === 0 || groups[i - 1] !== g);
    expect(new Set(runs).size).toBe(runs.length);
  });
});

// Source invariants, landing.test.ts-style: the palette's load-bearing wiring
// is greppable, so pin it here instead of trusting review to catch a drift.
describe("palette wiring", () => {
  const app = readFileSync(join(process.cwd(), "src/App.tsx"), "utf8");
  const palette = readFileSync(
    join(process.cwd(), "src/components/CommandPalette.tsx"),
    "utf8",
  );
  it("App renders the palette and dispatches both wired globals via keymap", () => {
    expect(app).toContain("<CommandPalette");
    expect(app).toContain("isPaletteKey(");
    expect(app).toContain("isSnapBackKey(");
  });
  it("the palette registers with the menu-overlay contract — the native webview must hide beneath it", () => {
    expect(palette).toContain("useMenuOverlay(open)");
  });
});

describe("tour wiring", () => {
  const tour = readFileSync(
    join(process.cwd(), "src/components/OnboardingTour.tsx"),
    "utf8",
  );
  const settings = readFileSync(
    join(process.cwd(), "src/components/SettingsMenu.tsx"),
    "utf8",
  );
  it("the shortcuts step reads the keymap registry, not a copy, as it shows", () => {
    // Not at load: the dictation key may have changed since.
    expect(tour).toContain("shortcuts: tourShortcuts,");
  });
  it("has the landing step", () => {
    expect(tour).toContain('id: "landing"');
    expect(tour).toContain('anchor: "landing"');
  });
  it("never anchors inside the Settings popover — those nodes only exist while it's open", () => {
    // The theme/mode pickers render inside SettingsMenu's open-gated popover;
    // steps about them must anchor the always-present settings trigger.
    expect(tour).not.toContain('anchor: "theme"');
    expect(tour).not.toContain('anchor: "mode"');
    expect(settings).toContain('data-tour="settings"');
  });
});

describe("buildCommands: inner tabs", () => {
  const withTabbed = (over: Partial<CommandDeps> = {}) =>
    deps({
      surfaces: [
        { id: "document", label: "Document", title: "The plan document" },
        { id: "memory", label: "Memory", title: "Your memory" },
      ],
      ...over,
    });

  it("offers a surface AND each tab inside it", () => {
    const ids = buildCommands(withTabbed({ actions: { ...deps().actions, navigateTo: vi.fn() } }))
      .filter((c) => c.id.startsWith("surface:"))
      .map((c) => c.id);
    expect(ids).toEqual([
      "surface:document",
      "surface:memory",
      "surface:memory:ask",
      "surface:memory:timeline",
      "surface:memory:catalog",
      "surface:memory:map",
      "surface:memory:health",
    ]);
  });

  it("a surface with no inner tabs gets exactly one entry", () => {
    const ids = buildCommands(deps())
      .filter((c) => c.id.startsWith("surface:"))
      .map((c) => c.id);
    expect(ids).toEqual(["surface:document", "surface:drafter"]);
  });

  it("routes a tab command through navigateTo with the whole target", () => {
    const navigateTo = vi.fn();
    const d = withTabbed({ actions: { ...deps().actions, navigateTo } });
    buildCommands(d).find((c) => c.id === "surface:memory:catalog")!.run();
    expect(navigateTo).toHaveBeenCalledWith({
      surface: "memory",
      tab: "catalog",
    });
  });

  it("falls back to selectSurface when a build has not wired navigateTo", () => {
    const d = withTabbed();
    buildCommands(d).find((c) => c.id === "surface:memory:map")!.run();
    expect(d.actions.selectSurface).toHaveBeenCalledWith("memory");
  });
});

describe("buildCommands: conversations", () => {
  const convDeps = (over: Partial<CommandDeps> = {}) =>
    deps({
      conversations: [
        { kind: "voice", label: "Ship the palette" },
        { kind: "companion", label: "Companion" },
      ],
      currentConversation: "voice",
      chats: [{ id: "c1", title: "Naming things" }],
      actions: {
        ...deps().actions,
        toggleDock: vi.fn(),
        openConversation: vi.fn(),
        openChat: vi.fn(),
      },
      ...over,
    });

  it("names every conversation the current surface offers", () => {
    const titles = buildCommands(convDeps())
      .filter((c) => c.group === "Conversations")
      .map((c) => c.title);
    expect(titles).toEqual([
      "Talk: show / hide the conversation",
      "Discuss: Ship the palette",
      "Discuss: Companion",
      "Open chat: Naming things",
    ]);
  });

  it("marks the conversation already up instead of describing it", () => {
    const byId = new Map(buildCommands(convDeps()).map((c) => [c.id, c]));
    expect(byId.get("conversation:voice")?.detail).toBe("showing now");
    expect(byId.get("conversation:companion")?.detail).toBeUndefined();
  });

  it("a closed dock marks nothing as showing", () => {
    const byId = new Map(
      buildCommands(convDeps({ currentConversation: null })).map((c) => [
        c.id,
        c,
      ]),
    );
    expect(byId.get("conversation:voice")?.detail).toBeUndefined();
  });

  it("opens a conversation by kind", () => {
    const d = convDeps();
    buildCommands(d).find((c) => c.id === "conversation:companion")!.run();
    expect(d.actions.openConversation).toHaveBeenCalledWith("companion");
  });

  it("carries the dock's ⌘J caps", () => {
    const toggle = buildCommands(convDeps()).find(
      (c) => c.id === "toggle-dock",
    )!;
    expect(toggle.keys).toEqual(["⌘", "J"]);
  });

  it("gives the front door its own entry with its own chord (⌘J is Talk's)", () => {
    const toggleDoor = vi.fn();
    const deps = convDeps();
    const door = buildCommands({ ...deps, actions: { ...deps.actions, toggleDoor } }).find((c) => c.id === "toggle-door")!;
    expect(door.keys).toEqual(["⇧", "⏎"]);
    door.run();
    expect(toggleDoor).toHaveBeenCalled();
    expect(buildCommands(convDeps()).find((c) => c.id === "toggle-dock")!.title).toMatch(/^Talk/);
  });

  it("a build with no dock wiring offers no conversation commands", () => {
    const bare = buildCommands(deps());
    expect(bare.filter((c) => c.group === "Conversations")).toEqual([]);
  });
});

describe("buildCommands: performance probe", () => {
  const probeDeps = (perfProbe: boolean) =>
    deps({ perfProbe, actions: { ...deps().actions, togglePerfProbe: vi.fn() } });

  it("offers the switch that matches the probe's state", () => {
    const off = buildCommands(probeDeps(false)).find((c) => c.id === "perf-probe")!;
    expect(off.title).toBe("Start the performance probe");
    expect(off.group).toBe("Help");
    const on = buildCommands(probeDeps(true)).find((c) => c.id === "perf-probe")!;
    expect(on.title).toBe("Stop the performance probe");
  });

  it("runs the toggle", () => {
    const d = probeDeps(false);
    buildCommands(d).find((c) => c.id === "perf-probe")!.run();
    expect(d.actions.togglePerfProbe).toHaveBeenCalledOnce();
  });

  it("a build with no probe wiring offers no switch", () => {
    expect(buildCommands(deps()).some((c) => c.id === "perf-probe")).toBe(false);
  });

  it("App wires the switch through perfProbeSwitch", () => {
    const app = readFileSync(join(process.cwd(), "src/App.tsx"), "utf8");
    expect(app).toContain("togglePerfProbe:");
    expect(app).toMatch(/from "\.\/lib\/perfProbeSwitch"/);
  });
});

describe("⏎ never runs a fuzzy match nobody picked (the last walk's \"New tab\" ⏎ opening a plan)", () => {
  const plans = (titles: string[]) =>
    deps({ sessions: titles.map((t, i) => ({ id: `s${i}`, title: t, project: "wb-final-repo" })) });

  it("offers New tab with ⌘T and Plan a build, and ⏎ on \"New tab\" runs New tab", () => {
    const newTab = vi.fn();
    const d = plans(["create notes.txt with sleep 45 then cat it"]);
    const cmds = buildCommands({ ...d, actions: { ...d.actions, newTab } });
    const tab = cmds.find((c) => c.id === "new-tab")!;
    expect(tab.title).toBe("New tab");
    expect(tab.keys).toEqual(["⌘", "T"]);
    expect(cmds.find((c) => c.id === "draft-new")?.title).toBe("Plan a build");
    const ranked = rankScored(cmds, "New tab");
    expect(ranked[0].cmd.id).toBe("new-tab");
    enterTarget(ranked, 0, false)?.run();
    expect(newTab).toHaveBeenCalledTimes(1);
  });

  it("a query that only scatters through a plan's title is no decent match: ⏎ does nothing", () => {
    const d = plans(["create notes.txt with sleep 45 then cat it"]);
    // Without a New tab command (an older build) "new tab" only finds the
    // plan letter by letter.
    const cmds = buildCommands(d);
    const ranked = rankScored(cmds, "new tab");
    const plan = ranked.find((r) => r.cmd.id === "session:s0");
    expect(plan).toBeTruthy();
    expect(plan!.decent).toBe(false);
    // It is the only match, under the cursor — and still nothing runs.
    expect(ranked[0]).toBe(plan);
    expect(enterTarget(ranked, 0, false)).toBeNull();
    // Chosen with the arrows, it runs.
    expect(enterTarget(ranked, ranked.indexOf(plan!), true)).toBe(plan!.cmd);
  });

  it("scores: a word-start match is decent, a scattered one is not, the browse list always is", () => {
    expect(isDecentMatch("theme stu", fuzzyScore("theme stu", "Theme: Studio")!)).toBe(true);
    expect(isDecentMatch("ntb", fuzzyScore("ntb", "Open plan: Create notes.txt b")!)).toBe(false);
    expect(rankScored(buildCommands(deps()), "").every((r) => r.decent)).toBe(true);
    expect(enterTarget([], 0, true)).toBeNull();
  });
});

describe("buildCommands: the live session", () => {
  const live = (over: Partial<LiveSession> = {}): LiveSession => ({
    sharing: null, sharedRoom: null, joined: null, joinedRoom: null,
    onInvite: vi.fn(), onJoin: vi.fn(), onOpenJoined: vi.fn(), onLeave: vi.fn(), onStop: vi.fn(), onRevokePeer: vi.fn(), ...over,
  });
  const ids = (d: Partial<CommandDeps>) => buildCommands(deps(d)).filter((c) => c.id.startsWith("live:")).map((c) => c.id);

  it("offers Join, and once in a room only the way to it and out of it", () => {
    expect(ids({ live: live() })).toEqual(["live:join"]);
    const joined = live({ joined: { key: "joined:s:0", title: "Auth plan", version: 1 } });
    expect(ids({ live: joined })).toEqual(["live:show", "live:leave"]);
    buildCommands(deps({ live: joined })).find((c) => c.id === "live:leave")!.run();
    expect(joined.onLeave).toHaveBeenCalledOnce();
  });

  it("sharing adds Manage and Stop; with live sessions off there is nothing", () => {
    expect(ids({ live: live({ sharing: "s1" }) })).toEqual(["live:join", "live:manage", "live:stop"]);
    expect(ids({ live: null })).toEqual([]);
  });
});
