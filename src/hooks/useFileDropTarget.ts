// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { registerFileDropTarget } from "../lib/nativeFileDrop";

/** Register a mounted surface without rebinding native listeners on each keystroke. */
export function useFileDropTarget<T extends HTMLElement>(ref: RefObject<T | null>, onDrop: (paths: string[]) => void, enabled = true, onHover?: (over: boolean) => void) {
  const handler = useRef(onDrop);
  useLayoutEffect(() => { handler.current = onDrop; });
  useEffect(() => {
    const el = ref.current;
    if (!el || !enabled) return;
    return registerFileDropTarget(el, paths => handler.current(paths), onHover);
  }, [ref, enabled, onHover]);
}
