// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
//
// Redline's own copies of what is dropped into or pasted into a chat or a
// comment, made by the two Rust commands (`fsbrowse.rs`). `owner` is what the
// copies are kept under and deleted with: a plan session's id, `chat-<id>`,
// `browse-<id>`, `mission-<id>`, `draft-<id>`, `review-<id>`,
// `agent-<terminal>`, or `home` until what they were given to exists.
import { invoke } from "@tauri-apps/api/core";
import type { CommentAttachment } from "../types";
import { fileExists } from "./fileLinks";
import { appendFileContext, fileDropPaths } from "./fileDropPaths";
import { isPicture } from "./pictures";

/** Copies a file that has a path. */
export function importFile(owner: string, srcPath: string): Promise<CommentAttachment> {
  return invoke("import_attachment", { sessionId: owner, srcPath });
}

/** Saves a pasted file, which has no path: it is bytes on the clipboard. */
export async function savePasted(owner: string, file: File): Promise<CommentAttachment> {
  return invoke("save_attachment", {
    sessionId: owner,
    // A pasted screenshot often has no name at all.
    filename: file.name || `pasted-${extensionFor(file.type)}`,
    base64Data: await fileToBase64(file),
  });
}

/** Whose files these are, and which it can already read where they are. */
export interface FileKeeper {
  owner: string;
  /** Folders the agent works in: a file there is meant where it is. */
  inPlace?: readonly (string | null | undefined)[];
  /** The agent runs in a terminal and asks before it reads elsewhere, so only
   *  what may vanish or has no other name worth keeping is copied. */
  terminal?: boolean;
}

// macOS clears these on its own: a screenshot dragged from its corner
// thumbnail is gone seconds after the drop.
const PASSING = /^\/(private\/)?(var\/folders|tmp)\/|\/Library\/Caches\//;

/** Keeps what was dropped and pasted, and says where each file now is.
 *  Folders and files too large to copy go by the path they came with. */
export async function keepFiles({ owner, inPlace = [], terminal }: FileKeeper, dropped: readonly string[], pasted: readonly File[] = []): Promise<{ paths: string[]; error: string | null }> {
  const paths: string[] = [];
  let error: string | null = null;
  const homes = inPlace.flatMap((dir) => (dir ? [`${dir.replace(/\/+$/, "")}/`] : []));
  for (const path of fileDropPaths(dropped)) {
    const passing = PASSING.test(path);
    if (!passing && (homes.some((home) => path.startsWith(home)) || (terminal && !isPicture(path)))) {
      paths.push(path);
      continue;
    }
    try {
      paths.push((await importFile(owner, path)).path);
    } catch (reason) {
      const there = await invoke("list_dir", { path }).then(() => true, () => fileExists(path)).catch(() => false);
      if (there) paths.push(path);
      else error = String(reason);
    }
  }
  for (const file of pasted) {
    try {
      paths.push((await savePasted(owner, file)).path);
    } catch (reason) {
      error = String(reason);
    }
  }
  return { paths, error };
}

/** The first message of a chat the front door starts: its files move into the
 *  chat's own folder, where its agent can read them. */
export async function firstMessage(text: string, files: readonly string[], keeper: FileKeeper): Promise<string> {
  return appendFileContext(text, (await keepFiles(keeper, files)).paths);
}

/** A plausible filename suffix for a clipboard image with no name. */
function extensionFor(mime: string): string {
  const sub = mime.split("/")[1] ?? "bin";
  return sub === "jpeg" ? "image.jpg" : `image.${sub}`;
}

/** Read a `File` as bare base64 (no `data:` prefix) for `save_attachment`. */
function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(`could not read ${file.name}`));
    reader.onload = () => {
      const result = String(reader.result ?? "");
      // FileReader hands back `data:<mime>;base64,<payload>`; Rust wants the
      // payload alone.
      const comma = result.indexOf(",");
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.readAsDataURL(file);
  });
}
