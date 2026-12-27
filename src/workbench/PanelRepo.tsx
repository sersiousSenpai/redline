// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
//
// The repo Files and Changes are showing: named at the top of both, since
// Changes can commit and push, with the way to another one. A pick here moves
// only the panel (App's `pickPanelRepo`); on a tab with no repo it gives it
// one. Lazy with the panel.

import type { ReactNode } from "react";

import { ProjectPicker, type ProjectOption } from "../components/ProjectPicker";
import { repoName } from "./project";

export interface PanelRepoProps {
  /** The repo on show, or null for none. */
  root: string | null;
  /** The tab's own repo: what the panel shows until the user browses. */
  own: string | null;
  options: ProjectOption[];
  /** Another repo; null goes back to the tab's own. */
  onPick: (path: string | null) => void;
}

function Picker({ root, own, options, onPick, label }: PanelRepoProps & { label: string }) {
  return (
    <ProjectPicker
      value={root === own ? null : root}
      none={own ? `${repoName(own)} (this tab)` : "No repo"}
      noneDetail={own ?? undefined}
      options={options.filter((option) => option.path !== own)}
      display={() => label}
      onChange={onPick}
    />
  );
}

/** The panel's first row: which repo, then what the tab adds. */
export function PanelHead({ children, ...repo }: PanelRepoProps & { children?: ReactNode }) {
  const { root, own, onPick } = repo;
  if (!root) return null;
  return (
    <>
      <div className="rl-rail-head" data-panel-repo={root}>
        <Picker {...repo} label={repoName(root)} />
        {children}
      </div>
      {own && root !== own && (
        <div className="rl-rail-note">
          <span>This tab is in {repoName(own)}.</span>
          <button type="button" className="rl-ch-link" onClick={() => onPick(null)}>
            Back to {repoName(own)}
          </button>
        </div>
      )}
    </>
  );
}

/** No repo in this tab, and the way to give it one. */
export function NoRepo({ children, ...repo }: PanelRepoProps & { children: ReactNode }) {
  return (
    <div className="rl-rail-empty" data-no-repo="">
      <strong>No repo</strong>
      <p>{children}</p>
      <Picker {...repo} label="Pick a repo" />
    </div>
  );
}
