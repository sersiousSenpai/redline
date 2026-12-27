// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
import { appendFileContext, splitFileContext } from "../lib/fileDropPaths";

type SetDraft = (next: string | ((previous: string) => string)) => void;

/** A text-only draft seen as its words and its files. The files stay in the
 *  draft (its closing `Context:` list), so they are saved, sent and handed
 *  back with it; the box shows only the words, and the files over them. */
export function useDraftFiles(draft: string, setDraft: SetDraft) {
  const { text, files } = splitFileContext(draft);
  return {
    text,
    files,
    setText: (next: string) => setDraft(appendFileContext(next, files)),
    add: (paths: string[]) => setDraft((current) => appendFileContext(current, paths)),
    remove: (path: string) => setDraft(appendFileContext(text, files.filter((file) => file !== path))),
  };
}
