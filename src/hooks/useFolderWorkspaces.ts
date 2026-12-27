// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
import { useCallback, useEffect, useMemo } from "react";
import { invoke } from "@tauri-apps/api/core";

import type { FolderTab } from "../types";
import { usePersistedState } from "../theme/usePersistedState";

/** Basename of an absolute path, for the pickers' labels. Trailing slashes are
 *  trimmed so `/a/b/` and `/a/b` both label as `b`; the filesystem root falls
 *  back to the raw path. */
function basename(path: string): string {
  const trimmed = path.replace(/\/+$/, "");
  const idx = trimmed.lastIndexOf("/");
  const name = idx >= 0 ? trimmed.slice(idx + 1) : trimmed;
  return name || path;
}

/** The folders Redline has seen: every repo a terminal was in, and every one
 *  picked in the side panel. A list to pick from and nothing more — which repo
 *  a tab is in is the tab's own (`workbench/project.ts`). Paths persist across
 *  restarts; a since-deleted folder is dropped on first use. */
export function useFolderWorkspaces() {
  // Persist only the durable identity (paths); rebuild FolderTab ids/names so
  // a hand-edited or stale store can't carry a malformed object forward.
  const [folderPaths, setFolderPaths] = usePersistedState<string[]>(
    "redline.folders.open",
    [],
  );

  const openFolders: FolderTab[] = useMemo(
    () =>
      folderPaths.map((path) => ({ id: path, path, name: basename(path) })),
    [folderPaths],
  );

  const openFolder = useCallback(
    (path: string) => {
      setFolderPaths((prev) => (prev.includes(path) ? prev : [...prev, path]));
    },
    [setFolderPaths],
  );

  // On mount, drop persisted folders whose path no longer lists — a project
  // moved or deleted since last session shouldn't haunt the pickers.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const checks = await Promise.all(
        folderPaths.map(async (path) => {
          try {
            await invoke("list_dir", { path });
            return path;
          } catch {
            return null;
          }
        }),
      );
      if (cancelled) return;
      const alive = checks.filter((p): p is string => p !== null);
      if (alive.length !== folderPaths.length) setFolderPaths(alive);
    })();
    return () => {
      cancelled = true;
    };
    // Intentionally mount-only: this is a one-time reconciliation, not a
    // live invariant. Subsequent opens are validated as they happen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return { openFolders, openFolder };
}
