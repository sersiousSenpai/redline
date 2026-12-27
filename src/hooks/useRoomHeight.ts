// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
import { useLayoutEffect, type RefObject } from "react";
import "./useRoomHeight.css";

/** Publishes a chat's own height (`--rl-room-h`), so the box in it can grow to
 *  half the window and still leave the conversation showing in a short pane.
 *  Measured: the pane is not the window, and the dock can take most of it. */
export function useRoomHeight(ref: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const room = ref.current;
    if (!room || typeof ResizeObserver === "undefined") return;
    room.dataset.chatHeight = "";
    const seen = new ResizeObserver(([entry]) => {
      const height = Math.round(entry.contentRect.height);
      // A hidden tab measures nothing: keep what it had on screen.
      if (height) room.style.setProperty("--rl-room-h", `${height}px`);
    });
    seen.observe(room);
    return () => seen.disconnect();
  }, [ref]);
}

/** Fits a box with its own frame (`.rl-grow-box`) to the text in it, up to
 *  the limit above. Out of sight it measures nothing: the stylesheet's height
 *  stands, or the box would come back pinned at none. */
export function growBox(box: HTMLTextAreaElement | null) {
  if (!box) return;
  box.style.height = "auto";
  const height = box.scrollHeight;
  box.style.height = height ? `${height + box.offsetHeight - box.clientHeight}px` : "";
}
