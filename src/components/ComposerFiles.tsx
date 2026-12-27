// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
import { useEffect, useRef, type RefObject } from "react";
import { useChatFiles } from "../hooks/useChatFiles";
import type { FileKeeper } from "../lib/attachmentCapture";
import { AttachmentTray } from "./AttachmentTray";

/** What Home's composer asks of its files: take these, does the send wait,
 *  and is this paste a picture. */
export type ComposerFilesHandle = Pick<ReturnType<typeof useChatFiles<string>>, "keep" | "hold" | "onPaste">;

/** The files half of Home's composer (`FrontDoor`): drops, pastes and the
 *  tray. A chunk of its own, so none of it is startup code; the composer
 *  reaches it through `handle` and works without it until it is here. */
export function ComposerFiles({ handle, files, onChange, onError, ...options }: {
  handle: RefObject<ComposerFilesHandle | null>;
  files: string[];
  onChange: (files: string[]) => void;
  onError: (why: string) => void;
  area: RefObject<HTMLElement | null>;
  keeper: FileKeeper;
  send: (how?: string) => void;
  enabled: boolean;
  onHover?: (over: boolean) => void;
}) {
  // Two that land together are both kept.
  const given = useRef(files);
  given.current = files;
  const { error, ...taking } = useChatFiles({
    ...options,
    add: (paths) => onChange(given.current = [...new Set([...given.current, ...paths])]),
  });
  handle.current = taking;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (error) onError(error); }, [error]);
  return <AttachmentTray files={files} onRemove={(path) => onChange(files.filter((file) => file !== path))} />;
}
