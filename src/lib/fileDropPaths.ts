// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian

/** Preserve spaces in real filenames, reject terminal control sequences, and deduplicate. */
export function fileDropPaths(paths: readonly string[]): string[] {
  // eslint-disable-next-line no-control-regex
  return [...new Set(paths.filter(path => path.startsWith("/") && !/[\u0000-\u001f\u007f]/.test(path)))];
}

/** A message and the files under it. They travel as text, a closing
 *  `Context:` list, so the agent reads the paths, a stored message keeps its
 *  files, and a box that holds only text can hold files too. */
export function splitFileContext(message: string): { text: string; files: string[] } {
  const list = message.match(/(?:^|\n\n)Context:\n((?:- \/[^\n]*(?:\n|$))+)$/);
  return list
    ? { text: message.slice(0, list.index), files: fileDropPaths(list[1].split("\n").map(line => line.slice(2))) }
    : { text: message, files: [] };
}

/** The message with these files under it, beside any it already has. */
export function appendFileContext(message: string, paths: readonly string[]): string {
  const { text, files } = splitFileContext(message);
  const all = fileDropPaths([...files, ...paths]);
  return all.length ? `${text}${text ? "\n\n" : ""}Context:\n${all.map(path => `- ${path}`).join("\n")}` : message;
}

/** Two messages as one, their files together at the end. */
export function joinMessages(first: string, second: string): string {
  const [a, b] = [splitFileContext(first), splitFileContext(second)];
  return appendFileContext([a.text, b.text].filter(text => text.trim()).join("\n\n"), [...a.files, ...b.files]);
}

/** A message on one line: its words, or its files' names when it has none. */
export function messageLabel(message: string): string {
  const { text, files } = splitFileContext(message);
  return text.trim() || files.map(path => path.split("/").pop()).join(", ");
}

/** A prompt insertion only: never append Enter. */
export function terminalDropText(paths: readonly string[]): string {
  const accepted = fileDropPaths(paths);
  return accepted.length ? accepted.map(path => `'${path.replace(/'/g, `'\\''`)}'`).join(" ") + " " : "";
}
