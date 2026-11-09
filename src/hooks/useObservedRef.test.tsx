// SPDX-License-Identifier: Apache-2.0
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { useObservedRef } from "./useObservedRef";

it("wakes geometry observers when a lazy document attaches and replaces its node", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const attached: HTMLElement[] = [], detached: HTMLElement[] = [];
  function Surface({ visible, revision }: { visible: boolean; revision: number }) {
    const [ref, node] = useObservedRef<HTMLElement>();
    useEffect(() => {
      if (!node) return;
      attached.push(node);
      return () => { detached.push(node); };
    }, [node]);
    return visible ? <article ref={ref} key={revision}>Plan</article> : null;
  }
  await act(async () => root.render(<Surface visible={false} revision={1} />));
  expect(attached).toHaveLength(0);
  await act(async () => root.render(<Surface visible revision={1} />));
  const first = host.querySelector("article")!;
  expect(attached).toEqual([first]);
  await act(async () => root.render(<Surface visible revision={2} />));
  expect(attached).toEqual([first, host.querySelector("article")]);
  expect(detached).toEqual([first]);
  await act(async () => root.unmount());
  expect(detached).toHaveLength(2);
  host.remove();
});
