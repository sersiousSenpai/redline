// SPDX-License-Identifier: Apache-2.0
import { act, createElement, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { ConversationHost } from "./ConversationHost";

it("moves the same draft and transcript between the tab and rail without remounting", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const parent = document.createElement("div"), rail = document.createElement("div");
  document.body.append(parent, rail);
  const root = createRoot(parent);
  let mounts = 0;
  function Thread() { useEffect(() => { mounts++; }, []); return createElement("div", { "data-chat-messages": true }, createElement("textarea", { defaultValue: "unsent words" })); }
  const render = (visible: boolean) => act(async () => root.render(createElement(ConversationHost, { visible, rail, children: createElement(Thread) })));
  await render(true);
  const field = parent.querySelector("textarea")!;
  const thread = parent.querySelector<HTMLElement>("[data-chat-messages]")!;
  Object.defineProperties(thread, { scrollHeight: { value: 1000 }, clientHeight: { value: 200 } });
  thread.scrollTop = 240;
  await render(false);
  expect(rail.querySelector("textarea")).toBe(field);
  expect(field.value).toBe("unsent words");
  expect(thread.scrollTop).toBe(240);
  await render(true);
  expect(parent.querySelector("textarea")).toBe(field);
  expect(thread.scrollTop).toBe(240);
  expect(mounts).toBe(1);
  await act(async () => root.unmount());
  parent.remove(); rail.remove();
});
