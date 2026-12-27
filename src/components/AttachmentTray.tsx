// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
import { Paperclip, X } from "lucide-react";
import { isPicture, usePicture } from "../lib/pictures";
import "./AttachmentTray.css";

/** The files a message carries: above its text in the box, where each can be
 *  taken out, and under it once sent. A picture shows as itself, in a box of a
 *  set height, so its arrival moves nothing. */
export function AttachmentTray({ files, onRemove }: { files: readonly string[]; onRemove?: (path: string) => void }) {
  if (!files.length) return null;
  return (
    <div className="rl-files" data-sent={onRemove ? undefined : ""} aria-label="Attached files">
      {files.map((path) => (isPicture(path) ? <Picture key={path} path={path} onRemove={onRemove} /> : (
        <span key={path} className="rl-file" title={path}>
          <Paperclip size={11} aria-hidden />
          <span>{nameOf(path)}</span>
          <Remove path={path} onRemove={onRemove} />
        </span>
      )))}
    </div>
  );
}

const nameOf = (path: string) => path.replace(/\/+$/, "").split("/").pop() || path;

function Picture({ path, onRemove }: { path: string; onRemove?: (path: string) => void }) {
  const url = usePicture(path);
  return (
    <span className="rl-file-picture" title={path}>
      {url ? <img src={url} alt={nameOf(path)} /> : <span>{nameOf(path)}</span>}
      <Remove path={path} onRemove={onRemove} />
    </span>
  );
}

function Remove({ path, onRemove }: { path: string; onRemove?: (path: string) => void }) {
  return onRemove ? (
    <button type="button" title="Remove" aria-label={`Remove ${nameOf(path)}`} onClick={() => onRemove(path)}>
      <X size={11} aria-hidden />
    </button>
  ) : null;
}
