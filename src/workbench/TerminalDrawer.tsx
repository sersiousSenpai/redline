// SPDX-License-Identifier: Apache-2.0
import { useEffect, useRef } from "react";
import { Maximize2, Minimize2, Plus, SquareArrowOutUpRight, X } from "lucide-react";
import { beginResizeSession, endResizeSession } from "../lib/resizeSession";
import { rafCoalesce } from "../lib/raf";
import { TerminalWallSlot } from "./TerminalLayer";
import { drawerWalls, selectedDrawerWall } from "./drawer";
import { useWorkbench, type WorkbenchStore } from "./store";

export function TerminalDrawer({ store, onNew, terminalLabels, sessionLabels }: { store: WorkbenchStore; onNew?: () => void; terminalLabels?: ReadonlyMap<string, string>; sessionLabels?: ReadonlyMap<string, string> }) {
  const stopResize = useRef<((commit?: boolean) => void) | null>(null);
  const state = useWorkbench(store);
  const drawer = state.drawer;
  useEffect(() => () => stopResize.current?.(false), [drawer?.open, drawer?.maximized]);
  const pane = selectedDrawerWall(state);
  if (!drawer?.open) return null;
  const walls = drawerWalls(state);
  return <section className="rl-terminal-drawer" data-maximized={drawer.maximized || undefined} style={drawer.maximized ? undefined : { height: drawer.height }} aria-label="Terminal drawer">
    <div className="rl-drawer-resize" role="separator" aria-label="Resize terminal drawer" aria-orientation="horizontal" tabIndex={0}
      onKeyDown={e => { if (e.key === "ArrowUp" || e.key === "ArrowDown") { e.preventDefault(); store.dispatch({ type: "drawer", height: Math.max(120, drawer.height + (e.key === "ArrowUp" ? 20 : -20)) }); } }}
      onPointerDown={e => {
        stopResize.current?.();
        e.preventDefault(); const handle = e.currentTarget; handle.setPointerCapture(e.pointerId);
        const top = e.clientY, height = drawer.height;
        const section = handle.parentElement!;
        let nextHeight = height;
        // Resize the box directly while dragging. Dispatching each pointer
        // event walks the workspace and persists it before the next frame.
        const paint = rafCoalesce(() => { section.style.height = `${nextHeight}px`; });
        beginResizeSession();
        const move = (ev: PointerEvent) => { nextHeight = Math.max(120, Math.min(window.innerHeight - 160, height + top - ev.clientY)); paint(); };
        const finish = () => end();
        const end = (commit = true) => {
          if (stopResize.current !== end) return;
          stopResize.current = null;
          paint.cancel();
          handle.removeEventListener("pointermove", move);
          handle.removeEventListener("pointerup", finish);
          handle.removeEventListener("lostpointercapture", finish);
          if (commit) {
            section.style.height = `${nextHeight}px`;
            if (nextHeight !== height) store.dispatch({ type: "drawer", height: nextHeight });
          }
          endResizeSession();
        };
        stopResize.current = end;
        handle.addEventListener("pointermove", move); handle.addEventListener("pointerup", finish); handle.addEventListener("lostpointercapture", finish);
      }} />
    <header className="rl-drawer-head" role="toolbar" aria-label="Terminals" data-tour="terminals-tab">
      <span draggable={!!pane} onDragStart={e => { if (pane) e.dataTransfer.setData("application/x-redline-pane", pane.id); }}>Terminals</span>
      <select aria-label="All terminals" value={pane?.id ?? ""} onChange={e => store.dispatch({ type: "drawer", paneId: e.target.value })}>
        {!pane && <option value="">No terminals in this session</option>}
        {walls.map(({ key, pane: wall }, i) => <option key={wall.id} value={wall.id}>{wall.titleOverride ?? terminalLabels?.get(wall.data.tiles[0]) ?? `Terminal ${i + 1}`} · {key === "home" ? "Home" : sessionLabels?.get(key) ?? "Session"}{wall.data.tiles.length > 1 ? ` · ${wall.data.tiles.length} tiles` : ""}</option>)}
      </select>
      <button type="button" aria-label="New terminal" onClick={onNew}><Plus size={15} /></button>
      {pane && <button type="button" aria-label="Move terminal to tab" title="Move to tab (or drag into a split)" onClick={() => store.dispatch({ type: "dockPane", paneId: pane.id, docked: false })}><SquareArrowOutUpRight size={15} /></button>}
      <button type="button" aria-label={drawer.maximized ? "Restore terminal drawer" : "Maximize terminal drawer"} onClick={() => store.dispatch({ type: "drawer", maximized: !drawer.maximized })}>{drawer.maximized ? <Minimize2 size={15} /> : <Maximize2 size={15} />}</button>
      <button type="button" aria-label="Hide terminal drawer" onClick={() => store.dispatch({ type: "drawer", open: false, maximized: false })}><X size={15} /></button>
    </header>
    {pane ? <TerminalWallSlot paneId={pane.id} active /> : <div className="rl-drawer-empty"><button type="button" onClick={onNew}>Open a terminal</button></div>}
  </section>;
}
