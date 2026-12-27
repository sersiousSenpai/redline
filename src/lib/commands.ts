// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian

// The command palette's pure core (A5): a registry builder and a subsequence
// fuzzy scorer. No dependency on cmdk or any palette library — the matcher is
// ~30 lines and the small-binary ethos says a dependency has to earn more
// than that. React, focus, and overlay concerns live in CommandPalette.tsx;
// App.tsx supplies the closures. Everything here is data-in data-out.

import type { LiveSession } from "../collab/liveSession";
import { bindingKeys } from "./keymap";
import { innerTabs, type NavTarget } from "./navTarget";

export interface PaletteCommand {
  id: string;
  title: string;
  /** Section header on the browse (empty-query) list; groups render as
   *  contiguous runs in registry order. */
  group: string;
  /** Muted line under the title (a session's project, "showing now"). Also
   *  searched by the fuzzy filter. */
  detail?: string;
  /** Hint keycaps from the keymap registry. */
  keys?: string[];
  run: () => void;
}

// ---- Fuzzy matching ---------------------------------------------------------

const SEPARATORS = new Set([" ", ":", "-", "–", "—", "/", ".", "(", "·"]);

/** Case-insensitive subsequence score: null = no match, higher = better.
 *  Word-starts and consecutive runs score up; gaps score down (capped, so a
 *  long title isn't punished for its tail). Spaces in the query are treated
 *  as separators, not characters to find — "theme stu" matches
 *  "Theme: Studio". The empty query matches everything at 0. */
export function fuzzyScore(query: string, text: string): number | null {
  const q = query.trim().toLowerCase();
  if (!q) return 0;
  const t = text.toLowerCase();
  let from = 0;
  let prev = -2;
  let score = 0;
  for (const c of q) {
    if (c === " ") continue;
    const idx = t.indexOf(c, from);
    if (idx === -1) return null;
    if (idx === 0 || SEPARATORS.has(t[idx - 1])) score += 8;
    else if (idx === prev + 1) score += 5;
    score -= Math.min(idx - from, 10);
    prev = idx;
    from = idx + 1;
  }
  return score;
}

/** Filter + rank for a query; the empty query browses the registry in its
 *  authored order. Ties keep registry order (stable sort by index). */
export function rankCommands(
  commands: PaletteCommand[],
  query: string,
): PaletteCommand[] {
  return rankScored(commands, query).map((s) => s.cmd);
}

/** A match good enough for ⏎ to run unasked: about two points a typed
 *  character. A subsequence scattered across a long plan title ("new tab"
 *  found letter by letter in "Open plan: Create notes.txt …") scores far
 *  below it; a word-start match is far above. */
export const DECENT_PER_CHAR = 2;

export function isDecentMatch(query: string, score: number): boolean {
  const chars = query.replace(/\s+/g, "").length;
  return chars === 0 || score >= DECENT_PER_CHAR * chars;
}

/** `rankCommands` with each entry's score and whether it is a decent match
 *  (the browse list: every entry, decent). */
export function rankScored(
  commands: PaletteCommand[],
  query: string,
): { cmd: PaletteCommand; score: number; decent: boolean }[] {
  if (!query.trim()) return commands.map((cmd) => ({ cmd, score: 0, decent: true }));
  const scored: { cmd: PaletteCommand; score: number; i: number }[] = [];
  commands.forEach((cmd, i) => {
    const hay = cmd.detail ? `${cmd.title} ${cmd.detail}` : cmd.title;
    const score = fuzzyScore(query, hay);
    if (score !== null) scored.push({ cmd, score, i });
  });
  scored.sort((a, b) => b.score - a.score || a.i - b.i);
  return scored.map(({ cmd, score }) => ({ cmd, score, decent: isDecentMatch(query, score) }));
}

/** What ⏎ runs: the entry under the cursor when it is a decent match, or
 *  when the person chose it with the arrows — never a stray fuzzy match
 *  nobody picked (the last walk's "New tab" ⏎ opening a plan). */
export function enterTarget(
  ranked: readonly { cmd: PaletteCommand; decent: boolean }[],
  cursor: number,
  chosen: boolean,
): PaletteCommand | null {
  const at = ranked[cursor];
  if (!at) return null;
  return at.decent || chosen ? at.cmd : null;
}

// ---- The v1 registry --------------------------------------------------------

export interface PaletteSurfaceRef {
  id: string;
  label: string;
  title: string;
  /** The flow shell's ⌘1–⌘4, for the Tools that have one. */
  keys?: string[];
}

export interface PaletteSessionRef {
  id: string;
  title: string;
  project: string;
}

export interface PaletteChoiceRef {
  name: string;
  label: string;
}

/** One conversation the dock can hold from where the user is standing — a
 *  descriptor from `conversationContext`, flattened to what the palette shows.
 *  `kind` is what the pin is set to, which is how the dock is asked for a
 *  particular conversation rather than just "open". */
export interface PaletteConversationRef {
  kind: string;
  label: string;
  detail?: string;
}

export interface CommandDeps {
  /** From headerSurfaces(workspace), and Memory — manifest-hidden surfaces are
   *  already absent, so the palette can't resurrect them by construction. */
  surfaces: PaletteSurfaceRef[];
  currentSurface: string;
  sessions: PaletteSessionRef[];
  themes: PaletteChoiceRef[];
  currentTheme: string;
  fonts: PaletteChoiceRef[];
  currentFont: string;
  /** Enterable harnesses (empty while inside one — exit first). */
  harnesses?: { id: string; name: string }[];
  /** The harness the app is inside, if any. `exitHidden` = a boot entry
   *  (a flavored build IS its harness — no exit exists). */
  activeHarness?: { name: string; exitHidden: boolean } | null;
  /** The conversations available beside the CURRENT surface, in dock order.
   *  Not a global index: which conversations exist is a property of where you
   *  are standing, and offering one that this surface hasn't got would be a
   *  command that lands in an empty column. */
  conversations?: PaletteConversationRef[];
  /** The conversation the dock is holding right now (a `kind`), or null when
   *  the column is closed. */
  currentConversation?: string | null;
  /** Recent chats, for coming back to one from anywhere. */
  chats?: { id: string; title: string }[];
  /** The live session, when the workspace has it on: what it offers follows
   *  whether you are in one. */
  live?: LiveSession | null;
  /** Whether the responsiveness probe is running (`perfProbeSwitch.ts`). */
  perfProbe?: boolean;
  actions: {
    draftNewPlan: () => void;
    /** ⌘T: a door in a tab of its own, in the set on screen. */
    newTab?: () => void;
    openSession: (id: string) => void;
    selectSurface: (id: string) => void;
    /** Go to a surface AND a tab inside it, in one step. Falls back to
     *  `selectSurface` when a build hasn't wired it. */
    navigateTo?: (t: NavTarget) => void;
    /** Open the dock on one of `conversations`. */
    openConversation?: (kind: string) => void;
    /** ⌘J — the rail's Talk: open or put away the conversation. */
    toggleDock?: () => void;
    /** The front door, open or closed (⇧⏎ opens it). */
    toggleDoor?: () => void;
    /** Come back to a chat by id (it opens in the dock). */
    openChat?: (id: string) => void;
    /** Home: the workbench's Home set, the sidebar's first Place. */
    goHome?: () => void;
    snapBack: () => void;
    toggleSidebar: () => void;
    toggleDiscussion: () => void;
    toggleTerminal: () => void;
    setTheme: (name: string) => void;
    setFont: (name: string) => void;
    zoomReset: () => void;
    replayTour: () => void;
    /** Start / stop the responsiveness probe. The palette is its only switch:
     *  a release build has no Web Inspector to reach `window.__rlPerf`. */
    togglePerfProbe?: () => void;
    enterHarness?: (id: string) => void;
    exitHarness?: () => void;
  };
}

/** Assemble the v1 command set. Order is the browse order: the marquee
 *  action first, then plans, surfaces, layout, appearance, help. Closed
 *  lists throughout — themes/fonts/surfaces are what the deps hand over,
 *  never free-typed. */
export function buildCommands(deps: CommandDeps): PaletteCommand[] {
  const { actions } = deps;
  const keysFor = (id: string) => bindingKeys(id);
  const commands: PaletteCommand[] = [];

  // One name for one place. The sidebar row, the divider pill and this entry
  // are three affordances for the same door, and three different labels for it
  // read as three different features.
  if (actions.newTab) {
    commands.push({
      id: "new-tab",
      title: "New tab",
      detail: "A front door in a tab of its own",
      group: "Plans",
      keys: keysFor("new-tab"),
      run: actions.newTab,
    });
  }
  commands.push({
    id: "draft-new",
    title: "Plan a build",
    detail: "The front door",
    group: "Plans",
    keys: keysFor("new-plan"),
    run: actions.draftNewPlan,
  });
  for (const s of deps.sessions) {
    commands.push({
      id: `session:${s.id}`,
      title: `Open plan: ${s.title}`,
      group: "Plans",
      detail: s.project,
      run: () => actions.openSession(s.id),
    });
  }

  if (actions.goHome) {
    commands.push({
      id: "home",
      title: "Go to Home",
      detail: "The sidebar's first place",
      group: "Surfaces",
      run: actions.goHome,
    });
  }

  const navigateTo =
    actions.navigateTo ?? ((t: NavTarget) => actions.selectSurface(t.surface));
  for (const s of deps.surfaces) {
    commands.push({
      id: `surface:${s.id}`,
      title: `Go to ${s.label}`,
      group: "Surfaces",
      detail: s.id === deps.currentSurface ? "showing now" : s.title,
      keys: s.keys,
      run: () => actions.selectSurface(s.id),
    });
    // …and straight to a tab inside it. Two steps ("go to Memory", then find
    // the chip) is the exact friction the palette exists to remove, and these
    // inner tabs are real destinations — the Catalog is where half the
    // app's held work lives.
    for (const t of innerTabs(s.id)) {
      commands.push({
        id: `surface:${s.id}:${t.id}`,
        title: `Go to ${s.label}: ${t.label}`,
        group: "Surfaces",
        run: () => navigateTo({ surface: s.id, tab: t.id }),
      });
    }
  }

  if (actions.toggleDoor) {
    commands.push({
      id: "toggle-door",
      title: "Show / hide the front door",
      group: "Plans",
      keys: keysFor("front-door"),
      run: actions.toggleDoor,
    });
  }

  // Conversations — the rail's Talk, reachable by name. `⌘J` opens
  // whichever one the pane leads with; these pick.
  if (actions.toggleDock) {
    commands.push({
      id: "toggle-dock",
      title: "Talk: show / hide the conversation",
      group: "Conversations",
      keys: keysFor("dock"),
      run: actions.toggleDock,
    });
  }
  if (actions.openConversation) {
    for (const c of deps.conversations ?? []) {
      commands.push({
        id: `conversation:${c.kind}`,
        title: `Discuss: ${c.label}`,
        group: "Conversations",
        detail:
          c.kind === deps.currentConversation ? "showing now" : c.detail,
        run: () => actions.openConversation!(c.kind),
      });
    }
  }
  if (actions.openChat) {
    for (const c of deps.chats ?? []) {
      commands.push({
        id: `chat:${c.id}`,
        title: `Open chat: ${c.title}`,
        group: "Conversations",
        run: () => actions.openChat!(c.id),
      });
    }
  }

  // The live session. A guest can always find it and get out of it here, with
  // no plan of their own open.
  if (deps.live) {
    const { joined, sharing, onOpenJoined, onLeave, onInvite, onStop, onJoin } = deps.live;
    const live = (id: string, title: string, run: () => void, detail?: string) =>
      commands.push({ id: `live:${id}`, title, detail, group: "Live session", run });
    if (joined) {
      live("show", "Show the live session", onOpenJoined, joined.title);
      live("leave", "Leave the live session", onLeave, joined.title);
    } else {
      live("join", "Join a live session…", onJoin, "Paste an invite link");
    }
    if (sharing !== null) {
      live("manage", "Manage the live session…", onInvite, "Who can join the plan you are sharing");
      live("stop", "Stop sharing", onStop, "Everyone else leaves the session");
    }
  }

  // Harness mode — enter from anywhere the palette opens; exit only when an
  // exit exists (a boot-entered flavor hides it, so the command must too).
  if (actions.enterHarness) {
    for (const h of deps.harnesses ?? []) {
      commands.push({
        id: `harness:${h.id}`,
        title: `Enter harness: ${h.name}`,
        group: "Surfaces",
        run: () => actions.enterHarness!(h.id),
      });
    }
  }
  if (deps.activeHarness && !deps.activeHarness.exitHidden && actions.exitHarness) {
    commands.push({
      id: "harness-exit",
      title: `Exit ${deps.activeHarness.name}`,
      detail: "Back to Redline",
      group: "Surfaces",
      run: actions.exitHarness,
    });
  }

  commands.push(
    {
      id: "snap-back",
      title: "Snap the layout back",
      group: "Layout",
      keys: keysFor("snap-back"),
      run: actions.snapBack,
    },
    {
      id: "toggle-sidebar",
      title: "Show / hide the sidebar",
      group: "Layout",
      keys: keysFor("pane-sidebar"),
      run: actions.toggleSidebar,
    },
      {
        id: "toggle-discussion",
        title: "Show / hide the discussion pane",
        group: "Layout",
        keys: keysFor("pane-discussion"),
        run: actions.toggleDiscussion,
      },
      {
        id: "toggle-terminal",
        title: "Show the terminals",
        group: "Layout",
        run: actions.toggleTerminal,
      },
    {
      id: "zoom-reset",
      title: "Reset the zoom",
      group: "Layout",
      keys: keysFor("zoom-reset"),
      run: actions.zoomReset,
    },
  );

  for (const t of deps.themes) {
    commands.push({
      id: `theme:${t.name}`,
      title: `Theme: ${t.label}`,
      group: "Appearance",
      detail: t.name === deps.currentTheme ? "current" : undefined,
      run: () => actions.setTheme(t.name),
    });
  }
  for (const f of deps.fonts) {
    commands.push({
      id: `font:${f.name}`,
      title: `Font: ${f.label}`,
      group: "Appearance",
      detail: f.name === deps.currentFont ? "current" : undefined,
      run: () => actions.setFont(f.name),
    });
  }

  commands.push({
    id: "replay-tour",
    title: "Replay the tour",
    group: "Help",
    run: actions.replayTour,
  });
  if (actions.togglePerfProbe) {
    commands.push({
      id: "perf-probe",
      title: deps.perfProbe ? "Stop the performance probe" : "Start the performance probe",
      detail: "Input latency and frame gaps, read at /v1/perf",
      group: "Help",
      run: actions.togglePerfProbe,
    });
  }

  return commands;
}
