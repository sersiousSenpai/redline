// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
//
// The browser's own tabs, in one of two places (`placement`, a browsing
// preference). The tab, its marks, its order, its drag and its keys are the
// same code in both; only what stands around them differs.
//
// Left: a strip down the pane's left edge. Icon-only (40 px) by default: "Show tab titles", New tab, then a 28 px button per page with
// its favicon, the one status vocabulary in its corner (working = the shared
// Spinner, suspended = muted, idle = nothing), a speaker while it plays (a
// click mutes it) and its tile number while pages are tiled; Recently closed
// sits at the foot. Showing titles widens it to a resizable list with In
// order / Organized.
//
// Top: a 36 px row above the address bar. Tabs carry their titles, shrink
// together, then scroll sideways with the selected one kept in view; the
// ordering, the groups and Recently closed are in the menu at its end.
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type CSSProperties } from "react";
import { ChevronDown, ChevronsLeft, ChevronsRight, Globe, History, Plus, Sparkles, Volume2, VolumeX, X } from "lucide-react";
import { beginResizeSession, endResizeSession } from "../lib/resizeSession";
import { Spinner } from "./Spinner";
import { BrowserMenuItem, BrowserPopover } from "./BrowserSurfaces";
import type { TilePage } from "./BrowserTileStage";
import type { TabGroup } from "../lib/tabGroups";
import { closedTogether, type ClosedPage } from "../lib/browserNewTab";
import { groupByOwner } from "../lib/browserOwner";

/** The icon-only strip's width, and the default. */
export const RAIL_ICON_WIDTH = 40;
const RAIL_MIN = 168, RAIL_MAX = 320, RAIL_TITLES = 220;
const WIDTH_KEY = "redline.browser.railWidth";

function storedWidth(): number {
  const n = Number(localStorage.getItem(WIDTH_KEY));
  // Nothing stored, or the old 48 px collapsed width: the icon strip.
  if (!n || n <= 48) return RAIL_ICON_WIDTH;
  return Math.max(RAIL_MIN, Math.min(RAIL_MAX, n));
}

/** What `browser_sound` says of a page that plays, or that was muted. */
export interface PageSound { playing: boolean; muted: boolean }

export type TabPlacement = "left" | "top";
/** How far past the selected tab the row scrolls, so its neighbour shows. */
const PEEK = 28;

interface Props {
  tabs: TilePage[]; activeId: string; placement?: TabPlacement;
  /** The session on screen (W5): its own pages lead under "This session",
   *  every other session's follow under "Other sessions". Home lists all in
   *  order. */
  owner?: string | null; onSelect: (id: string) => void; onCloseTab: (id: string) => void; onNewTab: () => void;
  onTabDrag: (event: PointerEvent, id: string) => void; onResize: () => void;
  tileBadges?: Record<string, number>; hoveredTileTab?: string | null; onHoverTile?: (id: string | null) => void;
  /** Tabs the agent is acting on: a spinner until the turn ends (BC-41). */
  acting?: ReadonlySet<string>;
  /** Tabs reloading or waking: a spinner too. */
  loading?: ReadonlySet<string>;
  /** Tabs suspended to their snapshot: muted. */
  suspended?: ReadonlySet<string>;
  /** Pages that could not load, by tab id: they need you. */
  failed?: Readonly<Record<string, string>>;
  /** Pages making sound or muted, by native view label. */
  sounds?: Readonly<Record<string, PageSound>>; onMute?: (id: string, muted: boolean) => void;
  /** Pages closed in this pane, newest first, and how they come back. */
  closed?: readonly ClosedPage[]; onReopen?: (page: ClosedPage, ...more: ClosedPage[]) => void;
  groups: TabGroup[]; organized: boolean; organizing: boolean; onMode: (value: boolean) => void;
  onOrganize: () => void; onToggleGroup: (id: string) => void;
}
export default function BrowserTabRail(props: Props) {
  const tabNodes = useRef(new Map<string, HTMLDivElement>()), closingFocus = useRef<string | null>(null);
  const rail = useRef<HTMLElement>(null), drag = useRef<{ x: number; width: number } | null>(null), closedButton = useRef<HTMLButtonElement>(null);
  const [failedFavicons, setFailedFavicons] = useState<Record<string, boolean>>({});
  const [closedOpen, setClosedOpen] = useState(false);
  const top = props.placement === "top", list = useRef<HTMLDivElement>(null), shownTab = useRef(""), shownFolded = useRef(0);
  const [width, setWidth] = useState(storedWidth);
  const endDrag = () => { if (drag.current) { drag.current = null; endResizeSession(); } };
  useEffect(() => () => endDrag(), []);
  const collapsed = !top && width === RAIL_ICON_WIDTH;
  const resize = (next: number) => { setWidth(next); localStorage.setItem(WIDTH_KEY, String(next)); props.onResize(); };
  const closeTab = (id: string) => { if (id === props.activeId || tabNodes.current.get(id)?.contains(document.activeElement)) closingFocus.current = id; props.onCloseTab(id); };
  useLayoutEffect(() => { if (!closingFocus.current || props.tabs.some(tab => tab.id === closingFocus.current)) return; closingFocus.current = null; tabNodes.current.get(props.activeId)?.focus({ preventScroll: top }); }, [props.tabs, props.activeId]);
  // On top: fade the edge that hides more tabs, and keep the selected one in
  // view when it changes, or when the row itself is resized. A background tab
  // closing moves nothing: you may have scrolled away to find it.
  const edges = () => {
    const row = list.current; if (!row) return;
    row.toggleAttribute("data-more-before", row.scrollLeft > 1);
    row.toggleAttribute("data-more-after", row.scrollWidth - row.clientWidth - row.scrollLeft > 1);
  };
  const reveal = (behavior: ScrollBehavior = "auto") => {
    const row = list.current, tab = tabNodes.current.get(props.activeId); if (!row || !tab) return;
    const box = row.getBoundingClientRect(), at = tab.getBoundingClientRect();
    const peek = Math.max(0, Math.min(PEEK, (box.width - at.width) / 2));
    const by = Math.max(0, at.right + peek - box.right) || Math.max(-row.scrollLeft, Math.min(0, at.left - peek - box.left));
    if (by) row.scrollTo?.({ left: row.scrollLeft + by, behavior: Math.abs(by) < row.clientWidth ? behavior : "auto" });
    edges();
  };
  const revealRef = useRef(reveal); revealRef.current = reveal;
  const folded = props.organized ? props.groups.filter(group => group.collapsed).length : -1;
  useLayoutEffect(() => {
    if (!top) {
      // Moved here from the top: a new list, scrolled to its start.
      if (shownTab.current) tabNodes.current.get(props.activeId)?.scrollIntoView?.({ block: "nearest" });
      shownTab.current = ""; return;
    }
    const shown = `${props.activeId} ${props.owner}`;
    // A group opened stays where you opened it.
    if (shown === shownTab.current && (folded === shownFolded.current || folded >= 0 && folded < shownFolded.current)) edges();
    else reveal(shownTab.current && !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "smooth" : "auto");
    shownTab.current = shown; shownFolded.current = folded;
  }, [top, props.activeId, folded, props.owner, props.tabs.length]);
  useLayoutEffect(() => {
    if (!top || !list.current) return;
    const resized = new ResizeObserver(() => revealRef.current());
    resized.observe(list.current); return () => resized.disconnect();
  }, [top]);
  // Closing with the pointer holds the other tabs at their width until it
  // leaves, so the next ✕ is under it.
  const pointerClose = (id: string) => { if (top) list.current?.style.setProperty("--rb-tab-w", `${tabNodes.current.get(id)?.offsetWidth}px`); closeTab(id); };
  const renderTab = (tab: TilePage, index: number) => {
    // A page that could not load needs you even while its navigation still
    // "loads": a refused or unresolved address never commits, so its
    // loading flag would otherwise hide the amber dot forever.
    const failed = !!props.failed?.[tab.id];
    const acting = !!props.acting?.has(tab.id), working = acting || (!failed && !!props.loading?.has(tab.id));
    const needs = !acting && failed;
    const suspended = !working && !needs && !!props.suspended?.has(tab.id);
    const badge = props.tileBadges?.[tab.browseId], sound = props.sounds?.[`browser-${tab.id}`];
    const title = tab.title || "New tab";
    return <div key={tab.id} ref={node => { if (node) tabNodes.current.set(tab.id, node); else tabNodes.current.delete(tab.id); }} role="tab" aria-label={`${title}${acting ? " — the agent is acting on this page" : props.failed?.[tab.id] ? " — this page could not load" : ""}${sound ? sound.muted ? " — muted" : " — playing sound" : ""}`} aria-selected={tab.id === props.activeId} tabIndex={tab.id === props.activeId ? 0 : -1} data-tab-id={tab.id} className="rb-tab" data-tile-hover={props.hoveredTileTab === tab.browseId || undefined} data-agent-acting={acting || undefined}
      data-status={working ? "working" : needs ? "needs" : suspended ? "suspended" : undefined}
      title={`${index + 1} · ${title}\n${tab.url}`} onPointerEnter={() => props.onHoverTile?.(tab.browseId)} onPointerLeave={() => props.onHoverTile?.(null)}
      onClick={event => { event.currentTarget.focus({ preventScroll: true }); props.onSelect(tab.id); }}
      onPointerDown={event => { if (event.button !== 0 || (event.target as HTMLElement).closest("button")) return; event.currentTarget.focus({ preventScroll: true }); props.onTabDrag(event, tab.id); }}
      onKeyDown={event => { if (event.target !== event.currentTarget) return; if (["Enter", " "].includes(event.key)) { event.preventDefault(); props.onSelect(tab.id); } else if (event.key === "Delete") { event.preventDefault(); closeTab(tab.id); } }}
      onAuxClick={event => { if (event.button === 1) { event.preventDefault(); pointerClose(tab.id); } }}>
      {tab.favicon && !failedFavicons[tab.favicon] ? <img className="rb-favicon" src={tab.favicon} alt="" referrerPolicy="no-referrer" onError={() => setFailedFavicons(failed => ({ ...failed, [tab.favicon!]: true }))}/>: <Globe size={16} aria-hidden/>}
      {working && <Spinner size={10} className="rb-tab-status"/>}
      {needs && <i className="rb-needs-dot rb-tab-status" aria-hidden/>}
      <span className="rb-tab-title">{title}</span>
      {sound && <button type="button" className="rb-tab-sound" tabIndex={tab.id === props.activeId ? 0 : -1} aria-label={`${sound.muted ? "Unmute" : "Mute"} ${title}`} title={sound.muted ? "Unmute page" : "Mute page"} onClick={event => { event.stopPropagation(); props.onMute?.(tab.id, !sound.muted); }}>{sound.muted ? <VolumeX size={12}/> : <Volume2 size={12}/>}</button>}
      {badge && <span className="rb-tile-badge" aria-label={`Tile ${badge}`}>{badge}</span>}
      {<button type="button" className="rb-tab-close" tabIndex={tab.id === props.activeId ? 0 : -1} aria-label={`Close ${tab.title || "tab"}`} onClick={event => { event.stopPropagation(); (event.detail ? pointerClose : closeTab)(tab.id); }}><X size={12}/></button>}
    </div>;
  };
  const owned = props.organized && !collapsed ? null : groupByOwner(props.tabs, props.owner);
  const rule = <span className="rb-rail-rule" aria-hidden/>;
  const byOwner = (label: string, kind: string, pages: TilePage[]) => pages.length ? <section key={kind} data-owner-group={kind}>
    {collapsed || top ? kind === "others" && (collapsed || !!owned?.here.length) && rule : <div className="rb-group-title rb-owner-title" role="presentation">{label}<span>{pages.length}</span></div>}
    {pages.map(tab => renderTab(tab, props.tabs.indexOf(tab)))}
  </section> : null;
  // On top the groups are named in the menu: the row parts them with a rule,
  // and one folded away leaves its name and count to open it again. The
  // selected tab is never folded out of sight.
  const ordered = props.organized && !collapsed
    ? props.groups.map((group, n) => <section key={group.id} data-tab-group={group.id}>{top && n > 0 && rule}{(!top || group.collapsed) && <button className="rb-group-title" aria-expanded={!group.collapsed} onClick={() => props.onToggleGroup(group.id)}><ChevronDown size={12}/>{group.name}<span>{group.browseIds.length}</span></button>}{group.browseIds.map(id => props.tabs.findIndex(tab => tab.browseId === id)).filter(i => i >= 0 && (!group.collapsed || top && props.tabs[i].id === props.activeId)).map(i => renderTab(props.tabs[i], i))}</section>)
    : owned ? [byOwner("This session", "here", owned.here), byOwner("Other sessions", "others", owned.others)]
    : props.tabs.map(renderTab);
  const closed = props.closed ?? [], together = closedTogether(closed);
  const closedItems = <>
    {together.length > 0 && <><BrowserMenuItem icon={<History size={16}/>} onClick={() => { setClosedOpen(false); props.onReopen?.(...together as [ClosedPage]); }}>Reopen all {together.length} pages</BrowserMenuItem><div className="rb-menu-rule"/></>}
    {closed.map(page => <BrowserMenuItem key={page.url} icon={<Globe size={16}/>} onClick={() => { setClosedOpen(false); props.onReopen?.(page); }}>{page.title || page.url}</BrowserMenuItem>)}
  </>;
  const newTab = <button type="button" className="rb-icon-button" aria-label="New tab" title="New tab" disabled={props.tabs.length >= 100} onClick={props.onNewTab}><Plus size={16}/></button>;
  const [back, forward] = top ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"];
  const tablist = <div ref={list} className={top ? "rb-tabs rl-hide-scroll-x" : "rb-tabs"} role="tablist" aria-label="Browser pages" aria-orientation={top ? "horizontal" : "vertical"}
    onScroll={top ? edges : undefined} onWheel={top ? event => { if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) event.currentTarget.scrollLeft += event.deltaY; } : undefined}
    onKeyDown={event => {
      if (!(event.target as HTMLElement).closest('[data-tab-id]') || event.altKey || event.ctrlKey || event.metaKey || ![back, forward, "Home", "End"].includes(event.key)) return;
      event.preventDefault(); const ids = [...event.currentTarget.querySelectorAll<HTMLElement>('[data-tab-id]')].map(node => node.dataset.tabId!);
      const i = ids.indexOf((event.target as HTMLElement).closest<HTMLElement>('[data-tab-id]')!.dataset.tabId!);
      const id = ids[event.key === "Home" ? 0 : event.key === "End" ? ids.length - 1 : (i + (event.key === forward ? 1 : ids.length - 1)) % ids.length];
      if (id) { props.onSelect(id); tabNodes.current.get(id)?.focus({ preventScroll: top }); }
    }}>{ordered}</div>;
  // The menu sits beside the row, not in it: React would count a pointer over
  // the menu as still in the row, and the held widths would never let go.
  if (top) return <><aside className="rb-tab-strip" aria-label="Browser tabs" onPointerLeave={() => list.current?.style.removeProperty("--rb-tab-w")}>
    {tablist}{newTab}
    <button ref={closedButton} type="button" className="rb-icon-button" aria-label="Tabs menu" title="Organize, groups and recently closed" aria-haspopup="menu" aria-expanded={closedOpen} onClick={() => setClosedOpen(open => !open)}>{props.organizing ? <Spinner/> : <ChevronDown size={16}/>}</button>
    </aside>
    {closedOpen && <BrowserPopover anchor={closedButton} title="Tabs menu" onClose={() => setClosedOpen(false)}>
      <BrowserMenuItem selected={!props.organized} onClick={() => props.onMode(false)}>In order</BrowserMenuItem>
      <BrowserMenuItem selected={props.organized} onClick={() => props.onMode(true)}>Organized</BrowserMenuItem>
      {props.organized && <>
        <BrowserMenuItem icon={<Sparkles size={16}/>} disabled={props.organizing} onClick={() => { setClosedOpen(false); props.onOrganize(); }}>{props.organizing ? "Organizing…" : "Organize"}</BrowserMenuItem>
        <div className="rb-menu-rule"/><div className="rb-menu-heading">Groups</div>
        {props.groups.map(group => <BrowserMenuItem key={group.id} icon={<ChevronDown size={16}/>} expanded={!group.collapsed} shortcut={`${group.browseIds.length}`} onClick={() => props.onToggleGroup(group.id)}>{group.name}</BrowserMenuItem>)}
      </>}
      <div className="rb-menu-rule"/><div className="rb-menu-heading">{closed.length ? "Recently closed" : "Nothing closed yet"}</div>
      {closedItems}
    </BrowserPopover>}
  </>;
  return <aside ref={rail} className="rb-tab-rail" data-collapsed={collapsed || undefined} aria-label="Browser tabs" style={{ "--browser-rail-width": `${width}px` } as CSSProperties}>
    <div className="rb-rail-heading">
      <button type="button" className="rb-icon-button" aria-label={collapsed ? "Show tab titles" : "Hide tab titles"} title={collapsed ? "Show tab titles" : "Hide tab titles"} onClick={() => resize(collapsed ? RAIL_TITLES : RAIL_ICON_WIDTH)}>{collapsed ? <ChevronsRight size={16}/> : <ChevronsLeft size={16}/>}</button>
      {!collapsed && <strong>Pages</strong>}
      {newTab}
    </div>
    {collapsed ? <span className="rb-rail-rule" aria-hidden/> : <><div className="rb-rail-mode" role="group" aria-label="Tab order"><button aria-pressed={!props.organized} onClick={() => props.onMode(false)}>In order</button><button aria-pressed={props.organized} onClick={() => props.onMode(true)}>Organized</button></div>{props.organized && <button className="rb-button rb-organize" disabled={props.organizing} onClick={props.onOrganize}><Sparkles size={13}/>{props.organizing ? "Organizing…" : "Organize"}</button>}</>}
    {tablist}
    <div className="rb-rail-foot">
      <button ref={closedButton} type="button" className="rb-icon-button" aria-label="Recently closed" title={closed.length ? `Recently closed · ${closed.length}` : "Nothing closed yet"} aria-haspopup="menu" aria-expanded={closedOpen} disabled={!closed.length} onClick={() => setClosedOpen(open => !open)}><History size={16}/>{!collapsed && <span>Recently closed</span>}</button>
    </div>
    {closedOpen && closed.length > 0 && <BrowserPopover anchor={closedButton} title="Recently closed" onClose={() => setClosedOpen(false)}>
      {closedItems}
    </BrowserPopover>}
    <div role="separator" aria-label="Resize tab rail" aria-orientation="vertical" aria-valuenow={width} aria-valuemin={RAIL_ICON_WIDTH} aria-valuemax={RAIL_MAX} tabIndex={0} className="rb-rail-resize"
      onKeyDown={event => { if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) { event.preventDefault(); resize(event.key === "Home" ? RAIL_ICON_WIDTH : event.key === "End" ? RAIL_MAX : Math.max(RAIL_MIN, Math.min(RAIL_MAX, width + (event.key === "ArrowRight" ? 16 : -16)))); } }}
      onPointerDown={event => { if (event.button) return; event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId); endDrag(); drag.current = { x: event.clientX, width }; beginResizeSession(); }}
      onPointerMove={event => { if (!drag.current) return; const value = Math.max(RAIL_ICON_WIDTH, Math.min(RAIL_MAX, drag.current.width + event.clientX - drag.current.x)); rail.current?.style.setProperty("--browser-rail-width", `${value < 110 ? RAIL_ICON_WIDTH : Math.max(RAIL_MIN, value)}px`); props.onResize(); }}
      onPointerUp={() => { if (drag.current) resize(parseFloat(rail.current?.style.getPropertyValue("--browser-rail-width") || String(RAIL_TITLES))); endDrag(); }} onLostPointerCapture={endDrag} onPointerCancel={() => { endDrag(); rail.current?.style.setProperty("--browser-rail-width", `${width}px`); props.onResize(); }}/>
  </aside>;
}
