// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
import { useMemoryTrouble } from "../hooks/useMemoryTrouble";

/** The amber dot on the Settings gear while memory's integrity check fails.
 *  Settings' Memory row says so in words, and the Memory page says what.
 *  A chunk of its own: the gear is on the boot path and this reads the
 *  daemon. */
export default function MemoryDot() {
  const trouble = useMemoryTrouble();
  if (!trouble) return null;
  return (
    <span
      role="img"
      aria-label="Memory needs a look"
      title={`Memory needs a look. ${trouble}`}
      data-memory-dot
      style={{
        position: "absolute",
        top: 2,
        right: 2,
        width: 7,
        height: 7,
        borderRadius: "50%",
        background: "var(--color-warning)",
        boxShadow: "0 0 0 2px var(--color-canvas)",
      }}
    />
  );
}
