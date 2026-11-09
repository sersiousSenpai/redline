// SPDX-License-Identifier: Apache-2.0
import { useCallback, useRef } from "react";
import { useSharedDraft } from "./useSharedDraft";

/** JSON tuple identities cannot collide when ids or selected text contain dots. */
export const feedbackDraftKey = (...identity: unknown[]) => `redline.feedbackDraft.${JSON.stringify(identity)}`;
function decode<T>(text: string, seed: T): T {
  try { return text ? JSON.parse(text) as T : seed; } catch { return seed; }
}
/** An unset field follows its seed; an intentionally emptied field stays empty. */
export function useFeedbackDraft<T>(key: string, seed: T) {
  const [raw, write] = useSharedDraft(key);
  const seedRef = useRef(seed);
  seedRef.current = seed;
  const set = useCallback((next: T | ((previous: T) => T)) => write(previous =>
    JSON.stringify(typeof next === "function" ? (next as (previous: T) => T)(decode(previous, seedRef.current)) : next)), [write]);
  // A save may finish after another mount (or the still-open field) has
  // received newer words. Only retire the snapshot that was submitted.
  const clear = useCallback(() => write(current => current === raw ? "" : current), [write, raw]);
  return [decode(raw, seed), set, clear] as const;
}
