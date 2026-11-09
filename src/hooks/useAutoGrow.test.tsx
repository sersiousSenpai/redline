// SPDX-License-Identifier: Apache-2.0
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { useAutoGrow } from "./useAutoGrow";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
it("restores rail and frame offsets after the temporary auto height clamps them", async () => {
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  function Test({ value }: { value: string }) { const ref = useAutoGrow(value); return <textarea ref={ref} value={value} readOnly />; }
  await act(async () => root.render(<Test value="a" />));
  host.scrollTop = 326; host.scrollLeft = 12;
  const field = host.querySelector("textarea")!;
  Object.defineProperty(field, "scrollHeight", { get() { host.scrollTop = 0; host.scrollLeft = 0; return 800; } });
  await act(async () => root.render(<Test value={'a\n'.repeat(20)} />));
  expect(field.style.height).toBe("800px"); expect(host.scrollTop).toBe(326); expect(host.scrollLeft).toBe(12);
  await act(async () => root.unmount()); host.remove();
});
