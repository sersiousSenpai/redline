// Synthetic Tauri boundary for the terminal text fixture: a PTY that prints
// one fixed screen and remembers every size it was told.
import { sampleText } from "./sample";

const noop = () => {};
/** Each `pty_spawn` and `pty_resize` size, in order. */
export const ptySizes: { cols: number; rows: number }[] = [];
type Args = Record<string, unknown>;
export async function invoke(cmd: string, args: Args = {}): Promise<unknown> {
  if (cmd === "pty_is_live") return false;
  if (cmd === "pty_resize" || cmd === "pty_spawn") ptySizes.push({ cols: args.cols as number, rows: args.rows as number });
  if (cmd === "pty_spawn") {
    const out = args.onOutput as Channel;
    out.onmessage(new ArrayBuffer(0));
    out.onmessage(new TextEncoder().encode(sampleText()).buffer as ArrayBuffer);
  }
  return null;
}
export class Channel { onmessage: (message: ArrayBuffer) => void = noop; }
export async function listen() { return noop; }
export async function once() { return noop; }
export async function emit() {}
export function convertFileSrc(path: string) { return path; }
export function isTauri() { return false; }
const surface = { onFocusChanged: async () => noop, isFocused: async () => true, onCloseRequested: async () => noop, onDragDropEvent: async () => noop, setFocus: async () => {} };
export function getCurrentWindow() { return surface; }
export function getCurrentWebview() { return surface; }
export function getCurrentWebviewWindow() { return surface; }
