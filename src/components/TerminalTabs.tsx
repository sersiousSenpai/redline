// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
import { dropListener } from "../lib/dropListener";
import {
  forwardRef,
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { homeDir } from "@tauri-apps/api/path";
import { usePersistedState } from "../theme/usePersistedState";
import { usePoll } from "../hooks/usePoll";
import {
  attachRepos,
  bumpMru,
  orderOpenRows,
  orderRepos,
  repoChoices,
  type TerminalRef,
} from "../lib/terminalMenu";
import {
  evenAt,
  gridShapeFor,
  gutters,
  normalizeFractions,
  putFractions,
  resizeAt,
  seedFromLegacyRatio,
  shapeKey,
  tileRects,
  TILE_HEADER_H,
  type FractionStore,
  type GridShape,
  type Gutter,
  type SizePx,
  type TileRect,
} from "../lib/tileGrid";
import { setTile as setTileSlot } from "../lib/tileSlots";
import { tileAtPoint, type TileBox } from "../lib/tilePolicy";
import { beginTerminalSwap } from "../lib/terminalSwap";
import { isAnswerInput } from "../lib/terminalInput";
import { beginMeasure, endMeasure } from "../workbench/perf";
import type { WallData } from "../workbench/model";
import { EMPTY_WALL, sameWall, type WallFrame } from "../workbench/wall";

export type { WallFrame } from "../workbench/wall";
import { rafCoalesce } from "../lib/raf";
import { isResizing, onResizeSession } from "../lib/resizeSession";
import { workSignal } from "../lib/termTitle";
import {
  ackForInput,
  attentionText,
  deriveTermState,
  effectiveAttention,
  isAgentComm,
  isLoud,
  loudOldestFirst,
  mergeAttention,
  mergeProcs,
  nextNeedsYou,
  putAck,
  SEEN_AFTER_MS,
  staleAcks,
  agentGone,
  agentLeft,
  agentPresence,
  type AgentPresence,
  type AttentionAck,
  type TermState,
} from "../lib/termState";
import { asksRetired, getAskingTerminals, setTerminalAsking, subscribeAskingTerminals } from "../lib/openAsks";
import type { TermAttention, TermProc } from "../types";
import { iconFor } from "../lib/repoIcon";
import { useRepoIcons } from "../hooks/useRepoIcons";
import type { LoudTerminal } from "../lib/attentionAlerts";
import type { ProjectOption } from "./ProjectPicker";
import { ErrorBoundary } from "./ErrorBoundary";
import {
  TerminalView,
  enqueuePtyOp,
  focusTerminalView,
} from "./TerminalView";
import { deliverToTerminal } from "../lib/terminalHandoff";
import { tauriHandoffDeps } from "../lib/terminalSeams";
import {
  TerminalTileHeader,
  type TerminalIdentity,
} from "./TerminalTileHeader";
import {
  TerminalMenuDataContext,
  type TerminalMenuData,
  type TileActions,
} from "./TerminalTileMenu";
import { TileGutter } from "./TileGutter";
// When terminals end with a quit and one has moved off its start directory,
// the old confirm (lazy: only a quit that needs it loads it).
const CloseConfirmModal = lazy(() => import("./CloseConfirmModal").then((m) => ({ default: m.CloseConfirmModal })));
// The quit dialog (PTY helper plan §5), loaded on the first quit that asks.
const QuitDialog = lazy(() => import("./QuitDialog").then((m) => ({ default: m.QuitDialog })));
// The tile ✕'s Terminate / Keep running ask: the wall close's own dialog,
// loaded only when a running terminal's tile is closed.
const CloseWallDialog = lazy(() => import("../workbench/CloseWallDialog").then((m) => ({ default: m.CloseWallDialog })));
import { quitAsk, type QuitAsk, type QuitSettings } from "../lib/quitFlow";
import { markAdopted } from "../lib/attachStagger";
import {
  adoptKept,
  readTerminalWorkspace,
  saveTerminalWorkspace,
  type LivePty,
  type TerminalWorkspace,
} from "../lib/terminalWorkspace";
import { noteTerminalClosed, noteTerminalInput, noteTerminalInterrupted } from "../lib/userStops";

interface Tab {
  id: string;
  /** cwd this tab's shell was spawned in (null = $HOME, resolved backend). */
  cwd: string | null;
  /** A convenience shell an older build auto-spawned into its dock; cleared
   *  the moment the user touches it. Nothing makes one any more. */
  placeholder?: boolean;
  /** A name the user gave it (the tile menu's Rename). */
  title?: string;
}

/** What the host shows about a terminal outside the wall: its state (one
 *  derivation, lib/termState) and the label its tile wears. */
export interface TerminalStatus {
  state: TermState;
  label: string;
  /** An agent holds the foreground (the fleet poll's last sample); absent
   *  until a sample has come in. Whether a kept session's CLI still runs. */
  agent?: boolean;
}

interface TerminalTabsProps {
  theme: string;
  /** The wall on screen: which terminals pane's tiles, focus, zoom and pins
   *  this one component shows (`wall`). A wall is a view over the terminals,
   *  not their owner: every terminal's view stays mounted whichever wall is
   *  shown, so changing `wallKey` re-points tiles in one render — no xterm
   *  is rebuilt and no PTY reattached. Null when no wall is on screen. */
  wallKey: string | null;
  /** The pane data behind `wallKey`. A change from outside (a reveal adding
   *  a tile, another wall taking one) is adopted; what this component changes
   *  itself goes back through `onWallChange`. */
  wall: WallData | null;
  onWallChange?: (wallKey: string, wall: WallData) => void;
  /** A terminal opened here (the tile menu's new terminal rows) needs a
   *  wall: the host places it — on this wall while it has room, else in a
   *  new tab — and the new wall data comes back through `wall`. */
  onPlaceTerminal?: (id: string) => void;
  onExtractTerminal?: (id: string, title?: string) => void;
  onTabsChange: (count: number) => void;
  /** The live terminal ids, whenever that SET changes (not on every cwd or
   *  title update). A host driving a specific terminal — the front door
   *  waiting on a plan it launched — needs to know when that one goes away,
   *  which a count can't tell it: close one and open another and the count
   *  never moved. */
  onTabIdsChange?: (ids: string[]) => void;
  /** A launch found terminals the helper kept running while Redline was
   *  closed and made them tabs again (and tombstones of the ones that
   *  exited meanwhile): the host rebinds their sessions. */
  onAdopted?: (list: readonly LivePty[]) => void;
  /** How many terminals need you (needs-you, or an unread your-turn) —
   *  the footer's "N need you" chip and the ⌘⇧J gate. */
  onNeedsYouChange?: (count: number) => void;
  /** Every terminal's state and label, whenever one changes: the host's tab
   *  dots, the sidebar's nested terminal rows and the close-a-wall prompt
   *  read these, so nothing outside the wall derives a state of its own. */
  onStatesChange?: (states: ReadonlyMap<string, TerminalStatus>) => void;
  /** No wall is on screen, so no tile is really visible: the fleet poll
   *  and its `lsof` stop, and a terminal's output counts as unseen. */
  collapsed: boolean;
  /** Notified whenever the focused terminal changes. The host (App) uses this
   *  to route post-submit PTY injects and cwd-follow polling to whichever
   *  terminal the reviewer is currently watching. Best-effort: a "wrong" tile
   *  is still strictly better than the alternative of no inject at all. */
  onActiveTabChange?: (id: string) => void;
  /** Each terminal's repo, whenever one moves: the root its folder resolves
   *  to, read by the fleet poll, so the host runs no `lsof` loop of its own.
   *  A shell in the home folder is in none and is left out. */
  onRepos?: (repos: ReadonlyMap<string, string>) => void;
  /** Terminals whose foreground the host must hear about even while no wall
   *  is on screen: launches waiting on their plan, whose agent may die
   *  before it ever speaks (LAST2). The fleet poll keeps sampling while any
   *  of them is open. */
  watchIds?: readonly string[];
  /** Every process sample (`pty_procs`) the fleet poll takes, with when: the
   *  host reads a waiting launch's agent leaving from it, with no `lsof` of
   *  its own. */
  onProcs?: (rows: readonly TermProc[], at: number) => void;
  /** Terminals whose `claude` is currently held awaiting review. Each
   *  such terminal gets its own "plan intercepted by redline" strip inside
   *  its tile, so the grid shows the truth per tile. */
  heldTerminalIds?: ReadonlySet<string>;
  /** What each held terminal is stopped on, by tab id — the plan's title. The
   *  tile menu names it, so a row says which piece of work that terminal is,
   *  not just where it is. */
  heldPlanTitles?: ReadonlyMap<string, string>;
  /** Recent repo directories for the tile menu's NEW TERMINAL IN section. The
   *  same list the drafter's launch picker uses. */
  projectOptions?: readonly ProjectOption[];
  /** Which session each terminal belongs to, as the tile menu groups them:
   *  `others` names the session of every terminal that is not the set on
   *  screen's ("Other sessions"; picking one moves it here). Absent, every
   *  terminal is this session's. */
  others?: ReadonlyMap<string, string>;
  /** Agent terminals and the session each runs (fork / resume). */
  agentSessions?: ReadonlyMap<string, string>;
  /** Session PTYs are reached through Agent → CLI, never inserted into a free wall. */
  boundTerminalIds?: readonly string[];
  /** The tile menu's Fork / Resume for an agent terminal. */
  onSessionAction?: (kind: "fork" | "resume", terminalId: string) => void;
  /** An Agent pane's CLI view: this one terminal alone, filling the
   *  layer, with no tile header or gutters — the session's own PTY in its
   *  pane. A view, like a zoom: no shell is spawned or killed, the
   *  wall's tiles are left exactly as they were, and every other terminal
   *  stays mounted underneath (display:none). An id that isn't open is
   *  ignored. */
  solo?: string | null;
  /** Several walls on screen at once (W5, D7): the one layer spans them
   *  all, and this wall — the one the component works on, `wallKey` — sits
   *  in `frame`, fractions of the layer. Absent, it fills the layer. */
  frame?: WallFrame | null;
  /** The other walls on screen, each at its own frame: their tiles show
   *  live, laid out by the same grid, and a press on one makes that wall
   *  this one (`onPeerFocus`), so every gesture still works on one wall. A
   *  terminal is on one wall only, so no view ever moves to a new parent. */
  peers?: readonly PeerWall[];
  onPeerFocus?: (wallKey: string) => void;
}

/** Another wall on screen beside this one. */
export interface PeerWall {
  key: string;
  tiles: readonly string[];
  zoomed: string | null;
  frame: WallFrame;
}

const FULL_FRAME: WallFrame = { left: 0, top: 0, width: 1, height: 1 };

/** `r` (fractions of a wall) as fractions of the layer the wall sits in. */
function inFrame<T extends { left: number; top: number; width: number; height: number }>(r: T, f: WallFrame): T {
  return { ...r, left: f.left + r.left * f.width, top: f.top + r.top * f.height, width: r.width * f.width, height: r.height * f.height };
}

// The tile cap is the workbench's (`MAX_WALL_TILES`): a full wall opens a
// new tab instead of giving a tile away. The shape math handles any n
// (tested to n=24), the shared graphics allocator (TerminalView) gives tiles
// past its ceiling xterm's DOM renderer, and `MAX_STORED_SHAPES` covers the
// spread of `n@rowsxcols` keys.

/** How many repos the menu offers and how deep the click-order memory runs. */
const MAX_MENU_REPOS = 12;

/** How many evictions the menu's "put that back" ordering remembers. */
const MAX_UNTILED_MRU = 32;

/** Pointer travel before a press on a header or shelf chip becomes a drag —
 *  under it, the press is the chip's ordinary click. */
const DRAG_THRESHOLD_PX = 4;

/** The fleet poll's tick: every visible tile's live cwd (a kernel read per
 *  shell, no fork) and the process sample. Twelve seconds, and only while
 *  the dock is open: a label that follows a `cd` a few seconds late costs
 *  nothing, and the events that matter (a tile shown, the focus moved, the
 *  menu opened) sample at once. */
const FLEET_POLL_MS = 12_000;

/** How often `pty_procs` samples every terminal's foreground program and
 *  ports — the one fork left, a system-wide `lsof` of listening sockets
 *  (perf-budget rule 5) — every fleet tick, while tiles are on screen. */
const PROCS_POLL_MS = FLEET_POLL_MS;

/** The intercept strip. Text can't be injected into the held PTY, so this fakes
 *  one line of terminal output: terminal bg + mono font + matching padding so
 *  it sits on the glyph grid and reads as native output. Click-through, so the
 *  shell underneath stays usable. Pinned to the bottom of whichever tile hosts
 *  the held terminal — the tile wrapper is `position: absolute`, so it is the
 *  containing block. */
function InterceptStrip() {
  return (
    <div
      aria-hidden
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        bottom: 0,
        zIndex: 20,
        pointerEvents: "none",
        background: "var(--color-paper)",
        fontFamily: "var(--font-mono)",
        fontSize: 13,
        lineHeight: "18px",
        padding: "2px 8px",
        color: "var(--color-warning)",
        whiteSpace: "pre",
        overflow: "hidden",
      }}
    >
      {"── plan intercepted by redline ──"}
    </div>
  );
}

/** Imperative handle so the host (App) can drive terminal selection — used by
 *  the reverse of linked navigation: clicking a folder tab focuses the
 *  terminal that lives in that folder. */
export interface TerminalTabsHandle {
  /** Flash a one-shot ring around a terminal's tile. `selectTab` puts the
   *  right tile under the focus ring; on a wall of fourteen that is not
   *  always where the eye is. Purely decorative — a no-op for an id that
   *  isn't open, or isn't currently tiled. */
  hailTerminal: (id: string) => void;
  /** Open a fresh terminal in `cwd` and return its id so the host can drive
   *  it (e.g. "Restore plan session" writes `claude --resume …` into it).
   *  cwd null → backend resolves to $HOME. The PTY spawns and the shell
   *  runs whether or not a wall shows it (every terminal's `<TerminalView>`
   *  stays mounted; one off the wall is `display:none`): where it shows is
   *  the host's call, through the workbench (`revealTerminal`). */
  openSessionTerminal: (cwd: string | null) => string;
  /** ⌘⇧J: the next terminal that needs you, across every session — the one
   *  visited longest ago (lib/termState), so each press lands on the next and
   *  the visit is recorded — or null when nothing does. The host selects its
   *  session, then its Agent tab or its wall and tile, and hails it. */
  nextNeedsYou: () => string | null;
  /** Hand a terminal's view the caret (a jump to a tile already on screen
   *  has no reveal transition to do it). */
  focusTerminal: (id: string) => void;
  /** Terminate terminals (a closed wall's, when the user says so): each
   *  shell is killed and its tile, wherever it is on screen, collapses. */
  closeTerminals: (ids: readonly string[]) => void;
  /** Which of `ids` are still running anything, sampled NOW (one
   *  `pty_procs` read, whatever the fleet poll last saw): a shell's
   *  foreground is only known once sampled, and closing a wall must never
   *  end a process it merely had not looked at. A terminal with no sample
   *  counts as running; only an idle shell or an exited process does not. */
  runningNow: (ids: readonly string[]) => Promise<string[]>;
  /** ⌘D in a wall: a new tile, in the focused tile's directory, placed by
   *  the host's rule (this wall while it has room, a new tab once full). */
  addTileHere: () => void;
  /** ⌘⇧↩ in a wall: zoom the focused tile, or put a zoomed one back. */
  toggleZoomFocused: () => void;
}

/** Trailing-slash-insensitive path compare key. */
function normPath(p: string): string {
  return p.replace(/\/+$/, "") || "/";
}

/** The directory a terminal's label and repo mark describe — its live cwd,
 *  normalized — or null when that's `$HOME` or `/`.
 *
 *  A bare shell in either isn't in a project, so it gets the "zsh" label and no
 *  repo lookup at all: `$HOME` has no `.git`, so resolving it would hand the tab
 *  a monogram for the user's own account name. */
function tabProjectDir(
  dir: string | null | undefined,
  homePath: string | null,
): string | null {
  if (!dir) return null;
  const n = normPath(dir);
  if (n === "/" || (homePath !== null && n === homePath)) return null;
  return n;
}

/** A terminal's label: the basename of its project directory, or "zsh". */
function tabBaseLabel(dir: string | null): string {
  return dir === null ? "zsh" : dir.slice(dir.lastIndexOf("/") + 1) || "zsh";
}

/** `/Users/me/redline` → `~/redline`, so a tooltip stays readable. */
function tildeify(path: string, homePath: string | null): string {
  if (homePath && (path === homePath || path.startsWith(`${homePath}/`))) {
    return `~${path.slice(homePath.length)}`;
  }
  return path;
}

const pct = (v: number) => `${v * 100}%`;

// Owns the set of terminals and their lifecycle. Every terminal's
// <TerminalView> stays mounted (shells + scrollback persist); the ones shown
// are the TILES of the wall on screen — an ordered list of up to MAX_TILES
// terminal ids arranged by lib/tileGrid into a resizable grid. A wall is a
// terminals pane's data (`wall`, keyed `wallKey`): changing which wall, or
// which terminal a tile shows, is purely a view change — it never
// spawns-and-kills shells and never reattaches a PTY, so sessions and
// scrollback survive and one PTY has one attachment. Labels are
// project-aware: each terminal is named after its live cwd's basename,
// numbered per project in creation order ("redline 1, redline 2, zsh 1") —
// $HOME and / fall back to "zsh".
//
// Every tile carries its own 26px header (state badge, repo mark, label, ▾
// menu); the menu is the fleet's single inventory. Each terminal has a
// derived state (lib/termState) the headers, the menu, the host's tab dots
// and sidebar rows all read. Nothing is ever taken off a wall on its own: a
// tile changes only when the user (or the host, on the user's behalf) asks.
//
// Memoized: an unrelated App state change must not walk the whole terminal
// fleet's tree.
export const TerminalTabs = memo(
  forwardRef<TerminalTabsHandle, TerminalTabsProps>(
  function TerminalTabs(
    {
      theme,
      wallKey,
      wall,
      onWallChange,
      onPlaceTerminal,
      onExtractTerminal,
      onTabsChange,
      onTabIdsChange,
      onAdopted,
      onNeedsYouChange,
      onStatesChange,
      collapsed,
      onActiveTabChange,
      onRepos,
      watchIds,
      onProcs,
      heldTerminalIds,
      heldPlanTitles,
      projectOptions,
      others,
      agentSessions,
      boundTerminalIds,
      onSessionAction,
      solo = null,
      frame = null,
      peers,
      onPeerFocus,
    }: TerminalTabsProps,
    ref,
  ) {
  const [initialWorkspace] = useState<TerminalWorkspace>(
    () => readTerminalWorkspace() ?? { tabs: [] },
  );
  const [tabs, setTabsState] = useState<Tab[]>(initialWorkspace.tabs);
  const tabsRef = useRef(tabs);
  // Imperative launch/restore can open several terminals before React renders.
  // Keep refs current at the mutation, so two launches cannot overwrite one
  // another's tab.
  const setTabs = useCallback((next: Tab[] | ((prev: Tab[]) => Tab[])) => {
    const value = typeof next === "function" ? next(tabsRef.current) : next;
    tabsRef.current = value;
    setTabsState(value);
  }, []);

  // ── The wall on screen ────────────────────────────────────────────────────
  //
  // Local mirrors of the wall's four values, so a gesture paints in the frame
  // it happens in and successive imperative operations read what the last one
  // wrote. What THIS component changes marks the wall dirty and goes back to
  // the host after the commit (`onWallChange`); what the host changes (a new
  // `wall` object that differs from ours, or another `wallKey`) is adopted
  // during render, so the commit that brings it is the one that paints it.
  const known = (ids: readonly string[]) => ids.filter((id) => tabsRef.current.some((t) => t.id === id));
  const firstWall = wall ?? EMPTY_WALL;
  const [tiles, setTilesState] = useState<readonly string[]>(() => known(firstWall.tiles));
  const tilesRef = useRef(tiles);
  const dirtyRef = useRef(false);
  const setTiles = useCallback((next: readonly string[]) => {
    dirtyRef.current = true;
    tilesRef.current = next;
    setTilesState(next);
  }, []);
  const [focusedTile, setFocusedTileState] = useState(firstWall.focus);
  const setFocusedTile = useCallback((next: number) => {
    dirtyRef.current = true;
    setFocusedTileState(next);
  }, []);
  // One tile temporarily taking the whole wall (menu row / header
  // double-click). Stored as the terminal id and DERIVED against `tiles`, so
  // a closed terminal can never leave the wall stuck zoomed.
  const [zoomedId, setZoomedIdState] = useState<string | null>(firstWall.zoomed);
  const setZoomedId = useCallback((next: string | null | ((prev: string | null) => string | null)) => {
    dirtyRef.current = true;
    setZoomedIdState(next);
  }, []);
  // Tiles pinned on this wall: the user's own "keep this here".
  const [pinned, setPinnedState] = useState<ReadonlySet<string>>(() => new Set(firstWall.pinned));
  const pinnedRef = useRef(pinned);
  pinnedRef.current = pinned;
  const setPinned = useCallback((next: (prev: ReadonlySet<string>) => ReadonlySet<string>) => {
    dirtyRef.current = true;
    setPinnedState(next);
  }, []);

  const [adopted, setAdopted] = useState<{ key: string | null; wall: WallData | null }>({ key: wallKey, wall });
  if (adopted.key !== wallKey || adopted.wall !== wall) {
    const keyChanged = adopted.key !== wallKey;
    setAdopted({ key: wallKey, wall });
    const incoming = wall ?? EMPTY_WALL;
    const local: WallData = { tiles: [...tiles], focus: focusedTile, zoomed: zoomedId, pinned: [...pinned] };
    if (keyChanged || !sameWall(incoming, local)) {
      // `wb:terminal-swap` runs from here to the first frame painted with
      // the new wall (`beginTerminalSwap`, in the layout effect below).
      if (keyChanged && wallKey !== null) beginMeasure("wb:terminal-swap");
      const nextTiles = known(incoming.tiles);
      tilesRef.current = nextTiles;
      setTilesState(nextTiles);
      setFocusedTileState(incoming.focus);
      setZoomedIdState(incoming.zoomed);
      setPinnedState(new Set(incoming.pinned));
      dirtyRef.current = false;
    }
  }
  // The swap's frame: hold the tiles' fits and show work until it has
  // painted, then end the measure (lib/terminalSwap).
  const swapKeyRef = useRef(wallKey);
  useLayoutEffect(() => {
    if (swapKeyRef.current === wallKey) return;
    swapKeyRef.current = wallKey;
    if (wallKey !== null) beginTerminalSwap(() => endMeasure("wb:terminal-swap"));
  }, [wallKey]);

  // Local answers to the agents' attention transitions (lib/termState):
  // typed into, interrupted, read. Persisted with the tabs so a reload
  // doesn't relight every your-turn already read.
  const [acks, setAcksState] = useState<ReadonlyMap<string, AttentionAck>>(
    () => new Map(Object.entries(initialWorkspace.acks ?? {})),
  );
  const acksRef = useRef(acks);
  const setAcks = useCallback(
    (
      next: (
        prev: ReadonlyMap<string, AttentionAck>,
      ) => ReadonlyMap<string, AttentionAck>,
    ) => {
      const value = next(acksRef.current);
      if (value === acksRef.current) return;
      acksRef.current = value;
      setAcksState(value);
    },
    [],
  );
  const workspaceRef = useRef<TerminalWorkspace>(initialWorkspace);
  workspaceRef.current = {
    tabs,
    ...(acks.size ? { acks: Object.fromEntries(acks) } : {}),
  };
  useEffect(() => {
    saveTerminalWorkspace(workspaceRef.current);
  }, [tabs, acks]);
  useEffect(() => {
    const save = () => saveTerminalWorkspace({
      ...workspaceRef.current,
      tabs: tabsRef.current,
    });
    window.addEventListener("pagehide", save);
    return () => {
      window.removeEventListener("pagehide", save);
      save();
    };
  }, []);
  const [detached, setDetached] = useState<LivePty[]>([]);
  const [recoveryError, setRecoveryError] = useState<string | null>(null);
  const [recovering, setRecovering] = useState(false);
  // A launch with no tabs to restore (a quit, not a reload) first asks the
  // terminal helper what it kept running: those become the tabs again, and
  // until it has answered the host hears no tab list, so `prune` never
  // takes a kept terminal's tiles and owner away in between.
  const [adopting, setAdopting] = useState(initialWorkspace.tabs.length === 0);
  const onAdoptedRef = useRef(onAdopted);
  onAdoptedRef.current = onAdopted;
  useEffect(() => {
    let gone = false;
    const owned = new Set(tabsRef.current.map((tab) => tab.id));
    const settle = () => { if (!gone) setAdopting(false); };
    // A helper that never answers must not hold the host's list back.
    const giveUp = window.setTimeout(settle, 3000);
    void invoke<LivePty[]>("pty_list").then((list) => {
      if (gone) return;
      const adopt = owned.size === 0 ? adoptKept(list, owned) : [];
      if (adopt.length) {
        markAdopted(adopt.map((t) => t.id));
        setTabs((prev) => [...prev, ...adopt.filter((t) => !prev.some((p) => p.id === t.id))]);
      }
      if (adopt.length || list.some((p) => p.exit !== undefined)) onAdoptedRef.current?.(list);
      const adopted = new Set(adopt.map((t) => t.id));
      setDetached(list.filter((pty) => pty.alive && !owned.has(pty.id) && !adopted.has(pty.id)));
    }).catch(() => {
      if (!gone) setRecoveryError("Couldn't check for detached terminals.");
    }).finally(() => {
      window.clearTimeout(giveUp);
      settle();
    });
    return () => { gone = true; window.clearTimeout(giveUp); };
  }, [setTabs]);
  const [fractionStore, setFractionStore] = usePersistedState<FractionStore>(
    "redline.terminalGrid.fractions",
    {},
    // A gutter drag commits once per release; the debounce batches the
    // localStorage writes off the interaction.
    { debounceMs: 250 },
  );
  // Most-recently-evicted terminals lead the menu's off-wall rows, so "put
  // that back" after re-pointing a tile is one click.
  const [untiledMru, setUntiledMru] = useState<readonly string[]>([]);
  // Click order for the menu's repo rows: the repo you opened a terminal in
  // last leads, ahead of the host's own recency order.
  const [recentDirs, setRecentDirs] = usePersistedState<string[]>(
    "redline.terminalPane.recentDirs",
    [],
  );
  const [unseen, setUnseen] = useState<Set<string>>(() => new Set());
  // A quit that has something to say (lib/quitFlow): the dialog's content.
  const [quitting, setQuitting] = useState<QuitAsk | null>(null);
  // A quit that ends terminals one of which has moved off its start dir.
  const [confirmEnd, setConfirmEnd] = useState(false);

  // Clamp at READ time, not in an effect: an effect would give one render
  // where focusedId is undefined and onActiveTabChange(undefined) would reach
  // App's setActiveTermId, which routes post-submit PTY injects.
  const focusIdx = Math.max(0, Math.min(focusedTile, tiles.length - 1));
  const focusedId = tiles[focusIdx] as string | undefined;
  const zoomed = zoomedId !== null && tiles.includes(zoomedId) ? zoomedId : null;
  // Derived against `tabs`, like the zoom: a closed terminal can never leave
  // the layer showing nothing.
  const soloId = solo !== null && tabs.some((t) => t.id === solo) ? solo : null;
  const zoomedRef = useRef(zoomed);
  zoomedRef.current = zoomed;

  // What this component changed goes back to the host, once per commit.
  useEffect(() => {
    if (!dirtyRef.current || wallKey === null) return;
    dirtyRef.current = false;
    onWallChange?.(wallKey, {
      tiles: [...tiles],
      focus: focusIdx,
      zoomed,
      pinned: tiles.filter((id) => pinned.has(id)),
    });
  }, [tiles, focusIdx, zoomed, pinned, wallKey, onWallChange]);

  const paneContainerRef = useRef<HTMLDivElement | null>(null);
  // This wall's box in the layer (all of it, unless walls sit side by side).
  const wallBoxRef = useRef<HTMLDivElement | null>(null);
  // Tile wrappers keyed by terminal ID, not index — the live drag path and the
  // hover outline write styles through this map without a render.
  const tileElsRef = useRef(new Map<string, HTMLElement>());
  const focusIdxRef = useRef(focusIdx);
  focusIdxRef.current = focusIdx;
  const extractRef = useRef(onExtractTerminal);
  extractRef.current = onExtractTerminal;
  const onPlaceRef = useRef(onPlaceTerminal);
  onPlaceRef.current = onPlaceTerminal;
  const sessionActionRef = useRef(onSessionAction);
  sessionActionRef.current = onSessionAction;

  // ── Grid geometry ─────────────────────────────────────────────────────────

  const [containerSize, setContainerSize] = useState<SizePx>({
    width: 0,
    height: 0,
  });
  useEffect(() => {
    const el = paneContainerRef.current;
    if (!el) return;
    const read = rafCoalesce(() => {
      // The grid must never reshape mid-drag — that teleports every tile
      // under the pointer. The session-end edge below recomputes once.
      if (isResizing()) return;
      const r = el.getBoundingClientRect();
      setContainerSize((prev) =>
        prev.width === r.width && prev.height === r.height
          ? prev
          : { width: r.width, height: r.height },
      );
    });
    const ro = new ResizeObserver(() => read());
    ro.observe(el);
    read();
    const off = onResizeSession((active) => {
      if (!active) read();
    });
    return () => {
      ro.disconnect();
      read.cancel();
      off();
    };
  }, []);

  // The current shape, with hysteresis against its own previous value so a
  // 2px container change can't flip the arrangement.
  const shapeRef = useRef<GridShape | null>(null);
  // This wall's own box: the layer's, or its frame of it (W5's walls side
  // by side). The grid shapes to it.
  const wallFrame = frame ?? FULL_FRAME;
  const frameRef = useRef(wallFrame);
  frameRef.current = wallFrame;
  const wallSize = useMemo<SizePx>(
    () => ({ width: containerSize.width * wallFrame.width, height: containerSize.height * wallFrame.height }),
    [containerSize, wallFrame.width, wallFrame.height],
  );
  const shape = useMemo(() => {
    const next = gridShapeFor(tiles.length, wallSize, {
      current: shapeRef.current ?? undefined,
    });
    shapeRef.current = next;
    return next;
  }, [tiles.length, wallSize]);

  // One-time lazy migration of the legacy two-pane split ratio. The old key
  // stays in place and is never written again (rollback safety).
  useEffect(() => {
    let legacy: unknown = null;
    try {
      const raw = localStorage.getItem("redline.terminalPane.splitRatio");
      legacy = raw === null ? null : JSON.parse(raw);
    } catch {
      /* no legacy ratio */
    }
    setFractionStore((prev) => seedFromLegacyRatio(prev, legacy));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const gridKey = shapeKey(shape);
  const fractions = useMemo(
    () => normalizeFractions(shape, fractionStore[gridKey]),
    [shape, fractionStore, gridKey],
  );
  const fractionsRef = useRef(fractions);
  fractionsRef.current = fractions;
  const rects = useMemo(() => tileRects(shape, fractions), [shape, fractions]);
  const gutterList = useMemo(
    () => gutters(shape, fractions, wallSize),
    [shape, fractions, wallSize],
  );
  // The other walls on screen, each laid out by the same grid rules at its
  // own size; which wall each of their terminals is on.
  const peerTiles = useMemo(() => {
    const out = new Map<string, { key: string; rect: TileRect | null; zoomed: boolean; frame: WallFrame }>();
    for (const peer of peers ?? []) {
      const size = { width: containerSize.width * peer.frame.width, height: containerSize.height * peer.frame.height };
      const peerShape = gridShapeFor(peer.tiles.length, size);
      const peerRects = tileRects(peerShape, normalizeFractions(peerShape, fractionStore[shapeKey(peerShape)]));
      peer.tiles.forEach((id, i) => {
        if (tiles.includes(id)) return;
        const zoomedHere = peer.zoomed === id;
        out.set(id, { key: peer.key, rect: peer.zoomed && !zoomedHere ? null : (peerRects[i] ?? null), zoomed: zoomedHere, frame: peer.frame });
      });
    }
    return out;
  }, [peers, containerSize, fractionStore, tiles]);
  const peerIdsRef = useRef(peerTiles);
  peerIdsRef.current = peerTiles;

  // The live drag path: position every tile wrapper directly, keyed by ID.
  // With each header INSIDE its wrapper, nothing outside a wrapper needs
  // moving — a drag frame is these style writes and no React render, no DOM
  // queries. Don't snap to integer px: the gutter's 1px rule papers over any
  // sub-pixel seam.
  const applyRects = useCallback((rs: readonly TileRect[]) => {
    const els = tileElsRef.current;
    const ids = tilesRef.current;
    const f = frameRef.current;
    for (const raw of rs) {
      const el = els.get(ids[raw.index]);
      if (!el) continue;
      const r = inFrame(raw, f);
      el.style.left = pct(r.left);
      el.style.top = pct(r.top);
      el.style.width = pct(r.width);
      el.style.height = pct(r.height);
    }
  }, []);

  const handleGutterLive = useCallback(
    (g: Gutter, pos: number) => {
      const s = shapeRef.current;
      if (!s) return;
      applyRects(tileRects(s, resizeAt(s, fractionsRef.current, g, pos)));
    },
    [applyRects],
  );
  const handleGutterCommit = useCallback(
    (g: Gutter, pos: number) => {
      const s = shapeRef.current;
      if (!s) return;
      const f = resizeAt(s, fractionsRef.current, g, pos);
      setFractionStore((prev) => putFractions(prev, shapeKey(s), f));
    },
    [setFractionStore],
  );
  const handleGutterEven = useCallback(
    (g: Gutter) => {
      const s = shapeRef.current;
      if (!s) return;
      const f = evenAt(s, fractionsRef.current, g);
      setFractionStore((prev) => putFractions(prev, shapeKey(s), f));
    },
    [setFractionStore],
  );

  // ── Unseen tracking ───────────────────────────────────────────────────────

  // Drop `id` from the unseen set (it's now on screen / chosen).
  const clearUnseen = (id: string) =>
    setUnseen((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });

  // Stable handler for the memoized TerminalView fleet: re-identities only
  // when the visible set / collapse change, which is exactly when its
  // visibility test should be re-evaluated.
  const handleActivity = useCallback(
    (id: string) => {
      const visibleNow = tiles.includes(id) || peerIdsRef.current.has(id);
      if (!visibleNow || collapsed) {
        setUnseen((prev) => {
          if (prev.has(id)) return prev;
          const next = new Set(prev);
          next.add(id);
          return next;
        });
      }
    },
    [tiles, collapsed],
  );

  // ── Terminal state (lib/termState) ───────────────────────────────────────

  // The agents' own word on each terminal: the latest `term-attention` per
  // terminal, seeded from the daemon's snapshot so a reload (or a dock that
  // mounted late) starts from the truth. Listener first, snapshot second —
  // `mergeAttention` keeps the newer `at` whichever lands last.
  const [attention, setAttention] = useState<ReadonlyMap<string, TermAttention>>(
    () => new Map(),
  );
  const [attentionReady, setAttentionReady] = useState(false);
  const attentionRef = useRef(attention);
  attentionRef.current = attention;
  useEffect(() => {
    let gone = false;
    let unlisten: (() => void) | undefined;
    void listen<TermAttention>("term-attention", (e) => {
      setAttention((prev) => mergeAttention(prev, [e.payload]));
    })
      .then((u) => {
        if (gone) dropListener(u);
        else unlisten = u;
      })
      .catch(() => {});
    void invoke<TermAttention[]>("term_attention_snapshot")
      .then((rows) => {
        if (!gone && Array.isArray(rows)) {
          setAttention((prev) => mergeAttention(prev, rows));
        }
      })
      .catch(() => {})
      // The states it reports wait for the snapshot: until then a reload
      // would paint every agent that needs you as idle.
      .finally(() => {
        if (!gone) setAttentionReady(true);
      });
    return () => {
      gone = true;
      if (unlisten) dropListener(unlisten);
    };
  }, []);

  // What each terminal is running and serving, for hidden terminals too (an
  // untiled terminal's OSC title never updates — its bytes aren't parsed).
  // A sample that finds the shell back in the foreground also retires a
  // working or needs-you older than it: the agent that reported it has
  // exited. Sampled by the fleet poll (see "Live cwds").
  const [procs, setProcs] = useState<ReadonlyMap<string, TermProc>>(
    () => new Map(),
  );
  // Which terminals the samples have seen an agent in front of, and which
  // have since seen it leave (`agentPresence`): a killed agent's terminal
  // reads exited whatever its last hook was.
  const [presence, setPresence] = useState<ReadonlyMap<string, AgentPresence>>(() => new Map());
  const onProcsRef = useRef(onProcs);
  onProcsRef.current = onProcs;
  const sampleProcs = async (): Promise<TermProc[] | null> => {
    const sampledAt = Date.now();
    const rows = await invoke<TermProc[]>("pty_procs");
    if (!Array.isArray(rows)) return null;
    onProcsRef.current?.(rows, sampledAt);
    setProcs((prev) => mergeProcs(prev, rows));
    setPresence((prev) => agentPresence(prev, rows, attentionRef.current, sampledAt));
    const stale = staleAcks(attentionRef.current, acksRef.current, rows, sampledAt);
    if (stale.length) {
      setAcks((prev) =>
        stale.reduce((next, [id, ack]) => putAck(next, id, ack), prev),
      );
    }
    return rows;
  };

  // Terminals whose process has exited. They stay on the wall showing
  // "[process exited]" until closed.
  const [exited, setExited] = useState<ReadonlySet<string>>(() => new Set());
  const exitedRef = useRef(exited);
  exitedRef.current = exited;
  const handleExit = useCallback((id: string) => {
    // Keep the terminal around so the user sees "[process exited]"; they
    // close it from its tile or the menu.
    setExited((prev) => (prev.has(id) ? prev : new Set(prev).add(id)));
  }, []);

  // Typing answers a needs-you and reads a your-turn (`ackForInput`); Esc or
  // Ctrl-C interrupts the agent, which no hook will ever report.
  const ackInput = useCallback(
    (id: string, interrupt: boolean) => {
      const entry = attentionRef.current.get(id);
      if (!entry) return;
      setAcks((prev) => {
        const ack = ackForInput(entry, prev.get(id), interrupt);
        return ack ? putAck(prev, id, ack) : prev;
      });
    },
    [setAcks],
  );

  // Keystrokes claim a placeholder shell; only an answer acknowledges what
  // an agent asked (`isAnswerInput`: navigation and mouse reports don't).
  const handleUserInput = useCallback((id: string) => {
    if (!tabsRef.current.some((tab) => tab.id === id && tab.placeholder)) return;
    setTabs((prev) => prev.map((tab) => tab.id === id ? { ...tab, placeholder: false } : tab));
  }, [setTabs]);

  const handleUserData = useCallback((id: string, data: string) => {
    // `exit` / Ctrl-D end the session on purpose (lib/userStops).
    noteTerminalInput(id, data);
    // An answer typed into the terminal answers the dialog an Agent pane
    // was holding up as needing you (`lib/openAsks`).
    if (isAnswerInput(data)) setTerminalAsking(id, false);
    // Typing into a shell an agent left is the reviewer using it: no
    // longer an agent that stopped.
    setPresence((prev) => {
      const cur = prev.get(id);
      if (!cur || cur.leftAt === null) return prev;
      const next = new Map(prev);
      next.set(id, { agent: false, leftAt: null });
      return next;
    });
    if (isAnswerInput(data)) ackInput(id, false);
  }, [ackInput]);

  const handleInterrupt = useCallback(
    (id: string) => {
      ackInput(id, true);
      // An Esc on a held plan cancels it: the detach that follows is a
      // decision, not a crash (lib/autoResume).
      noteTerminalInterrupted(id);
      // No hook reports an interrupt. The dock has cleared its own badge
      // above; the daemon clears it for everything else that reads
      // `term-attention` — the sidebar's rows, the conversation's turn.
      void invoke("term_attention_interrupted", { terminalId: id }).catch(() => {});
    },
    [ackInput],
  );

  // Last window title each terminal announced (OSC 0/2) — "what is running in
  // here", for the tile menu. Stable identity, and it bails when the title
  // is unchanged, so a shell that rewrites the same title on every prompt costs
  // no render. Titles only arrive for terminals xterm has actually parsed: a
  // hidden one's bytes are stashed unparsed, so its title lands when shown.
  const [termTitles, setTermTitles] = useState<Map<string, string>>(
    () => new Map(),
  );
  const handleTitle = useCallback((id: string, title: string) => {
    setTermTitles((prev) => {
      if (prev.get(id) === title) return prev;
      const next = new Map(prev);
      next.set(id, title);
      return next;
    });
  }, []);

  // Clicking into a terminal focuses the tile that shows it. One stable
  // callback for the whole fleet — TerminalView hands back its id.
  const handlePaneFocus = useCallback((id: string) => {
    const i = tilesRef.current.indexOf(id);
    if (i !== -1) setFocusedTile(i);
  }, []);

  // Whether this window holds the user's attention at all — a your-turn can
  // only be READ while it does.
  const [windowFocused, setWindowFocused] = useState(() => document.hasFocus());
  useEffect(() => {
    const on = () => setWindowFocused(true);
    const off = () => setWindowFocused(false);
    window.addEventListener("focus", on);
    window.addEventListener("blur", off);
    return () => {
      window.removeEventListener("focus", on);
      window.removeEventListener("blur", off);
    };
  }, []);

  useEffect(() => {
    onTabsChange(tabs.length);
  }, [tabs.length, onTabsChange]);

  // Keyed on the joined ids, not on `tabs`: that array's identity churns on
  // every cwd poll and title change, and re-firing this on all of those would
  // hand the host a new array to diff many times a second.
  const tabIdKey = tabs.map((t) => t.id).join(",");
  useEffect(() => {
    if (adopting) return;
    onTabIdsChange?.(tabIdKey ? tabIdKey.split(",") : []);
  }, [tabIdKey, onTabIdsChange, adopting]);

  // A tile's view is genuinely seen once it's shown on a wall on screen.
  useEffect(() => {
    if (collapsed) return;
    setUnseen((prev) => {
      let changed = false;
      const next = new Set(prev);
      for (const vid of [...tiles, ...peerTiles.keys()]) {
        if (next.delete(vid)) changed = true;
      }
      return changed ? next : prev;
    });
  }, [tiles, peerTiles, collapsed]);

  // Notify the host whenever the focused terminal changes so post-submit PTY
  // injects and cwd-follow polling target the terminal being watched.
  // The solo terminal is the one being watched while it is shown alone.
  // With no wall on screen the last one watched stays the target.
  const watchedId = soloId ?? focusedId;
  useEffect(() => {
    if (watchedId) onActiveTabChange?.(watchedId);
  }, [watchedId, onActiveTabChange]);

  // ── Live cwds ─────────────────────────────────────────────────────────────

  // Live cwd per terminal, polled so labels follow the shell's `cd`. Spawn
  // cwd covers the gap until the first poll lands.
  const [liveCwds, setLiveCwds] = useState<Map<string, string>>(
    () => new Map(),
  );
  const [homePath, setHomePath] = useState<string | null>(null);
  const liveCwdsRef = useRef(liveCwds);
  liveCwdsRef.current = liveCwds;
  const homePathRef = useRef(homePath);
  homePathRef.current = homePath;
  useEffect(() => {
    void homeDir()
      .then((h) => setHomePath(normPath(h)))
      .catch(() => {});
  }, []);

  // Merge onto prior values so hidden terminals keep their last-known cwd.
  const mergeCwds = useCallback((entries: Iterable<[string, string]>) => {
    setLiveCwds((prev) => {
      let next: Map<string, string> | null = null;
      for (const [id, dir] of entries) {
        if (dir && prev.get(id) !== dir) {
          if (!next) next = new Map(prev);
          next.set(id, dir);
        }
      }
      return next ?? prev;
    });
  }, []);

  // The fleet poll: ONE clock for everything the wall reads from the OS
  // (perf-budget rule 5). Every tick reads every VISIBLE tile's cwd in one
  // batched `pty_cwds` — one `lsof` at any tile count. Every other tick also
  // runs `sampleProcs` (one `ps` + one listening-socket `lsof` for the whole
  // fleet); "every other" is measured in time, so a sample a `tiles` change
  // asks for between ticks never shifts that cadence. The host learns
  // each terminal's repo from these reads (`onRepos`) instead of running an
  // `lsof` loop of its own.
  //
  // Each read runs one at a time: on a loaded machine a slow scan must not
  // stack a second one behind it. The cwd read goes through usePoll; the
  // process scan keeps its own flag and runs beside it, never in front of it,
  // because its system-wide `lsof` is the read that crawls or hangs, and the
  // cwds are what the labels and each terminal's repo wait on. Paused
  // while the window is hidden and while the dock is collapsed — nothing it
  // reads is on screen. Hidden terminals keep their last-known label
  // and refresh the instant they're shown (a `tiles` change samples now) or
  // the menu opens (refreshAllCwds).
  const procsAtRef = useRef(-Infinity);
  const procsOutRef = useRef(false);
  const sampleFleetNow = usePoll(
    async () => {
      if (
        !procsOutRef.current &&
        Date.now() - procsAtRef.current >= PROCS_POLL_MS - FLEET_POLL_MS / 2
      ) {
        procsAtRef.current = Date.now();
        procsOutRef.current = true;
        void sampleProcs()
          .catch(() => {
            /* keep the last sample */
          })
          .finally(() => {
            procsOutRef.current = false;
          });
      }
      await invoke<Record<string, string>>("pty_cwds", { ids: [...tilesRef.current] })
        .then((map) => mergeCwds(Object.entries(map)))
        .catch(() => {
          /* keep last-known labels */
        });
    },
    collapsed ? null : FLEET_POLL_MS,
    { pauseWhenHidden: true, leading: false },
    [collapsed],
  );
  // A tile shown, the focus moved, or the dock opened: read now.
  useEffect(() => {
    if (!collapsed) sampleFleetNow();
  }, [tiles, focusedId, collapsed, sampleFleetNow]);
  // Collapsed (the workbench shows an agent as its Agent tab, no wall on
  // screen), the fleet poll sleeps — and an agent that died while it said
  // working or needs-you kept saying so in every row and in the top bar's
  // count (the re-walk's stale NEEDS YOU). While any terminal still claims
  // one, the process sample runs on the fleet cadence anyway, so the dead
  // one is retired (`staleAcks`) and reads exited.
  const sampleProcsRef = useRef(sampleProcs);
  sampleProcsRef.current = sampleProcs;
  // An agent in front counts too, whatever it last said: its death must
  // read exited (and stop its Agent pane) even when its last hook was the
  // CLI's idle reminder.
  const claimsActivity = useMemo(
    () => tabs.some((t) => {
      if (presence.get(t.id)?.agent) return true;
      // A launch waiting on its plan: its agent may die before it speaks.
      if (watchIds?.includes(t.id)) return true;
      const { kind } = effectiveAttention(attention.get(t.id), acks.get(t.id));
      return kind === "working" || kind === "needs-you";
    }),
    [tabs, attention, acks, presence, watchIds],
  );
  usePoll(
    async () => {
      if (procsOutRef.current) return;
      procsAtRef.current = Date.now();
      procsOutRef.current = true;
      await sampleProcsRef.current()
        .catch(() => {
          /* keep the last sample */
        })
        .finally(() => {
          procsOutRef.current = false;
        });
    },
    collapsed && claimsActivity ? FLEET_POLL_MS : null,
    { pauseWhenHidden: true, leading: false },
    [collapsed, claimsActivity],
  );

  // The menu is the fleet's only inventory, and a never-tiled terminal only
  // has its spawn cwd — refresh EVERY terminal (still one subprocess) when a
  // menu opens so its rows are accurate.
  const refreshAllCwds = () => {
    const ids = tabsRef.current.map((t) => t.id);
    void invoke<Record<string, string>>("pty_cwds", { ids })
      .then((map) => mergeCwds(Object.entries(map)))
      .catch(() => {});
  };

  // ── Derived render data (three memos, deliberately split) ────────────────

  // The project directory behind each terminal's label, in creation order.
  // Hoisted because `useRepoIcons` resolves per directory and a hook can't be
  // called from inside a useMemo callback.
  const tabDirs = useMemo(
    () => tabs.map((t) => tabProjectDir(liveCwds.get(t.id) ?? t.cwd, homePath)),
    [tabs, liveCwds, homePath],
  );
  // Cached per directory for the session, so this is a map read per render.
  const repoIcons = useRepoIcons(tabDirs);
  const reposKey = useMemo(
    () => JSON.stringify(tabs.flatMap((t, i) => {
      // Only a git checkout's own root: a folder inside one, or one not
      // looked up yet, would be taken for a repo and remembered as one.
      const found = repoIcons.get(tabDirs[i] ?? "");
      const repo = found?.git && homePath ? tabProjectDir(found.root, homePath) : null;
      return repo ? [[t.id, repo]] : [];
    })),
    [tabs, tabDirs, repoIcons, homePath],
  );
  useEffect(() => { onRepos?.(new Map(JSON.parse(reposKey) as [string, string][])); }, [reposKey, onRepos]);

  // What the memoized HEADERS render: one shared array + byId map, so a
  // header takes scalars plus the map and does an O(1) lookup — never a
  // freshly built per-tile object. Labels are numbered here in one pass over
  // the creation-ordered list, so header and menu can never disagree.
  const identity = useMemo(() => {
    const labelCounts = new Map<string, number>();
    const list: TerminalIdentity[] = tabs.map((t, i) => {
      const projectDir = tabDirs[i] ?? null;
      const base = tabBaseLabel(projectDir);
      const n = (labelCounts.get(base) ?? 0) + 1;
      labelCounts.set(base, n);
      const resolved =
        projectDir === null ? undefined : repoIcons.get(projectDir);
      // The mark says which repo, the label says which folder. Surface the
      // resolved root in the tooltip only when the two disagree — otherwise
      // it would just repeat the label back.
      const repoName = resolved?.name ?? "";
      return {
        id: t.id,
        label: t.title || `${base} ${n}`,
        icon: iconFor(resolved, base),
        repoRoot:
          resolved && repoName && repoName !== base
            ? tildeify(resolved.root, homePath)
            : undefined,
        dir: liveCwds.get(t.id) ?? t.cwd,
      };
    });
    return { list, byId: new Map(list.map((x) => [x.id, x])) };
  }, [tabs, tabDirs, repoIcons, liveCwds, homePath]);

  // What every terminal is doing — one derivation (lib/termState) that the
  // headers, the menu and the footer all read, so no two surfaces can
  // disagree about a terminal.
  // The cards an Agent pane holds open (a held AskUserQuestion fires no
  // Notification, so its hooks still say working): they need you too.
  const asking = useSyncExternalStore(subscribeAskingTerminals, getAskingTerminals);
  const termStates = useMemo(() => {
    const out = new Map<string, TermState>();
    for (const t of tabs) {
      const { kind, seen } = effectiveAttention(attention.get(t.id), acks.get(t.id));
      const proc = procs.get(t.id);
      out.set(
        t.id,
        deriveTermState({
          attention: kind,
          seen,
          held: heldTerminalIds?.has(t.id) ?? false,
          exited: exited.has(t.id),
          fgComm: proc?.fgComm ?? null,
          fgIsShell: proc?.fgIsShell ?? false,
          ports: proc?.ports ?? [],
          placeholder: !!t.placeholder,
          asking: asking.has(t.id),
          agentGone: agentGone(attention.get(t.id), acks.get(t.id)),
          agentLeft: agentLeft(presence.get(t.id), attention.get(t.id)),
        }),
      );
    }
    return out;
  }, [tabs, attention, acks, procs, heldTerminalIds, exited, asking, presence]);
  const statesRef = useRef(termStates);
  statesRef.current = termStates;
  // An open ask outlives its pane (`lib/openAsks`); what the terminal says
  // next retires it: a newer transition that is not a need, the PTY
  // exiting, its agent leaving.
  useEffect(() => {
    const gone = (id: string) => exited.has(id) || agentLeft(presence.get(id), attention.get(id)) || agentGone(attention.get(id), acks.get(id));
    for (const id of asksRetired(asking, attention, gone)) setTerminalAsking(id, false);
  }, [asking, attention, exited, presence, acks]);
  // Keyed on what the host reads, so an OSC title or a cwd tick that moved
  // no state and no label never reaches it.
  const agentInFront = (id: string): boolean | undefined => {
    const proc = procs.get(id);
    return proc ? !proc.fgIsShell && isAgentComm(proc.fgComm ?? null, attention.has(id)) : undefined;
  };
  const agentRef = useRef(agentInFront);
  agentRef.current = agentInFront;
  const statusKey = tabs.map((t) => `${t.id}\u0001${termStates.get(t.id) ?? "idle"}\u0001${identity.byId.get(t.id)?.label ?? ""}\u0001${agentInFront(t.id) ?? ""}`).join("\u0002");
  useEffect(() => {
    // Not before the daemon's snapshot has landed: until then a terminal's
    // state is its process sample alone, and a reload would paint every
    // agent that needs you as idle or running (the host reads the hooks it
    // re-read itself meanwhile).
    if (!onStatesChange || !attentionReady) return;
    const out = new Map<string, TerminalStatus>();
    for (const t of tabsRef.current) {
      const agent = agentRef.current(t.id);
      out.set(t.id, { state: statesRef.current.get(t.id) ?? "idle", label: identity.byId.get(t.id)?.label ?? "terminal", ...(agent === undefined ? {} : { agent }) });
    }
    onStatesChange(out);
    // `statusKey` is the change; the rest is read fresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [statusKey, onStatesChange, attentionReady]);

  // A terminal's work line: a loud state carries the agent's own words (the
  // needs-you message, the your-turn excerpt); anything else keeps what it
  // was already working on — a held plan's title, else its laundered OSC
  // window title.
  const workLine = (id: string, dir: string | null) => {
    const state = termStates.get(id) ?? "idle";
    if (isLoud(state)) {
      return { state, text: attentionText(attention.get(id)), held: false };
    }
    const work = workSignal(heldPlanTitles?.get(id), termTitles.get(id), dir);
    return { state, text: work?.text ?? null, held: work?.held ?? false };
  };
  const servingPort = (id: string) => procs.get(id)?.ports[0] ?? null;

  // Every terminal that needs you, oldest transition first: the footer's
  // count and ⌘⇧J's walk. The Dock badge and the OS notifications are App's
  // (`useAttentionAlerts`), across every kind of agent.
  const loudTerminals = useMemo<LoudTerminal[]>(
    () =>
      loudOldestFirst(
        tabs.map((t) => t.id),
        termStates,
        attention,
      ).map((id) => ({
        id,
        state: "needs-you",
        at: attention.get(id)?.at ?? asking.get(id) ?? 0,
        label: identity.byId.get(id)?.label ?? "terminal",
        text: attentionText(attention.get(id)),
      })),
    [tabs, termStates, attention, identity, asking],
  );
  const loudRef = useRef(loudTerminals);
  loudRef.current = loudTerminals;
  useEffect(() => {
    onNeedsYouChange?.(loudTerminals.length);
  }, [loudTerminals.length, onNeedsYouChange]);

  // A your-turn is READ once its tile has been on screen and focused, in a
  // focused window, for SEEN_AFTER_MS. Keyed on the transition's `at`, so the
  // excerpt filling in (same `at`) doesn't restart the clock and a new turn
  // (new `at`) does.
  // Shown alone, the solo terminal is the one on screen and in focus.
  const seenId = soloId ?? focusedId;
  const focusedAt = seenId ? attention.get(seenId)?.at : undefined;
  const focusedState = seenId ? termStates.get(seenId) : undefined;
  const focusedOnScreen = !collapsed && (soloId !== null || zoomed === null || zoomed === focusedId);
  useEffect(() => {
    if (
      !seenId ||
      focusedAt === undefined ||
      focusedState !== "your-turn" ||
      !focusedOnScreen ||
      !windowFocused
    ) {
      return;
    }
    const timer = window.setTimeout(() => {
      setAcks((prev) => putAck(prev, seenId, { at: focusedAt, as: "seen" }));
    }, SEEN_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [seenId, focusedAt, focusedState, focusedOnScreen, windowFocused, setAcks]);

  // Everything high-churn (work lines, held, unseen, repo counts), served
  // through context and consumed only by an OPEN menu — an OSC title or a
  // 2.5s cwd tick then re-renders one component, usually zero. A terminal
  // that starts holding while the menu is open lights up live.
  const boundTerminals = useMemo(() => new Set(boundTerminalIds), [boundTerminalIds]);
  const menuData = useMemo<TerminalMenuData>(() => {
    const terminalRefs: TerminalRef[] = identity.list.filter(x => !boundTerminals.has(x.id)).map((x) => {
      const tileIndex = tiles.indexOf(x.id);
      const line = workLine(x.id, x.dir);
      return {
        id: x.id,
        dir: x.dir,
        label: x.label,
        // What this one is *working on*: what its agent just said to you, else
        // the plan it's holding for review, else whatever it announced as its
        // window title — minus the cwd echoes every shell writes, which the
        // row's location already says.
        work: line.text,
        state: line.state,
        port: line.state === "serving" ? servingPort(x.id) : null,
        held: heldTerminalIds?.has(x.id) ?? false,
        unseen: unseen.has(x.id),
        // Same "really visible" test as the held strip: with the dock
        // collapsed a tile isn't on screen, so the menu shouldn't claim it is.
        tile: collapsed ? null : tileIndex === -1 ? null : tileIndex,
        owner: others?.get(x.id) ?? null,
      };
    });
    const repos = orderRepos(
      projectOptions ?? [],
      recentDirs,
      homePath,
      MAX_MENU_REPOS,
    );
    return {
      rows: orderOpenRows(attachRepos(repos, terminalRefs, homePath), untiledMru),
      repos: repoChoices(repos, terminalRefs, homePath),
      homePath,
      agents: agentSessions,
    };
  }, [
    identity,
    tiles,
    collapsed,
    heldTerminalIds,
    heldPlanTitles,
    termTitles,
    unseen,
    projectOptions,
    recentDirs,
    homePath,
    untiledMru,
    termStates,
    attention,
    procs,
    others,
    agentSessions,
    boundTerminals,
  ]);

  // ── Tile + terminal operations (side effects live HERE, never in a
  //    setState updater — StrictMode double-invokes updaters and previously
  //    desynced the panes / spawned two replacement shells) ─────────────────

  // Track evictions for the menu's "put that back" ordering.
  const recordEvictions = (
    prev: readonly string[],
    next: readonly string[],
  ) => {
    const evicted = prev.filter((id) => !next.includes(id));
    if (evicted.length === 0) return;
    setUntiledMru((m) =>
      [...evicted, ...m.filter((x) => !evicted.includes(x))].slice(
        0,
        MAX_UNTILED_MRU,
      ),
    );
  };

  // The PICK rule: show `id` in tile `index` — swapping when `id` is already
  // tiled elsewhere on this wall, re-pointing the tile otherwise (the
  // occupant leaves the wall, still running, listed under its session). The
  // user aimed at *this tile*. A terminal picked from another wall leaves
  // that one (the host's `setWall`): one PTY, one tile. Same frame: the
  // terminal's view is already mounted, so this is a style change, never a
  // `pty_attach`.
  const showInTile = (index: number, id: string) => {
    if (boundTerminals.has(id)) return;
    const prev = tilesRef.current;
    const next = setTileSlot(prev, index, id);
    if (next !== prev) {
      beginMeasure("wb:terminal-swap");
      beginTerminalSwap(() => endMeasure("wb:terminal-swap"));
      recordEvictions(prev, next);
      setTiles(next);
    }
    if (zoomedRef.current !== null && zoomedRef.current !== id) setZoomedId(null);
    setFocusedTile(Math.min(index, next.length - 1));
    clearUnseen(id);
  };

  // A terminal opened here needs a place: the host's (`onPlaceTerminal`),
  // which puts it on this wall while it has room and in a new tab once it is
  // full — a full wall never gives a tile away.
  const addTab = (cwd: string | null) => {
    const id = crypto.randomUUID();
    setTabs((prev) => [...prev, { id, cwd }]);
    onPlaceRef.current?.(id);
    return id;
  };

  // Open a new terminal in whatever directory tile `tile`'s terminal is
  // currently in (follows the user's `cd`). Falls back to $HOME.
  const newHere = (tile: number) => {
    const anchor = tilesRef.current[tile] ?? focusedId;
    void (async () => {
      let dir: string | null = null;
      try {
        dir = await invoke<string | null>("pty_cwd", { id: anchor });
      } catch {
        /* fall back to home */
      }
      addTab(dir);
    })();
  };

  // The shared "land `claude` in a fresh terminal" delivery. Failure paints
  // into the terminal itself (it is on screen — no toast plumbing here).
  const typeClaudeInto = (id: string) => {
    void deliverToTerminal(tauriHandoffDeps, id, [
      { stage: "launch", data: "claude --permission-mode plan\r" },
    ]).then((r) => {
      if (!r.ok) {
        console.error(`claude launch handoff failed (${r.stage}): ${r.reason}`);
      }
    });
  };

  // A repo row always opens a *new* terminal there (an existing one is what
  // the OPEN section is for), lands `claude` in it, and bumps the repo to the
  // front of the menu. The point is the whole errand — "work on that repo" —
  // not a bare shell you then have to launch from.
  const openRepoTerminal = (path: string) => {
    setRecentDirs((prev) => bumpMru(prev, path, MAX_MENU_REPOS));
    const id = addTab(path);
    void typeClaudeInto(id);
  };

  const forgetTab = useCallback((id: string) => {
    // Closed on purpose: a plan session that detaches because of it is the
    // reviewer's doing, never resumed on its own (lib/autoResume).
    noteTerminalClosed(id);
    // Through the lifecycle fence: closing a terminal the instant it opened
    // must not let the kill overtake the still-queued spawn (orphan shell).
    void enqueuePtyOp(id, () => invoke("pty_kill", { id }));
    setUnseen((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
    setUntiledMru((m) => (m.includes(id) ? m.filter((x) => x !== id) : m));
    setZoomedId((prev) => prev === id ? null : prev);
    setDetached((prev) => prev.filter((pty) => pty.id !== id));
    setExited((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
    setAcks((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Map(prev);
      next.delete(id);
      return next;
    });
    setPinned((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  }, [setAcks]);

  // Close a terminal: its shell is killed and its tile collapses. Nothing
  // is pulled onto the wall in its place, and a wall left with no tile
  // closes (the host's `setWall`).
  const closeTab = (id: string) => {
    const current = tabsRef.current;
    if (!current.some((tab) => tab.id === id)) return;
    forgetTab(id);
    setTabs(current.filter((t) => t.id !== id));
    const prev = tilesRef.current;
    const at = prev.indexOf(id);
    if (at === -1) return;
    const next = prev.filter((tid) => tid !== id);
    setTiles(next);
    const focus = focusIdxRef.current;
    setFocusedTile(Math.max(0, Math.min(focus > at ? focus - 1 : focus, next.length - 1)));
  };

  const renameTab = (id: string, name: string) => {
    setTabs((prev) => prev.map((t) => {
      if (t.id !== id) return t;
      const { title: _old, ...rest } = t;
      return name ? { ...rest, title: name } : rest;
    }));
  };

  // A terminal's ids, for a bug report or a script: its PTY's, and its
  // session's when it is one's agent.
  const copyIds = (id: string) => {
    const session = agentSessions?.get(id);
    const text = session ? `terminal ${id}\nsession ${session}` : id;
    void navigator.clipboard?.writeText(text).catch(() => {});
  };

  const togglePin = (id: string) => {
    setPinned((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  };

  const zoomTile = (tile: number) => {
    const id = tilesRef.current[tile];
    if (!id) return;
    setZoomedId((prev) => (prev === id ? null : id));
    setFocusedTile(tile);
  };

  const focusTile = (tile: number) => {
    const clamped = Math.min(tile, tilesRef.current.length - 1);
    if (clamped < 0) return;
    setFocusedTile(clamped);
    clearUnseen(tilesRef.current[clamped]);
  };

  // "Which tile is that?" — outline it imperatively while its menu row is
  // hovered: a style write on the ref-mapped element, no render (the same
  // no-render discipline as applyRects).
  const lastHintRef = useRef<HTMLElement | null>(null);
  const hintTile = (tile: number | null) => {
    const prevEl = lastHintRef.current;
    if (prevEl) {
      prevEl.style.outline = "";
      prevEl.style.outlineOffset = "";
      lastHintRef.current = null;
    }
    if (tile === null) return;
    const id = tilesRef.current[tile];
    const el = id ? tileElsRef.current.get(id) : undefined;
    if (!el) return;
    el.style.outline = "2px solid var(--color-info)";
    el.style.outlineOffset = "-2px";
    lastHintRef.current = el;
  };

  // "That one" — a one-shot bloom on the tile a caller just revealed. Same
  // no-render discipline as `hintTile`: a class write on the ref-mapped
  // element, never a state change that would re-render fourteen terminals.
  //
  // The remove/reflow/add dance is what makes a REPEAT hail visible: a CSS
  // animation restarts only when the element re-enters the animating state,
  // so re-adding a class the node already carries plays nothing — and
  // clicking the pill twice is precisely the press that must not look
  // ignored. Reading `offsetWidth` between the two flushes the style change.
  const hailTimerRef = useRef<number | null>(null);
  const hailElRef = useRef<HTMLElement | null>(null);
  const HAIL_MS = 1400;
  const hailTile = (id: string) => {
    if (hailTimerRef.current !== null) {
      window.clearTimeout(hailTimerRef.current);
      hailTimerRef.current = null;
    }
    // An earlier hail still glowing on a DIFFERENT tile would otherwise be
    // left lit forever by the timer we just cancelled.
    hailElRef.current?.classList.remove("is-hailed");
    const el = tileElsRef.current.get(id);
    if (!el) return;
    el.classList.remove("is-hailed");
    void el.offsetWidth;
    el.classList.add("is-hailed");
    hailElRef.current = el;
    hailTimerRef.current = window.setTimeout(() => {
      el.classList.remove("is-hailed");
      hailTimerRef.current = null;
      if (hailElRef.current === el) hailElRef.current = null;
    }, HAIL_MS);
  };
  useEffect(
    () => () => {
      if (hailTimerRef.current !== null) window.clearTimeout(hailTimerRef.current);
    },
    [],
  );

  // ── Drag to arrange ───────────────────────────────────────────────────────
  //
  // Pointer events, never HTML5 drag-and-drop: xterm owns the pointer inside
  // a tile and the webview intercepts native drags for its file drop. A press
  // on a header chip becomes a drag past DRAG_THRESHOLD_PX;
  // the tiles' boxes are measured ONCE at that moment (per-move reads would
  // force layout above frame rate, the gutter's lesson), the tile under the
  // pointer is outlined with `hintTile`, and a label follows the pointer as a
  // fixed-position ghost. Dropping a header on a tile SWAPS the two
  // (`setTile`). The click that ends a drag is swallowed, so the chip's own
  // click (open the menu) never fires on top of the drop.
  const dragCleanupRef = useRef<(() => void) | null>(null);
  // A drag in flight (past the threshold) — parking holds still for it. A
  // press that never travels doesn't count.
  const draggingRef = useRef(false);
  const dropTerminal = (id: string, target: number) => {
    if (!tabsRef.current.some((t) => t.id === id)) return;
    if (tilesRef.current[target] === undefined) return;
    if (zoomed !== null) setZoomedId(null);
    const moved = tilesRef.current[target] !== id;
    showInTile(target, id);
    // Say where it landed: the tile it now holds blooms once, after the
    // swap has painted (a drop onto its own tile changes nothing).
    if (moved) requestAnimationFrame(() => requestAnimationFrame(() => hailTileRef.current(id)));
  };
  const dropRef = useRef(dropTerminal);
  dropRef.current = dropTerminal;
  const beginDrag = (id: string, e: React.PointerEvent<HTMLElement>) => {
    if (dragCleanupRef.current) return;
    const handle = e.currentTarget;
    const { pointerId } = e;
    const startX = e.clientX;
    const startY = e.clientY;
    const label = identity.byId.get(id)?.label ?? "terminal";
    let active = false;
    let boxes: TileBox[] = [];
    let target: number | null = null;
    let ghost: HTMLDivElement | null = null;

    const follow = rafCoalesce((x: number, y: number) => {
      if (ghost) {
        ghost.style.left = `${x + 12}px`;
        ghost.style.top = `${y + 12}px`;
      }
      const next = tileAtPoint(boxes, x, y);
      if (next !== target) {
        target = next;
        hintTileRef.current(next);
      }
    });
    const start = () => {
      active = true;
      draggingRef.current = true;
      try {
        handle.setPointerCapture(pointerId);
      } catch {
        /* the handle left the DOM; window listeners still carry the drag */
      }
      boxes = tilesRef.current.map((tid, index) => {
        const r = tileElsRef.current.get(tid)?.getBoundingClientRect();
        return r
          ? { index, left: r.left, top: r.top, right: r.right, bottom: r.bottom }
          : { index, left: 0, top: 0, right: 0, bottom: 0 };
      });
      ghost = document.createElement("div");
      ghost.className = "rl-tile-drag-ghost";
      ghost.setAttribute("aria-hidden", "true");
      ghost.textContent = label;
      document.body.appendChild(ghost);
      document.documentElement.dataset.rlTileDrag = "";
    };
    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      if (!active) {
        const moved = Math.hypot(ev.clientX - startX, ev.clientY - startY);
        if (moved < DRAG_THRESHOLD_PX) return;
        start();
      }
      follow(ev.clientX, ev.clientY);
    };
    const finish = (drop: number | null) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("dragstart", noNativeDrag, true);
      follow.cancel();
      dragCleanupRef.current = null;
      if (!active) return;
      draggingRef.current = false;
      hintTileRef.current(null);
      ghost?.remove();
      delete document.documentElement.dataset.rlTileDrag;
      // The click this release is about to produce belongs to the drop.
      const swallow = (ev: MouseEvent) => {
        ev.stopPropagation();
        ev.preventDefault();
      };
      window.addEventListener("click", swallow, { capture: true, once: true });
      window.setTimeout(
        () => window.removeEventListener("click", swallow, { capture: true }),
        0,
      );
      if (drop !== null) dropRef.current(id, drop);
    };
    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      // A release that travelled is a drop even when no move was reported
      // on the way (a fast flick, a synthetic drag): measure there and then.
      if (!active && Math.hypot(ev.clientX - startX, ev.clientY - startY) >= DRAG_THRESHOLD_PX) start();
      finish(active ? tileAtPoint(boxes, ev.clientX, ev.clientY) : null);
    };
    const onCancel = (ev: PointerEvent) => {
      if (ev.pointerId === pointerId) finish(null);
    };
    // A press on the chip must never become the webview's own drag: WebKit
    // cancels the pointer when one starts, and the drop is lost.
    const noNativeDrag = (ev: DragEvent) => ev.preventDefault();
    window.addEventListener("dragstart", noNativeDrag, true);
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape" || !active) return;
      ev.preventDefault();
      ev.stopPropagation();
      finish(null);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("keydown", onKey, true);
    dragCleanupRef.current = () => finish(null);
  };
  useEffect(() => () => dragCleanupRef.current?.(), []);

  const hintTileRef = useRef(hintTile);
  hintTileRef.current = hintTile;

  // ⌘⇧J: the next terminal that needs you, by visit (never by which tile
  // has focus), and the visit recorded.
  const visitsRef = useRef(new Map<string, number>());
  const visitSeqRef = useRef(0);
  const nextNeedsYouNow = (): string | null => {
    const target = nextNeedsYou(loudRef.current.map((t) => t.id), visitsRef.current);
    if (target) visitsRef.current.set(target, ++visitSeqRef.current);
    return target;
  };
  const nextRef = useRef(nextNeedsYouNow);
  nextRef.current = nextNeedsYouNow;

  // Expose the fleet to the host. Handlers are recreated each render, so the
  // handle reads them through refs and guards against a stale id (a terminal
  // closed since the mapping that named it was recorded).
  const hailTileRef = useRef(hailTile);
  hailTileRef.current = hailTile;
  const closeRef = useRef(closeTab);
  closeRef.current = closeTab;
  const runningNow = async (ids: readonly string[]): Promise<string[]> => {
    let rows: TermProc[] | null = null;
    try {
      rows = await sampleProcs();
    } catch {
      /* unread: every terminal counts as running */
    }
    const byId = new Map((rows ?? []).map((r) => [r.id, r]));
    return ids.filter((id) => {
      if (exitedRef.current.has(id)) return false;
      const proc = byId.get(id);
      if (!proc) return true;
      const { kind, seen } = effectiveAttention(attentionRef.current.get(id), acksRef.current.get(id));
      const state = deriveTermState({
        attention: kind,
        seen,
        held: heldTerminalIds?.has(id) ?? false,
        exited: false,
        fgComm: proc.fgComm ?? null,
        fgIsShell: proc.fgIsShell ?? false,
        ports: proc.ports ?? [],
        placeholder: false,
      });
      return state !== "idle" && state !== "exited";
    });
  };
  const runningNowRef = useRef(runningNow);
  runningNowRef.current = runningNow;
  // A tile's ✕ (and its menu's Close) asks first when the terminal is still
  // at work, exactly as a tab's close does: decided on a sample taken now,
  // with an unread sample counted as running. Keep running takes the tile off
  // the wall and leaves the shell alive under its session in the sidebar.
  const [closeAsk, setCloseAsk] = useState<{ id: string; label: string } | null>(null);
  const untileTab = (id: string) => {
    const prev = tilesRef.current;
    const at = prev.indexOf(id);
    if (at === -1) return;
    const next = prev.filter((tid) => tid !== id);
    setTiles(next);
    if (zoomedId === id) setZoomedId(null);
    const focus = focusIdxRef.current;
    setFocusedTile(Math.max(0, Math.min(focus > at ? focus - 1 : focus, next.length - 1)));
  };
  const requestCloseTerminal = (id: string) => {
    const label = identity.byId.get(id)?.label ?? "terminal";
    void runningNowRef.current([id]).then((running) => {
      if (!tabsRef.current.some((t) => t.id === id)) return;
      if (running.length === 0) closeRef.current(id);
      else setCloseAsk({ id, label });
    });
  };
  const recoverDetached = async () => {
    if (recovering) return;
    setRecovering(true);
    setRecoveryError(null);
    try {
      // Recheck on click so a process that exited since boot isn't silently
      // replaced by a fresh shell under its old id.
      const live = await invoke<LivePty[]>("pty_list");
      const owned = new Set(tabsRef.current.map((tab) => tab.id));
      for (const pty of live.filter((pty) => pty.alive && !owned.has(pty.id))) {
        setTabs((prev) => [...prev, { id: pty.id, cwd: pty.cwd }]);
        onPlaceRef.current?.(pty.id);
      }
      setDetached([]);
    } catch {
      setRecoveryError("Couldn't recover detached terminals. Try again.");
    } finally {
      setRecovering(false);
    }
  };
  useImperativeHandle(
    ref,
    () => ({
      hailTerminal: (id: string) => {
        if (tabsRef.current.some((t) => t.id === id)) hailTileRef.current(id);
      },
      openSessionTerminal: (cwd: string | null) => {
        const id = crypto.randomUUID();
        setTabs((prev) => [...prev, { id, cwd }]);
        return id;
      },
      nextNeedsYou: () => nextRef.current(),
      focusTerminal: (id: string) => focusTerminalView(id),
      closeTerminals: (ids: readonly string[]) => {
        for (const id of ids) closeRef.current(id);
      },
      runningNow: (ids: readonly string[]) => runningNowRef.current(ids),
      addTileHere: () => handlersRef.current.newHere(focusIdxRef.current),
      toggleZoomFocused: () => handlersRef.current.zoomTile(focusIdxRef.current),
    }),
    [setTabs],
  );

  // Quitting (quit.rs, lib/quitFlow). A window close is a quit: it goes the
  // same way as ⌘Q, and nothing is killed by closing a window any more —
  // terminals end only when the quit says so (Quit and Stop Terminals, or
  // keeping them is off). ⌘Q and the tray reach here as `quit-requested`;
  // the page answers at once, then decides whether there is anything to ask.
  const heldRef = useRef({ ids: heldTerminalIds, titles: heldPlanTitles, label: (id: string) => identity.byId.get(id)?.label });
  heldRef.current = { ids: heldTerminalIds, titles: heldPlanTitles, label: (id: string) => identity.byId.get(id)?.label };
  useEffect(() => {
    const win = getCurrentWindow();
    const offs: (() => void)[] = [];
    let disposed = false;
    const keep = (p: Promise<() => void>) => void p.then((u) => (disposed ? dropListener(u) : offs.push(u))).catch(() => {});
    // Terminals that end with this quit: confirm, as a real terminal app
    // does, when one has work in flight. "Moved off the directory it opened
    // in" is the signal; one still at its start dir is disposable.
    const norm = (p: string) => p.replace(/\/+$/, "") || "/";
    const anyTerminalMoved = async (): Promise<boolean> => {
      let home = "";
      try {
        home = await homeDir();
      } catch {
        /* compare against explicit cwds only */
      }
      let live: Record<string, string> = {};
      try {
        live = await invoke<Record<string, string>>("pty_cwds", { ids: tabsRef.current.map((t) => t.id) });
      } catch {
        return false;
      }
      return tabsRef.current.some((t) => {
        const initial = t.cwd ?? home;
        const cur = live[t.id];
        return !!initial && !!cur && norm(cur) !== norm(initial);
      });
    };
    const decide = async () => {
      let ask: QuitAsk | null = null;
      try {
        const [settings, list] = await Promise.all([invoke<QuitSettings>("terminal_settings"), invoke<LivePty[]>("pty_list")]);
        if (!settings.helperActive || !settings.keepOnQuit) {
          if (await anyTerminalMoved().catch(() => false)) {
            if (!disposed) setConfirmEnd(true);
            return;
          }
        }
        const { ids, titles, label } = heldRef.current;
        const alive = new Set(list.filter((p) => p.alive).map((p) => p.id));
        const held = [...(ids ?? [])].filter((id) => alive.has(id)).map((id) => titles?.get(id) || label(id) || "A plan");
        ask = quitAsk(settings, list, held);
      } catch {
        /* nothing readable: quit as asked */
      }
      if (disposed) return;
      if (ask) setQuitting(ask);
      else void invoke("app_quit", { stopTerminals: false }).catch(() => {});
    };
    keep(listen<number>("quit-requested", (e) => {
      void invoke("quit_ack", { seq: e.payload }).catch(() => {});
      void decide();
    }));
    keep(win.onCloseRequested((event) => {
      event.preventDefault();
      void invoke("request_quit", {}).catch(() => void win.destroy());
    }));
    return () => {
      disposed = true;
      for (const off of offs) dropListener(off);
    };
  }, []);

  // ── Stable action surface for the N headers/menus ─────────────────────────

  // The handlers close over live state, so they change identity on every
  // render — which would defeat every header's memo. They're routed through a
  // ref instead; each action takes the tile index up front so ONE object
  // serves all N headers (currying per tile would mint N fresh closures per
  // render and defeat the memos the same way).
  const handlersRef = useRef({
    showInTile,
    closeTab,
    requestCloseTerminal,
    newHere,
    addTab,
    openRepoTerminal,
    zoomTile,
    focusTile,
    hintTile,
    refreshAllCwds,
    togglePin,
    beginDrag,
    renameTab,
    copyIds,
  });
  handlersRef.current = {
    showInTile,
    closeTab,
    requestCloseTerminal,
    newHere,
    addTab,
    openRepoTerminal,
    zoomTile,
    focusTile,
    hintTile,
    refreshAllCwds,
    togglePin,
    beginDrag,
    renameTab,
    copyIds,
  };
  const tileActions = useMemo<TileActions>(
    () => ({
      onExtract: (id, title) => extractRef.current?.(id, title),
      onPick: (tile, id) => handlersRef.current.showInTile(tile, id),
      onCloseTerminal: (id) => handlersRef.current.requestCloseTerminal(id),
      onNewHere: (tile) => handlersRef.current.newHere(tile),
      // New terminals land by the placement rule, not in the menu's tile.
      onNewHome: () => handlersRef.current.addTab(null),
      onNewRepo: (_tile, path) => handlersRef.current.openRepoTerminal(path),
      onZoomTile: (tile) => handlersRef.current.zoomTile(tile),
      onFocusTile: (tile) => handlersRef.current.focusTile(tile),
      onHintTile: (tile) => handlersRef.current.hintTile(tile),
      onRefreshCwds: () => handlersRef.current.refreshAllCwds(),
      onTogglePin: (id) => handlersRef.current.togglePin(id),
      onDragStart: (id, e) => handlersRef.current.beginDrag(id, e),
      onRename: (id, name) => handlersRef.current.renameTab(id, name),
      onCopyIds: (id) => handlersRef.current.copyIds(id),
      onSessionAction: (kind, id) => sessionActionRef.current?.(kind, id),
    }),
    [],
  );
  // ── Render ────────────────────────────────────────────────────────────────

  // Position each terminal's wrapper by its tile rect using CSS only — never
  // by moving it to a different JSX parent, which would recreate xterm and
  // replay its PTY. Untiled wrappers are display:none — a
  // full-bleed invisible box would still hit-test over the visible tiles
  // (any tab later in `tabs` order) and swallow their clicks; their
  // TerminalView is display:none internally already, so nothing changes for
  // the PTY.
  const wrapperStyle = (
    raw: TileRect | null,
    isZoomed: boolean,
    hiddenByZoom: boolean,
    f: WallFrame = wallFrame,
  ): CSSProperties => {
    // A zoom fills its wall: the layer, or the wall's frame of it.
    if (isZoomed) return f === FULL_FRAME ? { position: "absolute", inset: 0, overflow: "hidden" } : { position: "absolute", left: pct(f.left), top: pct(f.top), width: pct(f.width), height: pct(f.height), overflow: "hidden" };
    if (!raw || hiddenByZoom) {
      return { position: "absolute", inset: 0, display: "none" };
    }
    const rect = inFrame(raw, f);
    // Explicit width/height (never right/bottom) so the live drag path is a
    // uniform four-property write for every tile. No will-change: several
    // promoted layers each holding a WebGL canvas is exactly the compositing
    // pressure to avoid.
    return {
      position: "absolute",
      left: pct(rect.left),
      top: pct(rect.top),
      width: pct(rect.width),
      height: pct(rect.height),
      overflow: "hidden",
    };
  };

  return (
    <div className="flex flex-col h-full">
      {(detached.some((pty) => !tabs.some((tab) => tab.id === pty.id)) || recoveryError) && (
        <div className="flex items-center gap-2 px-2 py-1 text-xs" role="status" data-recovery="">
          {recoveryError && <span>{recoveryError}</span>}
          <button type="button" disabled={recovering} onClick={() => void recoverDetached()} className="underline">
            {recovering ? "Reattaching…" : recoveryError ? "Retry terminal recovery" : `Reattach ${detached.filter((pty) => !tabs.some((tab) => tab.id === pty.id)).length} detached terminals`}
          </button>
        </div>
      )}
      <TerminalMenuDataContext.Provider value={menuData}>
      <div ref={paneContainerRef} className="flex-1 relative">
        {soloId === null &&
          (peers ?? []).map((peer) =>
            peer.tiles.length === 0 ? (
              // Another wall on screen with nothing on it: a press makes it
              // this wall, whose own empty state offers a terminal.
              <div key={`peer-empty-${peer.key}`} className="rl-wall-empty rl-wall-peer-empty" role="status" style={{ position: "absolute", left: pct(peer.frame.left), top: pct(peer.frame.top), width: pct(peer.frame.width), height: pct(peer.frame.height) }} onPointerDown={() => onPeerFocus?.(peer.key)}>
                <p>No terminals on this wall</p>
              </div>
            ) : null,
          )}
        {tabs.map((t) => {
          const tileIndex = tiles.indexOf(t.id);
          const tiled = tileIndex !== -1;
          // On another wall on screen (W5): live at that wall's place, and a
          // press makes that wall this one.
          const peer = !tiled && soloId === null ? peerTiles.get(t.id) : undefined;
          const rect = tiled ? rects[tileIndex] : (peer?.rect ?? null);
          // Solo outranks the wall's own layout and zoom, without touching
          // either: the tile keeps its rect for when the view comes back.
          const isSolo = soloId === t.id;
          const isZoomed = peer ? peer.zoomed : soloId === null ? zoomed === t.id : isSolo;
          const hiddenByZoom = peer ? !peer.zoomed && !peer.rect : soloId === null ? zoomed !== null && !isZoomed : !isSolo;
          const visible = (tiled || isSolo || !!peer) && !collapsed && !hiddenByZoom;
          const ident = identity.byId.get(t.id);
          // What this terminal is doing and on, beside its name. Same
          // derivation the tile menu uses (`workLine`) — just no longer
          // confined to the ▾ dropdown.
          //
          // Passed as PRIMITIVES, deliberately. TerminalTileHeader is memo'd
          // with the default shallow compare, so a fresh `{text, held}` object
          // per render would re-render all fourteen headers on every OSC-title
          // tick; scalars re-render only the tile whose line actually changed.
          // For the same reason this stays OUT of the `identity` memo — that
          // memo's stability is what keeps the headers cheap, and `menuData`
          // depends on it.
          const line = workLine(t.id, ident?.dir ?? null);
          return (
            <div
              key={t.id}
              ref={(el) => {
                if (el) tileElsRef.current.set(t.id, el);
                else tileElsRef.current.delete(t.id);
              }}
              // A stable hook for the hail keyframe. The wrapper was
              // style-only; `hailTile` adds `is-hailed` to this same node.
              className="rl-tile-wrap"
              // Frames the tile in amber while its agent is blocked on you
              // (styles.css), on the wall and in a zoom alike.
              data-term-state={tiled || peer ? line.state : undefined}
              data-peer-wall={peer?.key}
              style={wrapperStyle(rect, isZoomed, hiddenByZoom, peer?.frame)}
              onPointerDownCapture={peer ? () => onPeerFocus?.(peer.key) : undefined}
            >
              {(tiled || peer) && soloId === null && ident && (
                // The boundary wraps the HEADER ELEMENT ONLY — around the
                // whole wrapper it would unmount the TerminalView on a header
                // crash, which would discard its local rendered history. A
                // crashed header just disappears; the shell keeps running.
                <ErrorBoundary fallback={() => null}>
                  <TerminalTileHeader
                    tile={tiled ? tileIndex : (peers?.find((w) => w.key === peer?.key)?.tiles.indexOf(t.id) ?? 0)}
                    identity={ident}
                    focused={tiled && tileIndex === focusIdx}
                    zoomed={isZoomed}
                    pinned={pinned.has(t.id)}
                    state={line.state}
                    port={line.state === "serving" ? servingPort(t.id) : null}
                    workText={line.text}
                    workHeld={line.held}
                    actions={tileActions}
                  />
                </ErrorBoundary>
              )}
              <div
                style={{
                  position: "absolute",
                  top: soloId === null ? TILE_HEADER_H : 0,
                  left: 0,
                  right: 0,
                  bottom: 0,
                }}
              >
                <TerminalView
                  id={t.id}
                  cwd={t.cwd}
                  theme={theme}
                  visible={visible}
                  // The caret goes only to the wall's focused tile (or the
                  // one shown alone), never to every tile a swap shows.
                  focusOnShow={isSolo || tileIndex === focusIdx}
                  onActivity={handleActivity}
                  onExit={handleExit}
                  onTitle={handleTitle}
                  onPaneFocus={handlePaneFocus}
                  onUserInput={handleUserInput}
                  onInterrupt={handleInterrupt}
                  onUserData={handleUserData}
                />
              </div>
              {visible && heldTerminalIds?.has(t.id) && <InterceptStrip />}
            </div>
          );
        })}
        {/* This wall's own box in the layer: the gutters measure and sit in
            it, and so does its empty state. The box itself takes no
            pointer (its children do, styles.css): tiles show through it. */}
        <div ref={wallBoxRef} className="rl-wall-frame" style={{ position: "absolute", left: pct(wallFrame.left), top: pct(wallFrame.top), width: pct(wallFrame.width), height: pct(wallFrame.height), pointerEvents: "none" }}>
          {wallKey !== null && soloId === null && tiles.length === 0 && (
            // A wall with nothing on it (a fresh Terminals tab): one way to
            // start, never a shell spawned unasked.
            <div className="rl-wall-empty" role="status">
              <p>No terminals on this wall</p>
              <button type="button" onClick={() => handlersRef.current.addTab(null)}>
                New terminal
              </button>
            </div>
          )}
          {!collapsed && zoomed === null && soloId === null && (
            // Null fallback: a crashed gutter layer just disappears (resize the
            // dock to get it back); the tiles keep their shells. ONE boundary
            // around the whole layer, not one per gutter.
            <ErrorBoundary fallback={() => null}>
              {gutterList.map((g) => (
                <TileGutter
                  key={g.id}
                  gutter={g}
                  containerRef={wallBoxRef}
                  onLive={handleGutterLive}
                  onCommit={handleGutterCommit}
                  onEven={handleGutterEven}
                />
              ))}
            </ErrorBoundary>
          )}
        </div>
      </div>
      </TerminalMenuDataContext.Provider>
      {closeAsk && createPortal(
        <Suspense fallback={null}>
          <CloseWallDialog
            running={[closeAsk.label]}
            total={1}
            onKeep={(afterQuit) => {
              void invoke("pty_set_meta", { id: closeAsk.id, persist: afterQuit }).catch(() => {});
              untileTab(closeAsk.id);
              setCloseAsk(null);
            }}
            onTerminate={() => { closeTab(closeAsk.id); setCloseAsk(null); }}
            onCancel={() => setCloseAsk(null)}
          />
        </Suspense>,
        document.body,
      )}
      {confirmEnd && createPortal(
        <Suspense fallback={null}>
          <CloseConfirmModal
            onConfirm={() => void invoke("app_quit", { stopTerminals: true }).catch(() => {})}
            onCancel={() => {
              setConfirmEnd(false);
              void invoke("quit_cancel").catch(() => {});
            }}
          />
        </Suspense>,
        document.body,
      )}
      {quitting && createPortal(
        <Suspense fallback={null}>
          <QuitDialog
            ask={quitting}
            onQuit={(stopTerminals, dontAsk) => {
              const quit = () => void invoke("app_quit", { stopTerminals }).catch(() => {});
              if (dontAsk) void invoke("set_terminal_setting", { key: "askOnQuit", on: false }).catch(() => {}).finally(quit);
              else quit();
            }}
            onCancel={() => {
              setQuitting(null);
              void invoke("quit_cancel").catch(() => {});
            }}
          />
        </Suspense>,
        document.body,
      )}
    </div>
  );
  },
  ),
);
