// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
import { isEditableTarget } from "./landing";
import type { Surface } from "../config/workspace";
import type { DocumentKind } from "../workbench/model";

/** What a plan arriving from a session does to the reader.
 *
 *  - `focus`: select it. On the document surface that brings it on screen
 *    (from the Front Door the plate turns into the plan); on a masked surface
 *    (browser, memory, runs) it becomes what you come back to, and the
 *    surface itself is left alone — the caller offers a Review instead.
 *    Only for a plan that has you there: a new one while you are still where
 *    you launched it, or a new version of the one you are viewing.
 *  - `flash`: everything else — you went somewhere else, you are writing, you
 *    are reading another plan or a file, or looking back at an older version
 *    of this one. Nothing moves and no tab opens: the arrival marks its
 *    sidebar row (a pulse until it is opened) and says so in a brief notice
 *    with Open.
 *  - `handoff`: it is the plan you launched with ⏎ from the door you are
 *    still in, and you have begun nothing new there since. That ⏎ was the
 *    gesture and this is what it asked for: the door hands off into the plan.
 *  - `none`: the plan Redline already has, back unchanged. Nothing is news. */
export type ArrivalFocus = "focus" | "flash" | "handoff" | "none";

export interface ArrivalState {
  /** The session on screen, or null. */
  activeId: string | null;
  /** The session the plan belongs to. */
  sessionId: string;
  /** What the active tab shows (`workbench/view.ts`). */
  surface: Surface;
  /** The focused document face: the door, the plan, or a file. */
  plateMode: DocumentKind;
  /** The version the reader chose to look back at; null is the latest. */
  viewedVersion?: number | null;
  /** The user is writing (see `writingNow`). */
  writing?: boolean;
  /** It is the user's own launch from the door they are still in
   *  (`ownDoorLaunch`). */
  ownDoorLaunch?: boolean;
  /** A sent set of marks is waiting for this revision. */
  awaited?: boolean;
  /** A new plan, and you are still where it was launched (`stillAtLaunch`). */
  here?: boolean;
  /** The same plan again, held as the version it already is. */
  unchanged?: boolean;
  /** …because it was reattached: nobody has to be told. */
  restored?: boolean;
}

export function arrivalFocus(state: ArrivalState): ArrivalFocus {
  const onPlate = state.surface === "document";
  // Its agent waits on it again, so unless it is on screen it is news.
  if (state.unchanged) return state.restored || (onPlate && state.plateMode === "plan" && state.activeId === state.sessionId) ? "none" : "flash";
  if (state.ownDoorLaunch) return "handoff";
  if (onPlate && state.plateMode === "file") return "flash";
  // A new version of the plan already selected is the answer waited for: it
  // lands in place, even mid-sentence — the caret stays put either way —
  // unless the reader chose an older version without sending marks.
  if (state.activeId === state.sessionId) {
    if (state.writing && !(onPlate && state.plateMode === "plan")) return "flash";
    return onPlate && state.plateMode === "plan" && state.viewedVersion != null && !state.awaited ? "flash" : "focus";
  }
  if (!state.here || state.writing) return "flash";
  return onPlate && state.plateMode === "plan" ? "flash" : "focus";
}

/** The open door, as an arriving plan finds it. */
export interface DoorAtArrival {
  open: boolean;
  /** The launch the door is showing in place: set by ⏎ in the open door,
   *  cleared when the door closes or takes up a chat. */
  showing: string | null;
  /** What is in its composer now. */
  draft: string;
  attachments: number;
  /** When a key was last typed into a text field (`isWritingKey`). */
  typedAt: number;
  /** One of its menus or pickers is open (the project, the model): someone
   *  setting up what comes next. */
  choosing: boolean;
}

/** Whether a plan arriving as `launchId` is the user's own launch from the
 *  door, which is still open on it with nothing new begun: no sentence or
 *  attachment put in the composer since, no key typed there in the last
 *  WRITING_MS — someone who typed and cleared a sentence, or is mid-word in
 *  an input method, is still composing — and no menu of its open. Anything
 *  begun keeps the door, and the plan flashes like any other. */
export function ownDoorLaunch(door: DoorAtArrival, launchId: string | null | undefined, now: number): boolean {
  return door.open && !!launchId && door.showing === launchId && !door.draft.trim() && door.attachments === 0 && now - door.typedAt >= WRITING_MS && !door.choosing;
}

/** How long a keystroke keeps someone writing, as far as an arrival goes. */
export const WRITING_MS = 5000;

/** Where the caret is someone composing: the door's layer, and a
 *  conversation's compact composer (D27, the chat and Agent panes'). */
const ISLAND = ".rl-frontdoor-focus, [data-compact-composer]";

/** A keystroke that counts as writing: into a text field, never the
 *  terminal — its caret is the shell's, and waiting at a prompt for the
 *  plan is exactly when the plan should come on screen. */
export function isWritingKey(target: EventTarget | null): boolean {
  return target instanceof Element && isEditableTarget(target as HTMLElement) && !target.closest(".xterm");
}

/** Whether the user is writing when a plan arrives: the caret is in the
 *  door or a compact composer, or in a text field holding words,
 *  or they typed into one in the last WRITING_MS. */
export function writingNow(active: Element | null, typedAt: number, now: number): boolean {
  if (now - typedAt < WRITING_MS) return true;
  if (!active || active.closest(".xterm")) return false;
  if (active.closest(ISLAND)) return true;
  if (!isEditableTarget(active as HTMLElement)) return false;
  const words = active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement ? active.value : active.textContent;
  return !!words?.trim();
}

/** The arrival notice's copy. "Intercepted" described the mechanism, not the
 *  news — the news is that a plan is here, or a new version of the one you
 *  are reading. */
export function arrivalMessage(title: string | null | undefined, revision = false, unchanged = false): string {
  const t = title?.trim(), news = unchanged ? "Waiting for you" : revision ? "New version" : "New plan";
  return t ? `${news} · ${t}` : news;
}
