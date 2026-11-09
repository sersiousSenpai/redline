// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

/** The Front Door's offer of a new folder, for a ⏎ with nowhere to build (or
 *  the project chip's "New project…"). Its own module so the door loads it
 *  lazily: it is never on screen at first paint. */
export default function NewProjectOffer({
  name,
  busy,
  kind,
  onKind,
  onName,
  onCreate,
  onCancel,
  onSkip,
  build,
}: {
  name: string;
  busy: boolean;
  kind: "app" | "extension" | "harness";
  onKind: (kind: "app" | "extension" | "harness") => void;
  onName: (name: string) => void;
  onCreate: () => void;
  onCancel: () => void;
  onSkip?: () => void;
  /** The held ⏎ is an Auto Build — it builds after creating, with no skip. */
  build?: boolean;
}) {
  // The destination prefix comes from the same policy as the write
  // (`project.rs::default_parent`): `~/Projects/` only on machines that
  // keep one, else `~/`. A hardcoded label here once promised `~/Projects/`
  // and the folder landed in `$HOME`.
  const [parentLabel, setParentLabel] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    invoke<string>("projects_parent")
      .then((p) => {
        if (alive) setParentLabel(p);
      })
      .catch(() => {
        if (alive) setParentLabel("~/");
      });
    return () => {
      alive = false;
    };
  }, []);
  return (
    <div className="rl-fd-block">
      <div className="rl-fd-label">Build this in a new folder</div>
      <div className="rl-fd-row" role="radiogroup" aria-label="Project type">
        {(
          [
            ["app", "A build"],
            ["extension", "An extension pack"],
            ["harness", "A harness"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={kind === id}
            className={`rl-fd-suggestion${kind === id ? " is-on" : ""}`}
            onClick={() => onKind(id)}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="rl-fd-row">
        <span className="rl-fd-detail font-mono">{parentLabel ?? ""}</span>
        <input
          className="rl-fd-name"
          value={name}
          onChange={(e) => onName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              onCreate();
            }
          }}
          spellCheck={false}
        />
        <button
          type="button"
          onClick={onCreate}
          disabled={busy || !name.trim()}
          className="rl-fd-fix is-primary"
        >
          {busy ? "Creating…" : onSkip ? "Create & plan" : build ? "Create & build" : "Create"}
        </button>
        {onSkip && (
          <button type="button" className="rl-fd-quiet" onClick={onSkip}>
            just use Home
          </button>
        )}
        <button type="button" className="rl-fd-quiet" onClick={onCancel}>
          cancel
        </button>
      </div>
      <div className="rl-fd-detail">
        {kind === "extension"
          ? "A buildable Redline extension crate — manifest, SDK dependency, " +
            "build.sh — plus a README and a fresh git repo. Plan sessions in " +
            "it can read Redline's extension ABI and the worked template."
          : kind === "harness"
            ? "A data-only harness pack — surfaces, labels and landing in " +
              "one harness.json — linked live into this Redline: ⌘K can " +
              "enter it now, and edits land on refocus."
            : "A folder with a README and a fresh git repo. Redline won't " +
              "write into a directory that already has something in it."}
      </div>
    </div>
  );
}
