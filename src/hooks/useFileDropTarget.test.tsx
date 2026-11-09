// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
import { act, useRef } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useFileDropTarget } from "./useFileDropTarget";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const mock = vi.hoisted(() => ({ register: vi.fn(), un: vi.fn() }));
vi.mock("../lib/nativeFileDrop", () => ({ registerFileDropTarget: mock.register }));

it("uses the current conversation callback without rebinding, and releases disabled/unmounted targets", async () => {
  mock.register.mockReturnValue(mock.un);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const first = vi.fn();
  const next = vi.fn();
  function Target({ send, enabled = true }: { send: (paths: string[]) => void; enabled?: boolean }) {
    const ref = useRef<HTMLDivElement>(null);
    useFileDropTarget(ref, send, enabled);
    return <div ref={ref} />;
  }
  try {
    await act(async () => root.render(<Target send={first} />));
    const deliver = mock.register.mock.calls[0][1];
    deliver(["/tmp/a"]);
    expect(first).toHaveBeenCalledWith(["/tmp/a"]);
    await act(async () => root.render(<Target send={next} />));
    deliver(["/tmp/b"]);
    expect(next).toHaveBeenCalledWith(["/tmp/b"]);
    expect(mock.register).toHaveBeenCalledTimes(1);
    await act(async () => root.render(<Target send={next} enabled={false} />));
    expect(mock.un).toHaveBeenCalledTimes(1);
    await act(async () => root.render(<Target send={next} />));
    expect(mock.register).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
  expect(mock.un).toHaveBeenCalledTimes(2);
});
