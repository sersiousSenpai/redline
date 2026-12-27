// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";

import { dropListener } from "../lib/dropListener";
import { memoryTrouble, readMemoryStatus, type MemoryStatus } from "../lib/memoryStatus";
import { usePoll } from "./usePoll";

/** What is wrong with memory's record (`memoryTrouble`), or null. Read on
 *  mount and whenever memory changes, a burst of changes once; the slow poll
 *  is for a change nobody announced, and rests while the window is hidden. */
export function useMemoryTrouble(): string | null {
  const [trouble, setTrouble] = useState<string | null>(null);
  const read = usePoll(() => readMemoryStatus<MemoryStatus | null>(), 5 * 60_000, {
    pauseWhenHidden: true,
    onResult: (status) => setTrouble(memoryTrouble(status, Date.now())),
  });
  useEffect(() => {
    let coalesce: number | undefined;
    const un = listen("memory-changed", () => {
      window.clearTimeout(coalesce);
      coalesce = window.setTimeout(read, 1_000);
    });
    return () => {
      window.clearTimeout(coalesce);
      void un.then(dropListener);
    };
  }, [read]);
  return trouble;
}
