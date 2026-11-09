// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian

/** Preserve spaces in real filenames, reject terminal control sequences, and deduplicate. */
export function fileDropPaths(paths: readonly string[]): string[] {
  // eslint-disable-next-line no-control-regex
  return [...new Set(paths.filter(path => path.startsWith("/") && !/[\u0000-\u001f\u007f]/.test(path)))];
}

/** Editable context for text-only composers; the existing send path persists it. */
export function appendFileContext(draft: string, paths: readonly string[]): string {
  const existing = new Set(draft.split("\n").filter(line => line.startsWith("- /")).map(line => line.slice(2)));
  const added = fileDropPaths(paths).filter(path => !existing.has(path));
  return added.length ? `${draft}${draft ? "\n\n" : ""}Context:\n${added.map(path => `- ${path}`).join("\n")}` : draft;
}

/** A prompt insertion only: never append Enter. */
export function terminalDropText(paths: readonly string[]): string {
  const accepted = fileDropPaths(paths);
  return accepted.length ? accepted.map(path => `'${path.replace(/'/g, `'\\''`)}'`).join(" ") + " " : "";
}
