// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian

/** The files a paste brings, or none when it is a paste of text: a sheet or a
 *  document copies its words with a picture of them, and the words are what
 *  was meant. A picture copied off a web page brings only its own address.
 *  Read while the event runs: the clipboard is empty after it. */
export function clipboardFiles(clip: DataTransfer | null): File[] {
  const files = [...clip?.items ?? []].flatMap((item) => (item.kind === "file" && item.getAsFile()) || []);
  if (!files.length) return files;
  const text = clip?.getData("text/plain")?.trim() ?? "";
  return !text || (/^\w+:\/\/\S+$/.test(text) && !/<table/i.test(clip?.getData("text/html") ?? "")) ? files : [];
}
