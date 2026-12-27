// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));

import { ChangesRail } from "./ChangesRail";
import { FilesRail } from "./FilesRail";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const ATLAS = "/w/atlas";
const TRAY = "/w/tray";
const OPTIONS = [ATLAS, TRAY].map((path) => ({ path, name: path.slice(3), source: "session" as const }));
const status = { branch: "main", head: "a", upstream: null, ahead: 0, behind: 0, inProgress: null, staged: [{ path: "a.ts", status: "M" }], unstaged: [], conflicted: [] };

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  invokeMock.mockReset();
  invokeMock.mockImplementation(async (cmd: string) => (cmd === "git_gui_status" ? status : cmd === "git_gui_commit" ? { ok: true } : []));
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const changes = async (repo: string | null, own: string | null, onPick = vi.fn()) => {
  await act(async () => root.render(<ChangesRail key={repo} root={repo} own={own} options={OPTIONS} onPick={onPick} onOpenDiff={vi.fn()} />));
  await act(async () => {});
  return onPick;
};
const button = (text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.includes(text));
const box = () => host.querySelector<HTMLTextAreaElement>("textarea")!;
const typeInto = (value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box(), value);
    box().dispatchEvent(new Event("input", { bubbles: true }));
  });
const repos = (cmd: string) => invokeMock.mock.calls.filter(([c]) => c === cmd).map(([, args]) => (args as { repo: string }).repo);

describe("Changes acts on the repo it names", () => {
  it("no repo: nothing to commit or push with, git is never asked, and a way to pick one", async () => {
    await changes(null, null);
    expect(host.querySelector("[data-no-repo]")?.textContent).toContain("No repo");
    expect(button("Commit")).toBeUndefined();
    expect(host.querySelector("textarea")).toBeNull();
    expect(button("Pick a repo")).toBeDefined();
    expect(invokeMock.mock.calls.filter(([c]) => /^(git_|review_)/.test(c as string))).toEqual([]);
  });

  it("commits in the repo on show, not the tab's own", async () => {
    await changes(TRAY, ATLAS);
    expect(host.querySelector("[data-panel-repo]")?.textContent).toContain("tray");
    expect(host.textContent).toContain("This tab is in atlas.");
    await typeInto("turn the crowns");
    expect(button("Commit")!.title).toContain("tray");
    await act(async () => button("Commit")!.click());
    expect(repos("git_gui_commit")).toEqual([TRAY]);
    expect(new Set(repos("git_gui_status"))).toEqual(new Set([TRAY]));
  });

  it("a message stays with the repo it was typed for", async () => {
    await changes(TRAY, ATLAS);
    await typeInto("for tray");
    await changes(ATLAS, ATLAS);
    expect(box().value).toBe("");
    await changes(TRAY, ATLAS);
    expect(box().value).toBe("for tray");
  });

  it("browsing goes back to the tab's own repo; on it there is nothing to go back to", async () => {
    const onPick = await changes(TRAY, ATLAS);
    await act(async () => button("Back to atlas")!.click());
    expect(onPick).toHaveBeenCalledWith(null);
    await changes(ATLAS, ATLAS);
    expect(host.querySelector(".rl-rail-note")).toBeNull();
  });

  it("a folder git can't read is named, and has no commit box", async () => {
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "git_gui_status") throw "not a git repository";
      return [];
    });
    await changes(TRAY, null);
    expect(host.textContent).toContain("No changes to show for tray");
    expect(host.querySelector("textarea")).toBeNull();
  });
});

describe("Files", () => {
  it("no repo: says so, with the way to pick one, and reads no folder", async () => {
    await act(async () => root.render(<FilesRail root={null} own={null} options={OPTIONS} onPick={vi.fn()} activeFile={null} onOpenFile={vi.fn()} onQuickOpen={vi.fn()} />));
    expect(host.querySelector("[data-no-repo]")?.textContent).toContain("No repo");
    expect(button("Pick a repo")).toBeDefined();
    expect(invokeMock).not.toHaveBeenCalled();
  });
});
