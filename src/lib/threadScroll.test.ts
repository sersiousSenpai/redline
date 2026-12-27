import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { afterScroll, FOLLOW_WITHIN_PX, newestHidden, onNewTurn, outgrown, restAt, type Place } from "./threadScroll";

const place = (over: Partial<Place>): Place => {
  const p = { top: 0, end: 0, max: 0, start: null, ...over };
  return { latest: p.end, ...p };
};

describe("where a thread comes to rest", () => {
  it("BC-38 follows a reply that fits, and holds one that doesn't at its start", () => {
    expect(restAt("read", place({ end: 500, max: 500, start: 700 }))).toBe(500);
    expect(restAt("read", place({ end: 1500, max: 1500, start: 700 }))).toBe(700);
    // No reply yet: the question is followed.
    expect(restAt("read", place({ end: 1500, max: 1500 }))).toBe(1500);
  });
  it("BC-38 after “Jump to latest” follows to the end, and never moves a reader who has the scroll", () => {
    expect(restAt("end", place({ end: 1500, max: 1500, start: 700 }))).toBe(1500);
    expect(restAt("free", place({ end: 1500, max: 1500, start: 700 }))).toBeNull();
  });
  it("moves by nothing as the reply outgrows the view: the two rules meet there", () => {
    const at = (end: number) => restAt("read", place({ end, max: end, start: 700 }));
    expect([698, 699, 700, 701, 900].map(at)).toEqual([698, 699, 700, 700, 700]);
    expect(outgrown(place({ end: 700, start: 700 }))).toBe(false);
    expect(outgrown(place({ end: 701, start: 700 }))).toBe(true);
  });
});

describe("a scroll the reader made", () => {
  const at = (top: number, start: number | null = null) => place({ top, end: 1000, max: 1000, start });
  it("BC-38 up hands them the scroll, however little", () => {
    expect(afterScroll("end", 1000, at(997))).toBe("free");
    expect(afterScroll("read", 1000, at(400))).toBe("free");
  });
  it("is told from content that shrank and pulled the view up to its new end", () => {
    expect(afterScroll("read", 1400, at(1000))).toBe("read");
    expect(afterScroll("end", 1400, at(1000))).toBe("end");
  });
  it("BC-38 down follows again within 48 px of the end, and not before", () => {
    expect(FOLLOW_WITHIN_PX).toBe(48);
    expect(afterScroll("free", 200, at(952))).toBe("free");
    expect(afterScroll("free", 200, at(953))).toBe("read");
  });
  it("back at the end of a reply already past the view, follows its end rather than pulling them up to its start", () => {
    expect(afterScroll("free", 200, at(1000, 300))).toBe("end");
    expect(afterScroll("read", 300, at(700, 300))).toBe("free");
  });
});

describe("a new turn", () => {
  it("BC-38 is held at its start again, unless the reader is reading something else", () => {
    expect(onNewTurn("end", false)).toBe("read");
    expect(onNewTurn("read", false)).toBe("read");
    // Still held at the reply before it, which a queued message followed.
    expect(onNewTurn("read", true)).toBe("free");
    expect(onNewTurn("free", false)).toBe("free");
  });
});

it("offers “Jump to latest” once a line or two of the newest text is out of view", () => {
  expect(newestHidden(place({ top: 952, end: 1000 }))).toBe(false);
  expect(newestHidden(place({ top: 951, end: 1000 }))).toBe(true);
  // A composer below the text, in the same scroller, is not text.
  expect(newestHidden(place({ top: 700, end: 1000, latest: 740 }))).toBe(false);
});

describe("every chat that streams a reply scrolls by this rule", () => {
  const read = (file: string) => readFileSync(join(process.cwd(), "src/components", file), "utf8");
  const chats = ["ChatRoom", "BrowserChat", "MissionChat", "MemoryAsk", "VoicePanel", "CommentThread", "ReviewThread", "DrafterSidecar"].map((name) => `${name}.tsx`);
  it.each(chats)("%s", (file) => {
    const src = read(file);
    expect(src).toMatch(/= useStickToBottom<HTMLDivElement>\(/);
    expect(src).toMatch(file === "BrowserChat.tsx" ? /<StatusRail\s+away=\{away\}/ : /<JumpToLatest\b/);
    expect(src, "it sets its own scroll").not.toMatch(/scrollTop\s*=[^=]/);
  });
  it("and none is left out: a file that draws a live ReplyBlock is on the list", () => {
    const live = readdirSync(join(process.cwd(), "src/components"), { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".tsx") && !file.includes(".test.") && file !== "ReplyBlock.tsx")
      .filter((file) => /<ReplyBlock\b[^>]*phase=(?:"live"|\{live)/.test(read(file)));
    expect(live.sort()).toEqual([...chats].sort());
  });
  it("the Agent tab, by its own hook, because it loads in pages", () => {
    const src = read("agent/SessionConversation.tsx");
    expect(src).toContain("useConversationScroll({");
    expect(src).toContain("<JumpToLatest");
    expect(read("agent/useConversationScroll.ts")).toContain('from "../../lib/threadScroll"');
  });
});
