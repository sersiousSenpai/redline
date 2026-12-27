// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
//! "Jump to latest": shown while a thread's newest text is out of view
//! (`useStickToBottom`'s `away`). It floats at the bottom of the view and takes
//! no height, so its coming and going moves nothing.

import { ArrowDown } from "lucide-react";
import "./JumpToLatest.css";

export function JumpToLatest({ show, onJump, nested = false, gap = 0, lift = 0, label = "Jump to latest", asking = false }: {
  show: boolean | undefined;
  onJump: () => void;
  /** Inside a thread that grows in a scroller it shares: drawn over the thread
   *  (its nearest positioned box), at the bottom of what is in view. Without
   *  it, right after the scroller. */
  nested?: boolean;
  /** The flex gap of the column it sits in, so it doesn't open one. */
  gap?: number;
  /** Px to clear above the view's bottom (a tray that lies over it). */
  lift?: number;
  label?: string;
  /** What is out of view is a question for the reader. */
  asking?: boolean;
}) {
  if (!show) return null;
  return (
    <div className={nested ? "rl-jump-over" : "rl-jump-anchor"} style={gap ? { marginTop: -gap } : undefined}>
      <button type="button" className="rl-jump" data-jump data-asking={asking || undefined} style={lift ? { marginBottom: lift } : undefined} onClick={(e) => { e.stopPropagation(); onJump(); }}>
        <ArrowDown size={12} aria-hidden />
        <span>{label}</span>
      </button>
    </div>
  );
}
