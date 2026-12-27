// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const calls: [string, Record<string, unknown>][] = [];
const refuses = new Map<string, string>();
const folders = new Set<string>();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, args: Record<string, string>) => {
    calls.push([cmd, args]);
    if (cmd === "import_attachment") {
      const why = refuses.get(args.srcPath);
      if (why) throw why;
      return { path: `/data/${args.sessionId}/${args.srcPath.split("/").pop()}` };
    }
    if (cmd === "save_attachment") return { path: `/data/${args.sessionId}/${args.filename}` };
    if (cmd === "list_dir") {
      if (folders.has(args.path)) return [];
      if (args.path === "/big") return [{ name: "film.mov", isDir: false }];
      throw "not a folder";
    }
    return null;
  },
}));
import { firstMessage, keepFiles } from "./attachmentCapture";
import { clipboardFiles } from "./clipboardFiles";

beforeEach(() => { calls.length = 0; });
afterEach(() => { refuses.clear(); folders.clear(); });
const copied = () => calls.filter(([cmd]) => cmd === "import_attachment").map(([, args]) => args.srcPath);

describe("keeping what a chat is given", () => {
  it("copies everything outside the chat's repo, and leaves the repo's own files where they are", async () => {
    const kept = await keepFiles({ owner: "chat-1", inPlace: ["/w/redline/", null] }, ["/w/redline/src/a.ts", "/w/redline-old/b.ts", "/Users/me/Desktop/shot.png", "relative.png"]);
    expect(kept).toEqual({ paths: ["/w/redline/src/a.ts", "/data/chat-1/b.ts", "/data/chat-1/shot.png"], error: null });
    expect(copied()).toEqual(["/w/redline-old/b.ts", "/Users/me/Desktop/shot.png"]);
  });

  it("copies what macOS will delete, wherever it is", async () => {
    const passing = ["/var/folders/9x/T/TemporaryItems/NSIRD_screencaptureui_a/Screenshot.png", "/private/tmp/x.txt", "/Users/me/Library/Caches/com.redline.app/drops/1/s.png"];
    await keepFiles({ owner: "agent-t1", terminal: true, inPlace: ["/private/tmp"] }, passing);
    expect(copied()).toEqual(passing);
  });

  it("a terminal's agent opens files itself, so only pictures are copied for it", async () => {
    const { paths } = await keepFiles({ owner: "home", terminal: true, inPlace: ["/w/redline"] }, ["/w/other/a.ts", "/w/redline/logo.png", "/Users/me/Desktop/shot.PNG"]);
    expect(paths).toEqual(["/w/other/a.ts", "/w/redline/logo.png", "/data/home/shot.PNG"]);
  });

  it("keeps a folder or a file too large by its path, and says so when a file is gone", async () => {
    folders.add("/w/folder");
    refuses.set("/w/folder", "folders can't be attached — pick a file");
    refuses.set("/big/film.mov", "that file is too large");
    refuses.set("/var/folders/gone.png", "No such file");
    expect(await keepFiles({ owner: "chat-1" }, ["/w/folder", "/big/film.mov", "/var/folders/gone.png"])).toEqual({ paths: ["/w/folder", "/big/film.mov"], error: "No such file" });
  });

  it("saves a pasted picture that has no name", async () => {
    const { paths } = await keepFiles({ owner: "browse-b" }, [], [new File([new Uint8Array([1, 2])], "", { type: "image/jpeg" }), new File(["x"], "note.txt")]);
    expect(paths).toEqual(["/data/browse-b/pasted-image.jpg", "/data/browse-b/note.txt"]);
    expect(calls[0][1].base64Data).toBe("AQI=");
  });

  it("a chat the front door starts opens with its files in its own folder", async () => {
    expect(await firstMessage("", ["/data/home/shot.png"], { owner: "chat-9" })).toBe("Context:\n- /data/chat-9/shot.png");
    expect(await firstMessage("Why?", ["/data/home/shot.png"], { owner: "chat-9" })).toBe("Why?\n\nContext:\n- /data/chat-9/shot.png");
  });
});

describe("what a paste brings", () => {
  const png = new File([""], "image.png", { type: "image/png" });
  const clip = (files: File[], data: Record<string, string> = {}) =>
    ({ items: [...files.map((file) => ({ kind: "file", getAsFile: () => file })), ...Object.keys(data).map((type) => ({ kind: "string", type, getAsFile: () => null }))], getData: (type: string) => data[type] ?? "" }) as unknown as DataTransfer;

  it("is the picture when there is only a picture", () => {
    expect(clipboardFiles(clip([png]))).toEqual([png]);
    // Copied off a page, a picture brings its own address.
    expect(clipboardFiles(clip([png], { "text/plain": "https://a.b/c.png", "text/html": '<img src="https://a.b/c.png">' }))).toEqual([png]);
  });

  it("is the words when there are words, even beside a picture of them", () => {
    expect(clipboardFiles(clip([], { "text/plain": "hello" }))).toEqual([]);
    expect(clipboardFiles(clip([png], { "text/plain": "Q1\t40", "text/html": "<table>" }))).toEqual([]);
    expect(clipboardFiles(clip([png], { "text/plain": "https://a.b", "text/html": "<table><td>https://a.b" }))).toEqual([]);
    expect(clipboardFiles(null)).toEqual([]);
  });
});
