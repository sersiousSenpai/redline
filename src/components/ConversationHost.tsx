// SPDX-License-Identifier: Apache-2.0
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { createBoundedPortalHost } from "./PersistentPortalSlot";

/** One conversation instance moves between its tab and the plan's rail. */
export function ConversationHost({ children, visible, rail }: { children: ReactNode; visible: boolean; rail: HTMLElement | null }) {
  const [host] = useState(() => createBoundedPortalHost("work-conversation"));
  const slot = useRef<HTMLDivElement>(null);
  const position = useRef<{ top: number; atEnd: boolean } | null>(null);
  useLayoutEffect(() => {
    const destination = visible ? slot.current : rail;
    if (!destination) { host.remove(); return; }
    const scroller = host.querySelector<HTMLElement>("[data-chat-messages]");
    const kept = position.current;
    destination.appendChild(host);
    if (scroller && kept) scroller.scrollTop = kept.atEnd ? scroller.scrollHeight : kept.top;
    return () => {
      const thread = host.querySelector<HTMLElement>("[data-chat-messages]");
      if (thread) position.current = { top: thread.scrollTop, atEnd: thread.scrollHeight - thread.scrollTop - thread.clientHeight < 4 };
      if (host.parentElement === destination) host.remove();
    };
  }, [host, visible, rail]);
  return <><div ref={slot} className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-clip" />{createPortal(children, host)}</>;
}
