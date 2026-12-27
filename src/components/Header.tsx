// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
//
// The window's top bar, exactly the design's (RLTopBar): one 38 px row of
// six things and nothing else —
//
//   ◧   Auth plan · redline   [⌕ Search or run a command…  ⌘K]   ● 2 need you   ◨   ⚙
//
// the sidebar's toggle (⌘B), what is open and where it lives, the command
// field (a click is ⌘K: the palette), the sessions waiting on you (a click
// is ⌘⇧J: the next one; a code review an agent waits on counts too), the
// rail's toggle (⌘⌥B) and the gear (Settings).
//
// What the bar used to carry went where it belongs in this frame (D26): the
// Memory and the live session are rows in Settings and commands in ⌘K (a
// shared plan's people are in its own ⋯, and a failed memory check puts an
// amber dot on the gear), Home is the sidebar's first Place, snap-back is ⌘⇧0 and the palette's, the plan's
// download and version are the Plan pane's own ⋯ and header, and a harness's
// name stands in the project's place, its exit in the palette.
import { Activity, PanelLeft, PanelRight, Search, Settings, Terminal, Maximize2, Minimize2 } from "lucide-react";
import { SettingsGear } from "./SettingsGear";
import type { SettingsGearProps } from "./SettingsGear";
import { beginWindowDrag, toggleWindowMaximize } from "../lib/windowDrag";

// Programmatic window-drag (there is no native title bar — see windowDrag.ts):
// the bare bar drags the window and a double-click zooms it; every control
// on it is a button, so a press on one never starts a drag.

export interface HeaderProps extends Omit<SettingsGearProps, "compact" | "triggerClassName" | "icon"> {
  /** What is open: the plan's name, or "Home". */
  title: string;
  sidebarWidth?: number;
  sidebarControlInPlaces?: boolean;
  canvas?: boolean;
  onToggleCanvas?: () => void;
  onToggleTerminals?: () => void;
  onOpenActivity?: () => void;
  /** Where it lives (the project), or null on Home. */
  project: string | null;
  /** Harness mode: the harness's name, worn in the project's place — the one
   *  piece of branding A5 swaps. null = stock Redline. */
  harnessName?: string | null;
  /** ◧ — the sidebar's own toggle (⌘B), read off the same pose state. */
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  /** ◨ — the rail's own toggle (⌘⌥B). */
  railOpen: boolean;
  onToggleRail: () => void;
  /** The command field: the ⌘K palette. Over a focused web page keystrokes
   *  never reach our DOM, so there this field is how ⌘K exists at all. */
  onOpenPalette: () => void;
  /** Sessions and code reviews waiting on you — the count ⌘⇧J has somewhere
   *  to go for. */
  needsYou: number;
  /** ⌘⇧J's route: the next of them, in its tab. */
  onJumpToNeedsYou: () => void;
}

export function Header({
  title: _title,
  project: _project,
  harnessName: _harnessName,
  sidebarWidth: _sidebarWidth, sidebarControlInPlaces = false, canvas, onToggleCanvas, onToggleTerminals, onOpenActivity,
  sidebarOpen,
  onToggleSidebar,
  railOpen,
  onToggleRail,
  onOpenPalette,
  needsYou,
  onJumpToNeedsYou,
  ...settings
}: HeaderProps) {
  const needs = needsYou > 0;
  return (
    <header
      className="rl-app-header rl-topbar"
      aria-label="Top bar"
      style={{ paddingLeft: 84 }}
      onMouseDown={beginWindowDrag}
      onDoubleClick={toggleWindowMaximize}
    >
      {!sidebarControlInPlaces && <button
        type="button"
        className="rl-topbar-btn"
        onClick={onToggleSidebar}
        aria-label={sidebarOpen ? "Hide sidebar" : "Show sidebar"}
        aria-pressed={sidebarOpen}
        title={`${sidebarOpen ? "Hide" : "Show"} sidebar ⌘B`}
      >
        <PanelLeft size={16} strokeWidth={1.75} aria-hidden />
      </button>}
      <div className="rl-topbar-centre">
        <button
          type="button"
          className="rl-topbar-field"
          data-tour="command"
          onClick={onOpenPalette}
          aria-label="Search or run a command (⌘K)"
          aria-keyshortcuts="Meta+K"
        >
          <Search size={13} strokeWidth={1.75} aria-hidden />
          <span className="rl-topbar-field-text">Search or run a command…</span>
          <kbd className="rl-topbar-kbd">⌘K</kbd>
        </button>
      </div>
      <button
        type="button"
        className="rl-topbar-needs"
        data-needs={needs || undefined}
        onClick={needs ? onJumpToNeedsYou : undefined}
        aria-disabled={!needs}
        aria-keyshortcuts="Meta+Shift+J"
        title={needs ? "Go to what needs you next (⌘⇧J)" : "Nothing needs you"}
      >
        <span aria-hidden className={`rl-topbar-needs-dot${needs ? " rl-term-badge rl-term-badge--needs" : ""}`} />
        <span>{needsYou}</span>
        <span>{needsYou === 1 ? "needs" : "need"} you</span>
      </button>
      <button
        type="button"
        className="rl-topbar-btn"
        onClick={onToggleRail}
        aria-label={railOpen ? "Hide rail" : "Show rail"}
        aria-pressed={railOpen}
        title={`${railOpen ? "Hide" : "Show"} rail ⌘⌥B`}
      >
        <PanelRight size={16} strokeWidth={1.75} aria-hidden />
      </button>
      {onToggleTerminals && <button type="button" className="rl-topbar-btn" aria-label="Toggle terminal drawer" title="Terminal drawer" onClick={onToggleTerminals}><Terminal size={16} /></button>}
      {onOpenActivity && <button type="button" className="rl-topbar-btn" aria-label="Activity" title="Background activity" onClick={onOpenActivity}><Activity size={16} /></button>}
      {onToggleCanvas && <button type="button" className="rl-topbar-btn" aria-label={canvas ? "Exit full canvas" : "Full canvas"} aria-pressed={!!canvas} onClick={onToggleCanvas}>{canvas ? <Minimize2 size={16} /> : <Maximize2 size={16} />}</button>}
      <SettingsGear
        {...settings}
        compact
        triggerClassName="rl-topbar-btn"
        icon={<Settings size={16} strokeWidth={1.75} aria-hidden />}
      />
    </header>
  );
}
