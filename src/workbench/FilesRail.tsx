// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
//
// The rail's Files tab (W4): the project tree of the tab's repo, or of the
// one browsed to in its header (PanelRepo), with git
// badges from `git_gui_status`, file-type icons, and the preview / pin /
// ⌘-click-tab opens of `FileTree`. Mounted only while the tab is shown, so
// its status reads stop the moment another tab is.

import { memo, useMemo } from "react";
import { Search } from "lucide-react";

import { FileTree, type FileOpenMode } from "../components/FileTree";
import { NoRepo, PanelHead, type PanelRepoProps } from "./PanelRepo";
import { treeGitStatus, useRepoStatus } from "./useRepoStatus";
import "./rail.css";

export interface FilesRailProps extends PanelRepoProps {
  activeFile: string | null;
  onOpenFile: (path: string, mode: FileOpenMode) => void;
  /** ⌘P over this root. */
  onQuickOpen: (root: string) => void;
}

function FilesRailBase({ activeFile, onOpenFile, onQuickOpen, ...repo }: FilesRailProps) {
  const { root } = repo;
  const { status } = useRepoStatus(root);
  const git = useMemo(() => (root ? treeGitStatus(root, status) : null), [root, status]);
  const changed = git?.files.size ?? 0;
  if (!root) return <NoRepo {...repo}>Pick one and its files show here.</NoRepo>;
  return (
    <>
      <PanelHead {...repo}>
        {changed > 0 && <span className="rl-rail-fact">{changed} changed</span>}
        <span className="rl-rail-spacer" />
        <button type="button" className="rl-rail-icon" title="Go to file (⌘P)" aria-label="Go to file" onClick={() => onQuickOpen(root)}>
          <Search size={14} aria-hidden />
        </button>
      </PanelHead>
      <div className="rl-rail-scroll rl-thin-scroll-y" style={{ padding: "4px 6px" }}>
        <FileTree key={root} root={root} activeFile={activeFile} onOpenFile={(path, mode) => onOpenFile(path, mode ?? "preview")} git={git} />
      </div>
    </>
  );
}

export const FilesRail = memo(FilesRailBase);
export default FilesRail;
