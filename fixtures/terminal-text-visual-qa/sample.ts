// The one screen every renderer draws: the plain lines first (what the
// spacing and stem numbers are measured on; the CoreText reference draws the
// same ones), then colour, weight, box drawing and dim text.
export const PLAIN_LINES = [
  "robin@mac redline % git status --short --branch",
  "## main...origin/main [ahead 3]  modified: src/App.tsx",
  "The quick brown fox jumps over the lazy dog 0123456789",
  "illicit WWW mmm {[()]} <=> != === -> :: // /* */ `~^|\\",
  "const width = Math.round(advance * ratio) - floor; // px",
];
const c = (n: number | string, s: string) => `\x1b[${n}m${s}\x1b[0m`;
const rgb = (hex: string, s: string) => {
  const n = parseInt(hex.slice(1), 16);
  return c(`38;2;${n >> 16};${(n >> 8) & 255};${n & 255}`, s);
};
export function sampleText(): string {
  const names = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"];
  return [
    ...PLAIN_LINES,
    "",
    names.map((n, i) => c(30 + i, n)).join(" "),
    names.map((n, i) => c(90 + i, n)).join(" "),
    names.map((n, i) => c(`1;${30 + i}`, n)).join(" "),
    `${c(1, "bold text")} ${c(2, "dim text")} ${c(3, "italic text")} ${c(4, "underlined")} ${c(7, " inverse ")}`,
    `${rgb("#d97757", "accent d97757")} ${rgb("#999999", "grey 999999")} ${rgb("#767676", "grey 767676")} ${rgb("#b1b9f9", "blue b1b9f9")}`,
    `${rgb("#4eba65", "ok 4eba65")} ${rgb("#ff6b80", "error ff6b80")} ${rgb("#505050", "grey 505050")} ${rgb("#5769f7", "blue 5769f7")}`,
    "┌──────────────┬──────────────┐ ▁▂▃▄▅▆▇█ ░▒▓",
    "│ box drawing  │ 漢字 wide    │ ⎿ ✳ ❯ ● ✓",
    "└──────────────┴──────────────┘",
    "",
  ].join("\r\n");
}
