// SPDX-License-Identifier: Apache-2.0
import { useMemo, useState, type RefObject } from "react";

/** A stable object ref whose element changes also wake geometry effects.
 * Lazy children can attach after their parent's effects have already run. */
export function useObservedRef<T extends HTMLElement>(): [RefObject<T | null>, T | null] {
  const [node, setNode] = useState<T | null>(null);
  const ref = useMemo(() => {
    let current: T | null = null;
    return { get current() { return current; }, set current(value: T | null) { if (value !== current) { current = value; setNode(value); } } };
  }, []);
  return [ref, node];
}
