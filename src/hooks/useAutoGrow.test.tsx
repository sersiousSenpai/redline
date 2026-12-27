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
it("holds the box around it while it shrinks to be measured, so the thread above never moves", async () => {
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  function Test({ value }: { value: string }) { const ref = useAutoGrow(value); return <div><textarea ref={ref} value={value} readOnly /></div>; }
  await act(async () => root.render(<Test value="a" />));
  const box = host.firstElementChild as HTMLElement, field = host.querySelector("textarea")!;
  Object.defineProperty(box, "offsetHeight", { value: 340 });
  let held = "";
  Object.defineProperty(field, "scrollHeight", { get() { held = box.style.minHeight; return 300; } });
  await act(async () => root.render(<Test value={"a\n".repeat(12)} />));
  expect(held).toBe("340px");
  expect(box.style.minHeight).toBe("");
  await act(async () => root.unmount()); host.remove();
});
it("measures again when its width changes: a box mounted in a column still opening is not left tall", async () => {
  let resized = () => {};
  const real = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class { constructor(cb: () => void) { resized = cb; } observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  let width = 4;
  const proto = HTMLTextAreaElement.prototype;
  Object.defineProperty(proto, "offsetWidth", { configurable: true, get: () => width });
  Object.defineProperty(proto, "scrollHeight", { configurable: true, get: () => (width < 100 ? 420 : 22) });
  function Test() { const ref = useAutoGrow(""); return <textarea ref={ref} value="" readOnly />; }
  await act(async () => root.render(<Test />));
  const field = host.querySelector("textarea")!;
  expect(field.style.height).toBe("420px");
  width = 300; resized();
  expect(field.style.height).toBe("22px");
  await act(async () => root.unmount()); host.remove();
  delete (proto as unknown as Record<string, unknown>).offsetWidth; delete (proto as unknown as Record<string, unknown>).scrollHeight;
  globalThis.ResizeObserver = real;
});
