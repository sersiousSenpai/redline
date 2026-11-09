// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
import { describe, expect, it } from "vitest";
import { appendFileContext, fileDropPaths, terminalDropText } from "./fileDropPaths";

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
});
