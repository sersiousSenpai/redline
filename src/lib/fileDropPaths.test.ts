// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
import { describe, expect, it } from "vitest";
import { appendFileContext, fileDropPaths, joinMessages, messageLabel, splitFileContext, terminalDropText } from "./fileDropPaths";

describe("file drop contents", () => {
  it("keeps real filename spaces, deduplicates, and rejects control characters", () => {
    expect(fileDropPaths(["/tmp/a b ", "/tmp/a b ", "relative", "/tmp/a\nb", "/tmp/a\u001bb", ""])).toEqual(["/tmp/a b "]);
  });
  it("quotes shell punctuation and apostrophes without executing a command", () => {
    expect(terminalDropText(["/tmp/a b", "/tmp/it's $(touch x);`id`"])).toBe("'/tmp/a b' '/tmp/it'\\''s $(touch x);`id`' ");
    expect(terminalDropText(["/tmp/\rmalicious\n", "bad"])).toBe("");
  });
  it("adds editable context without replacing the user's draft or repeating paths", () => {
    const draft = appendFileContext("Keep this question", ["/tmp/a", "/tmp/a", "/tmp/b"]);
    expect(draft).toBe("Keep this question\n\nContext:\n- /tmp/a\n- /tmp/b");
    expect(appendFileContext(draft, ["/tmp/a"])).toBe(draft);
    expect(appendFileContext("", ["/tmp/a"])).toBe("Context:\n- /tmp/a");
  });
  it("reads a message back into its words and its files, exactly as typed", () => {
    for (const text of ["", "Look at this", "trailing newline\n", "a\n\n", "Context: not a list", "- /not/a/file"]) {
      expect(splitFileContext(appendFileContext(text, ["/tmp/a b.png", "/tmp/c"]))).toEqual({ text, files: ["/tmp/a b.png", "/tmp/c"] });
    }
    expect(splitFileContext("no files")).toEqual({ text: "no files", files: [] });
    // Only a closing list is files: words after it are the user's.
    expect(splitFileContext("Context:\n- /tmp/a\n\nand so on").files).toEqual([]);
    expect(splitFileContext("see Context:\n- /tmp/a").files).toEqual([]);
  });
  it("joins a handed-back message to a draft with one list of files", () => {
    expect(joinMessages("first\n\nContext:\n- /a", "second\n\nContext:\n- /b\n- /a")).toBe("first\n\nsecond\n\nContext:\n- /a\n- /b");
    expect(joinMessages("", "typed")).toBe("typed");
    expect(joinMessages("typed", " ")).toBe("typed");
    expect(messageLabel("Context:\n- /a/shot 1.png\n- /a/b.md")).toBe("shot 1.png, b.md");
    expect(messageLabel("Why?\n\nContext:\n- /a/shot.png")).toBe("Why?");
  });
});
