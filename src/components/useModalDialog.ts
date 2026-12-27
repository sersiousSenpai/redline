// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
import { useEffect, useRef } from "react";

import { useMenuOverlay } from "./menuOverlay";

/** Above the OPEN door (55; at rest it is under every dialog anyway): ⌘K is
 *  reachable from it, so what ⌘K opens must land on top, not under its paper. */
export const MODAL_Z = 57;

/** What every centred dialog owes the app behind it: the native web page
 *  steps aside, and Esc closes it before anything underneath hears the key. */
export function useModalDialog(onClose: () => void): void {
  useMenuOverlay(true);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      e.stopPropagation();
      close.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
}
