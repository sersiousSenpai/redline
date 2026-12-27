// Memory-by-session (spine): derive "where is the user" from App state, for
// mirroring into the backend ActiveSurface cell (`surface_set_active`). The
// backend cell feeds the Companion's per-turn grounding, `resolve_parent` when
// a new interaction thread is created, and `GET /v1/surface/active`.
//
// Pure so the precedence is unit-testable: the secondary panes are mutually
// exclusive occupants of the center pane, so review > drafter > browser >
// servers wins over the plan/terminal fallbacks.

import type { DocumentKind } from "../workbench/model";

export interface SurfaceInfo {
  kind:
    | "plan"
    | "drafter"
    | "browser"
    | "review"
    | "servers"
    | "memory"
    | "chat"
    | "terminal"
    | "welcome";
  id: string | null;
  label: string | null;
  detail: string | null;
  projectPath: string | null;
  updatedAt: number;
}

export interface SurfaceInputs {
  browserOpen: boolean;
  drafterOpen: boolean;
  reviewOpen: boolean;
  serversOpen: boolean;
  memoryOpen: boolean;
  /** The chat room is the selected surface. Unlike the other center-pane
   *  occupants a chat has an id and a name, because it is a THREAD — and the
   *  agent in it needs to recognize its own room (see `surface_line`'s
   *  self-reference guard). */
  chatOpen: boolean;
  chatId: string | null;
  chatTitle: string | null;
  /** The active plan review session, when one is selected. */
  activeId: string | null;
  planTitle: string | null;
  /** The repo of the tab on screen (`workbench/project.ts`), as the user sees
   *  it: whatever is on screen reports this one. */
  project: string | null;
  /** The browser pane's active tab, when the browser is open. */
  activeTab: { url: string; title: string; browseId: string } | null;
  reviewId: string | null;
  reviewRepo: string | null;
  drafterDraftId: string | null;
  /** The file open in the folder-explorer viewer (terminal-ish context). */
  activeFile: string | null;
  /** Which face the document plate is showing (the focused document kind,
   *  `workbench/view.ts`'s `plateFace`). Optional: callers without it keep the
   *  old plan-wins-over-file precedence, which is
   *  what the pre-existing cases here pin. Supplying it fixes one honest lie —
   *  a folder tab with a file open reported the selected PLAN as the active
   *  surface while the screen showed the viewer, and the Companion grounded on
   *  a document the user could not see. */
  plateMode?: DocumentKind;
  /** Whether any dock terminal exists (the welcome/terminal fallback split). */
  hasTerminal: boolean;
}

export function deriveActiveSurface(s: SurfaceInputs): SurfaceInfo {
  const base = { updatedAt: 0 };
  if (s.reviewOpen) {
    return {
      ...base,
      kind: "review",
      id: s.reviewId,
      label: s.reviewRepo,
      detail: null,
      projectPath: s.project,
    };
  }
  if (s.drafterOpen) {
    return {
      ...base,
      kind: "drafter",
      id: s.drafterDraftId,
      label: null,
      detail: null,
      projectPath: s.project,
    };
  }
  if (s.browserOpen) {
    return {
      ...base,
      kind: "browser",
      id: s.activeTab?.browseId ?? null,
      label: s.activeTab?.title ?? null,
      detail: s.activeTab?.url ?? null,
      projectPath: s.project,
    };
  }
  if (s.serversOpen) {
    // The Localhost grid is machine-scoped, not project-scoped — there is no id
    // and no project path to report, which is exactly what it means for the
    // Companion to say "they're looking at what's running."
    return {
      ...base,
      kind: "servers",
      id: null,
      label: "Localhost",
      detail: null,
      projectPath: null,
    };
  }
  if (s.memoryOpen) {
    // The Memory surface spans the whole lake — machine-scoped like Localhost;
    // the Companion just needs to know "they're looking at their own memory."
    return {
      ...base,
      kind: "memory",
      id: null,
      label: "Memory",
      detail: null,
      projectPath: null,
    };
  }
  if (s.chatOpen) {
    // A chat has no document and no plan margin. It carries an id and a
    // title all the same: it is one named conversation, and the agent inside
    // it keys on that id.
    return {
      ...base,
      kind: "chat",
      id: s.chatId,
      label: s.chatTitle,
      detail: null,
      projectPath: s.project,
    };
  }
  // The file viewer replaces the document body outright, so it outranks a
  // plan session selected underneath it — same precedence the plate itself
  // uses (`plateFace`, workbench/view.ts).
  if (s.plateMode === "file" && s.activeFile) {
    return {
      ...base,
      kind: "terminal",
      id: null,
      label: null,
      detail: s.activeFile,
      projectPath: s.project,
    };
  }
  if (s.activeId) {
    return {
      ...base,
      kind: "plan",
      id: s.activeId,
      label: s.planTitle,
      detail: s.activeFile,
      projectPath: s.project,
    };
  }
  if (s.hasTerminal || s.activeFile) {
    return {
      ...base,
      kind: "terminal",
      id: null,
      label: null,
      detail: s.activeFile,
      projectPath: s.project,
    };
  }
  return {
    ...base,
    kind: "welcome",
    id: null,
    label: null,
    detail: null,
    projectPath: s.project,
  };
}
