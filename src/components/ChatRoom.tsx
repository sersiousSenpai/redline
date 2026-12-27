// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
import { CHATS_CHANGED_EVENT, newChatIn } from "../hooks/useFrontDoorConversation";
import { dropListener } from "../lib/dropListener";
import { ConversationSourceContext } from "./ContinueAs";
import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Check, X } from "lucide-react";

import type { Companion, CompanionMessage } from "../types";
import { useAgentTurn } from "../hooks/useAgentTurn";
import { useStickToBottom } from "../hooks/useStickToBottom";
import { usePoll } from "../hooks/usePoll";
import { useReadAloud } from "../audio/useReadAloud";
import { resolveLaunchProject, type ProjectChoice } from "../lib/launch";
import { appendFileContext, fileDropPaths, messageLabel } from "../lib/fileDropPaths";
import type { FileKeeper } from "../lib/attachmentCapture";
import { CONTINUE_EVENT, handoffGate, prepareConversationPreview, type ContinueDestination, type ContinuationMessage } from "../lib/conversationContinuation";
import { ProjectPicker, type ProjectOption } from "./ProjectPicker";
import { FrontDoor, type FrontDoorProps } from "./FrontDoor";
import type { LaunchDestination } from "../lib/frontDoor";
import { toolbarPose, type ToolbarPose } from "../lib/toolbarPose";
import { usePersistedState } from "../theme/usePersistedState";
import { repoName } from "../workbench/project";
import { chatFilesKey, giveBackToChat, useSharedDraft } from "../hooks/useSharedDraft";
import { useModelCatalogs } from "../hooks/useModelCatalogs";
import { useRoomHeight } from "../hooks/useRoomHeight";
import { BrowserDialog } from "./BrowserSurfaces";
import { ComposerMenu } from "./ComposerMenu";
import { MonochatTrace } from "./MonochatTrace";
import { useMenuOverlay } from "./menuOverlay";
import { ReplyBlock, UserTurn } from "./ReplyBlock";
import { contextResets, type TurnMeter } from "../lib/turnMeter";
import { modelInfo } from "../lib/modelInfo";
import type { ChatProgressStatus } from "../lib/chatProgress";
import { ChatContextChip } from "./ChatContextChip";
import { CompactComposer } from "./CompactComposer";
import { ideaNote, planFromReplyInstruction, type ChatContext } from "../lib/chatRoom";
import { QueueTray, type QueueItem } from "./QueueTray";
import { JumpToLatest } from "./JumpToLatest";
import { ChangesCard, type ChatChanges } from "./ChangesCard";
import { backendLabel, defaultChoice, type Backend, type BackendChoice } from "../lib/backendChoice";
import { standaloneNote } from "../lib/notes";

// THE CHAT ROOM — Redline's unbound conversation.
//
// Every other agent surface in the app is bound to an object: a plan revision,
// a draft document, a browser tab, a mission goal, a code review, the memory
// catalog. None of them is "just talk", which is why thinking out loud has
// meant leaving Redline for a general chat app — and re-typing, from memory,
// the context Redline already holds.
//
// This is that room, and the reason to hold the conversation here rather than
// elsewhere: it is grounded in the record. The first turn arrives with the
// class catalog baked in and a server-side answer-pack for whatever was asked,
// so "what did I decide about the loop orchestrator" is answered rather than
// researched.
//
// NOT A NEW AGENT. The backend is `companion.rs`, which was always described as
// "one continuous conversation with no fixed goal, one tier above the
// per-surface agents" and lost its face when the Companion drawer merged into
// voice. The names stay `companion` end to end — tables, events, commands, seat,
// skill — so nothing is renamed to give it a room; "Chat" is the UI word only.
//
// Remounted per thread by the parent (`key={companionId}`): the per-chat
// settings below are `usePersistedState`, which reads its key once, so
// switching chats is a remount by design rather than a stale mode carried
// across.

export interface ChatPlanReceipt { kind?: "plan" | "run"; status: "starting" | "planning" | "error" | "done"; instruction: string; terminalId?: string; launchId?: string; sessionId?: string; title?: string; error?: string; blocked?: import("../lib/readiness").ReadinessItem }
export interface ChatPlanRequest { harness?: BackendChoice; companionId: string; messages: ContinuationMessage[]; instruction: string; project: ProjectChoice; title: string }

/** What a chat adds to Home's composer (`FrontDoor`): its own answers to ⏎,
 *  ⇧Tab and Stop. */
export interface ChatWorkbenchComposer {
  cycleMode: () => void; onSubmit: (steer?: boolean) => void;
  /** The box holds something this mode can take, or the conversation itself
   *  is enough for it. */
  canSend: boolean;
  placeholder: string;
  /** What this mode is about to do that the row doesn't say. */
  note: string | null;
  /** A reply is running: the composer's primary button is Stop while the box
   *  is empty and Queue once it isn't (design decision 5). */
  streaming: boolean; onStop: () => void;
  /** The whole room takes a drop, and whose copies its files are. */
  area: RefObject<HTMLElement | null>; keeper: FileKeeper;
}

/** A chat's modes, in the menu's order: Home's, less its plain Browse. */
const CHAT_MODES: LaunchDestination[] = ["chat", "plan", "build", "drafter", "websearch"];

/** The mode a chat opens in. Auto Build is never one: it runs an agent, so it
 *  is picked each time, and an older "build" meant this chat editing files. */
function openingMode(companionId: string): LaunchDestination {
  try {
    const stored = JSON.parse(localStorage.getItem(`rl.chatMode.${companionId}`) ?? "null");
    return stored !== "build" && CHAT_MODES.includes(stored) ? stored : "chat";
  } catch { return "chat"; }
}

/** A chat's own harness and model. `picked` marks a choice made for this chat
 *  ("Harness default" is one too); without it the chat's saved model or its
 *  seat decides, and `companion_runs_on` says which that is. */
type HarnessPick = BackendChoice & { picked?: boolean };

/** Everything Home's composer does that a chat leaves to its room. */
const NOT_HOME = {
  floating: true, visible: true, choice: null, onChoiceChange: () => {}, lastLaunchProject: null,
  onResolvedProjectChange: () => {}, pending: null, onLaunch: () => {}, onDrafter: () => {}, onChat: () => {},
  chatEnabled: true, onCancelPending: () => {}, onRevealPending: () => {}, onCreateProject: async () => null,
  focusNonce: 0, consumeSeed: () => "",
} satisfies Partial<FrontDoorProps>;

export interface ChatRoomProps {
  /** The surface's context chips, above the box: what a send attaches. */
  chips?: ReactNode;
  readiness?: FrontDoorProps["readiness"];
  /** Draft Prompt, once there is a conversation to carry into it. */
  onDraftPrompt?: (request: ChatPlanRequest) => void;
  /** Agent Websearch: the words, and any files beside them. False when it
   *  didn't start, so the box keeps them. */
  onWebsearch?: (text: string, files: string[]) => boolean;
  /** Make a project folder; resolves its path, or null when it failed. */
  onCreateProject?: (name: string) => Promise<string | null>;
  onRun?: (request: ChatPlanRequest) => void;
  onReviewChanges?: (projectPath: string) => void;
  target?: import("../lib/activeSurface").SurfaceInfo;
  onActivityChange?: (busy: boolean) => void;
  onSent?: () => void;
  /** The chat on screen. The parent remounts on change. */
  companionId: string;
  /** Switch to another chat, or to a freshly created one. */
  onSelectChat: (companionId: string) => void;
  /** A chat was deleted, this one or another: the parent closes its tabs. */
  onDeleted: (companionId: string) => void;
  /** The sentence the Front Door handed over, sent as message 1.
   *
   *  The room sends it rather than App, and that ordering is the point: App
   *  invoking `companion_send` before the room mounts would race the room's
   *  own history fetch, and a first message that lands a beat before the
   *  fetch appears — then vanishes when the fetch answers with an empty
   *  thread. Sending from here means the optimistic bubble and the persisted
   *  row are the same lifecycle. */
  seed?: string | null;
  seedId?: string;
  seedAutoSend?: boolean;
  seedTarget?: import("../lib/activeSurface").SurfaceInfo;
  /** What the card attached to the seed, read when the sentence left it. */
  seedContext?: string | null;
  /** The seed was sent — clear it, so a remount can't send it twice. */
  onSeedConsumed?: () => void;
  /** What the card's pressed chips attach to this send, read as it goes out.
   *  It reaches `companion_send` as `context` (and `contextAll`), out of band:
   *  the agent's prompt carries it and the bubble shows only what was typed.
   *  Null attaches nothing. */
  contextFor?: (backend: Backend) => Promise<import("../lib/surfaceContext").ChatAttachment | null>;
  /** An attachment may never have reached the agent: its send failed or was
   *  pulled back (`unsent`), or the conversation started a fresh CLI session
   *  (`fresh-session`). The owner decides what the next send carries again. */
  onContextLost?: (why: import("../lib/surfaceContext").ContextLoss) => void;
  projectOptions?: ProjectOption[];
  lastLaunchProject?: string | null;
  onPlan?: (request: ChatPlanRequest) => void;
  onQueuePlan?: (request: ChatPlanRequest) => void;
  queuedInstruction?: string | null;
  onCancelQueuedPlan?: () => void;
  receipt?: ChatPlanReceipt | null;
  onShowTerminal?: (id: string) => void;
  onOpenPlan?: (id: string) => void;
  onFix?: (item: import("../lib/readiness").ReadinessItem) => Promise<boolean>;
  /** The room has the whole plate (the island is open), so it reads at plate
   *  scale. The ~360px pose keeps the compact rhythm whatever this says. */
  expanded?: boolean;
  /** "→ Draft" on a reply: open the Drafter seeded with it. */
  onDraft?: (markdown: string) => void;
  onClose: () => void;
}

const NO_PROJECTS: ProjectOption[] = [];
const NO_FAULTS: FrontDoorProps["readiness"] = [];

export function ChatRoom({
  chips,
  readiness = NO_FAULTS,
  onDraftPrompt, onWebsearch, onCreateProject, onRun, onReviewChanges,
  target,
  onActivityChange,
  onSent,
  companionId,
  onSelectChat,
  onDeleted,
  projectOptions = NO_PROJECTS,
  lastLaunchProject = null,
  onPlan, receipt, onShowTerminal, onOpenPlan, onFix, onQueuePlan, queuedInstruction, onCancelQueuedPlan,
  expanded = false,
  onDraft,
  onClose,
  seed,
  seedId,
  seedAutoSend = true,
  seedTarget,
  seedContext = null,
  onSeedConsumed,
  contextFor,
  onContextLost,
}: ChatRoomProps) {
  // The box is this chat's alone: its words, files, mode and model are kept
  // under its id, so two chats side by side never share one.
  const draftKey = `rl.chatDraft.${companionId}`;
  const [draft, setDraft] = useSharedDraft(draftKey);
  // Paths, not bytes — the established convention. A send folds them into a
  // `Context:` list the agent's Read/Grep can act on.
  // They sit where the words do, not in this room: one still being saved when
  // you open another chat is here when you come back.
  const [fileList, setFileList] = useSharedDraft(chatFilesKey(companionId));
  const files = useMemo(() => fileDropPaths(fileList.split("\n")), [fileList]);
  const setFiles = (next: string[]) => setFileList(next.join("\n"));
  const giveBack = (message: string, first = false) => giveBackToChat(companionId, message, first);
  const [chats, setChats] = useState<Companion[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [pickedMode, setPickedMode] = useState(() => openingMode(companionId));
  const setMode = (next: LaunchDestination) => {
    setPickedMode(next);
    try { localStorage.setItem(`rl.chatMode.${companionId}`, JSON.stringify(next)); } catch { /* It lasts as long as the room. */ }
  };
  const modes = CHAT_MODES.filter((m) =>
    m === "plan" ? !!onPlan : m === "build" ? !!onRun : m === "drafter" ? !!onDraft : m === "websearch" ? !!onWebsearch : true);
  const mode = modes.includes(pickedMode) ? pickedMode : "chat";
  const [pick, setPick] = usePersistedState<HarnessPick>(`rl.chatHarness.${companionId}`, defaultChoice());
  const [runsOn, setRunsOn] = useState<{ backend: string | null; model: string | null; effort: string | null } | null>(null);
  const readRunsOn = useCallback(() => {
    void invoke<typeof runsOn>("companion_runs_on", { companionId }).then(setRunsOn).catch(() => {});
  }, [companionId]);
  useEffect(readRunsOn, [readRunsOn]);
  const picked = !!pick.picked || !!pick.model;
  const backend: Backend = (picked ? pick.backend : runsOn?.backend ?? pick.backend) === "codex" ? "codex" : "claude-code";
  // What goes with a turn, and with a plan or a build: the pick, or nothing.
  const harness = useMemo(
    () => ({ backend, model: picked ? pick.model : null, effort: picked ? pick.effort : null, picked }),
    [backend, picked, pick.model, pick.effort],
  );
  // What a turn of this chat really runs on, which is what the chip says.
  const seat: BackendChoice = picked || backend === "codex" ? harness : { backend, model: runsOn?.model ?? null, effort: runsOn?.effort ?? null };
  const { catalogs, errors: modelErrors, status: modelStatus, request: requestModels } = useModelCatalogs();
  useEffect(() => { requestModels(backend, "chat"); }, [backend, requestModels]);
  const provider = backendLabel(backend);
  const [project, setBoundProject] = useState<ProjectChoice>(null);
  const [projectLoaded, setProjectLoaded] = useState(false);
  // The chat's one repo, saved on it: where its agent runs, whatever tab the
  // user is on. Its agent can't carry a conversation to another folder, so a
  // move starts it fresh there, and the thread says so.
  const showProject = useRef<(answer: unknown) => void>(() => {});
  showProject.current = (answer) => {
    const path = typeof answer === "string" && answer ? answer : null;
    if (projectLoaded && path !== (project?.path ?? null) && messages.length > 0)
      setNotice(path ? `Moved to ${repoName(path)}. The agent starts fresh there, with a recap of your recent messages.` : "This chat has no repo now. The agent starts fresh, with a recap of your recent messages.");
    setBoundProject(path ? { path } : null);
    setProjectLoaded(true);
  };
  const saveProject = useCallback(async (path: string | null) => {
    const saved = await invoke<string | null>("companion_set_project", { companionId, projectPath: path });
    // Where a chat's repo was kept before it was saved on the chat.
    try { localStorage.removeItem(`rl.chatProject.${companionId}`); } catch { /* It is only read when nothing is saved. */ }
    showProject.current(saved);
    // The sidebar groups a chat under its repo: tell App's list it moved.
    window.dispatchEvent(new Event(CHATS_CHANGED_EVENT));
  }, [companionId]);
  const setProject = (next: ProjectChoice) => { void saveProject(next?.path ?? null).catch(error => setNotice(String(error))); };
  useEffect(() => {
    let alive = true;
    const read = () => invoke<string | null>("companion_get_project", { companionId });
    void read().then(path => {
      if (!alive) return;
      if (!path) {
        try {
          const prior = JSON.parse(localStorage.getItem(`rl.chatProject.${companionId}`) ?? "null") as ProjectChoice;
          if (prior?.path) return saveProject(prior.path);
        } catch { /* A chat with nothing saved has no repo. */ }
      }
      showProject.current(path);
    }).catch(() => { if (alive) setProjectLoaded(true); });
    // The side panel can give it one too.
    const changed = () => { void read().then(path => { if (alive) showProject.current(path); }).catch(() => {}); };
    window.addEventListener(CHATS_CHANGED_EVENT, changed);
    return () => { alive = false; window.removeEventListener(CHATS_CHANGED_EVENT, changed); };
  }, [companionId, saveProject]);
  const [buildConflict, setBuildConflict] = useState(false);
  const buildPath = mode === "build" ? project?.path : undefined;
  useEffect(() => { if (!buildPath) setBuildConflict(false); }, [buildPath]);
  usePoll(() => invoke<boolean>("companion_build_activity", { companionId, projectPath: buildPath }), buildPath ? 10_000 : null, { pauseWhenHidden: true, onResult: setBuildConflict }, [companionId, buildPath]);
  const [armedRun, setArmedRun] = useState<ChatPlanRequest | null>(null);
  const [changes, setChanges] = useState<ChatChanges[]>([]);
  const refreshChanges = useCallback(() => { void invoke<ChatChanges[]>("companion_changes", { companionId }).then(rows => setChanges(rows ?? [])).catch(() => {}); }, [companionId]);
  useEffect(() => { refreshChanges(); const un = listen<{companionId: string; changes: ChatChanges}>("companion-changes", event => { if (event.payload.companionId === companionId) setChanges(rows => [...rows.filter(row => row.messageId !== event.payload.changes.messageId), event.payload.changes]); }); return () => { void un.then(dropListener); }; }, [companionId, refreshChanges]);
  const [armedPlan, setArmedPlan] = useState<string | null>(null);
  const [graduations, setGraduations] = useState<{ sessionId: string; title: string }[]>([]);
  useEffect(() => { void invoke<typeof graduations>("companion_graduations", { companionId }).then(value => setGraduations(value ?? [])).catch(() => {}); }, [companionId, receipt?.status]);

  const me = useMemo(
    () => chats.find((c) => c.companionId === companionId) ?? null,
    [chats, companionId],
  );

  const refreshChats = useCallback(() => {
    void invoke<Companion[]>("companion_list")
      .then(setChats)
      .catch(() => setChats([]));
  }, []);
  useEffect(refreshChats, [refreshChats]);

  const {
    messages,
    liveText,
    status,
    startedAt,
    loaded,
    send: sendTurn,
    cancel,
    unqueue,
    queue = [], steer, promote, steerNotice,
    meter,
    activity,
    meters,
  } = useAgentTurn<CompanionMessage>({
    // Every name below already matches the hook's convention, so the existing
    // `companion_*` commands and `companion-*` events wire up untouched.
    surface: "companion",
    key: companionId,
    idField: "companionId",
    meterKind: "companion",
    historyCmd: "companion_get_thread",
    historyArgs: { companionId },
    sendFailPrefix: "Couldn't reach the chat agent",
    onSendFailed: (text) => { giveBack(text); onContextLost?.("unsent"); },
    buildSendArgs: async (text, extra) => {
      const opts = extra as { target?: typeof target; context?: string | null } | undefined;
      // A seed brings the attachment read when it left the card. A chip
      // that can't be read attaches nothing rather than failing the send.
      const attached = opts && "context" in opts ? { context: opts.context ?? null } : await contextFor?.(backend).catch(() => null);
      return {
        companionId,
        text,
        harness,
        mode: "chat",
        target: opts?.target ?? target,
        context: attached?.context ?? null,
        contextAll: attached?.contextAll ?? null,
      };
    },
    makeMessage: ({ id, role, body, status }) => ({
      id,
      companionId,
      role,
      body,
      status,
      surfaceKind: "chat",
      surfaceId: companionId,
      surfaceLabel: null,
      createdAt: Date.now(),
    }),
  });

  // A pressure drop is not a bug — it is auto-compaction or a fresh CLI
  // session. Unlabelled, a fall from 78% to 12% reads as a broken meter.
  const resets = useMemo(
    () => contextResets(messages.map((m) => m.id), meters),
    [messages, meters],
  );

  // Follow a new reply, held at its start once it outgrows the view: the rule
  // every chat shares (`useStickToBottom`).
  const { ref: scrollRef, stick, jump, away } = useStickToBottom<HTMLDivElement>([messages, liveText]);

  // What the agent is retrieving right now. Retrieval takes most of a first
  // turn's wall clock, so without this the ticker sits blank through the part
  // where the most is happening.
  const [retrieving, setRetrieving] = useState<ChatProgressStatus | null>(null);
  useEffect(() => {
    const un = listen<{ companionId: string; label: string; at?: number }>(
      "companion-status",
      (e) => {
        if (e.payload.companionId === companionId) setRetrieving({ label: e.payload.label, at: e.payload.at ?? Date.now() });
      },
    );
    return () => {
      void un.then(dropListener);
    };
  }, [companionId]);
  useEffect(() => {
    if (status !== "streaming") setRetrieving(null);
  }, [status]);

  // The auto-title landing: the provisional first sentence becomes a real name
  // a beat after the first reply, and the dropdown has to show it.
  useEffect(() => {
    const un = listen<{ companionId: string; title: string }>(
      "companion-retitled",
      () => refreshChats(),
    );
    return () => {
      void un.then(dropListener);
    };
  }, [refreshChats]);


  // A WARM agent per open room (companion_warm.rs): spawn it on mount, so the
  // next turn skips the CLI boot and the transcript replay, and let it go on
  // unmount. Claude only; Codex stays per-turn. Keyed on what the spawn
  // depends on, so a model or folder change re-warms on the new one, and so
  // does the first file: it is what gives the agent a folder to read.
  const warmKey = JSON.stringify([projectLoaded, project?.path, harness, files.length > 0]);
  useEffect(() => {
    if (backend !== "claude-code" || !projectLoaded) return;
    void invoke("companion_prewarm", { companionId, harness, mode: "chat" }).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [companionId, warmKey]);
  useEffect(() => () => { void invoke("companion_release", { companionId }).catch(() => {}); }, [companionId]);

  // What the room knows: the workspace brief and evidence the last turn
  // carried, for the Context chip. Read once on mount, then pushed per turn.
  const [context, setContext] = useState<ChatContext | null>(null);
  // A whole brief once the thread has a reply means a fresh CLI session — a
  // rotation, or a move to another provider — that holds only what was
  // pressed when it started (the backend hands it `contextAll`).
  const replied = useRef(false);
  replied.current = messages.some((m) => m.role === "assistant" && m.status === "complete");
  const contextLost = useRef(onContextLost);
  contextLost.current = onContextLost;
  useEffect(() => {
    let live = true;
    void invoke<ChatContext | null>("companion_context", { companionId })
      .then((value) => { if (live && value?.brief) setContext(value); })
      .catch(() => {});
    const un = listen<ChatContext>("companion-context", (e) => {
      if (e.payload.companionId !== companionId) return;
      if (e.payload.delivery === "full" && replied.current) contextLost.current?.("fresh-session");
      if (e.payload.brief) setContext(e.payload);
    });
    return () => {
      live = false;
      void un.then(dropListener);
    };
  }, [companionId]);

  useEffect(()=>{if(steerNotice)setNotice(steerNotice);},[steerNotice]);
  const send = useCallback(
    (text: string, steerNow = false) => {
      if (!text.trim()) return;
      onSent?.();
      stick();
      setNotice(null);
      sendTurn(text, { localBody: text, mode: "chat", steer: steerNow });
    },
    [sendTurn, onSent],
  );
  const resend = useCallback((body: string) => send(body), [send]);

  // Send the door's sentence, exactly once, and only into a thread that is
  // genuinely empty: `loaded` rules out sending before the history answers,
  // and the emptiness check rules out a second send if this room ever remounts
  // with a stale seed still in the parent's hand.
  const seeded = useRef<string | null>(null);
  useEffect(() => {
    const identity = seedId ?? seed;
    if (!identity || seeded.current === identity || !seed?.trim() || !loaded) return;
    seeded.current = identity;
    if (seedAutoSend) { stick(); onSent?.(); sendTurn(seed, { extra: { target: seedTarget, context: seedContext } }); }
    else giveBack(seed);
    onSeedConsumed?.();
  }, [seed, seedId, seedAutoSend, seedTarget, seedContext, loaded, sendTurn, onSeedConsumed, onSent]);

  const streaming = status === "streaming";
  useEffect(() => { onActivityChange?.(streaming); }, [streaming, onActivityChange]);
  // The conversation alone is enough for a plan, a build or a draft.
  const talked = messages.some((message) => message.status === "complete");
  const hasWords = !!draft.trim();
  const armedInstruction = queuedInstruction ?? armedPlan;
  // With no repo of its own a plan opens in a guessed one, so Plan says which
  // before ⏎. The guess regex-scans the whole transcript: only then, and on
  // the deferred draft.
  const deferredDraft = useDeferredValue(mode === "plan" && projectLoaded && !project?.path ? draft : null);
  const planLandsIn = useMemo(
    () => deferredDraft === null ? null : resolveLaunchProject([...messages.map(message => message.body), deferredDraft].join("\n"), null, { projectOptions, lastLaunchProject }),
    [messages, deferredDraft, projectOptions, lastLaunchProject],
  );
  const queued = queue.length;
  const planning = receipt?.status === "starting" || (receipt?.status === "planning" && receipt.kind !== "run");
  const handoff = (instruction: string): ChatPlanRequest => ({ companionId, messages, instruction, project, harness, title: me?.title ?? "Chat" });
  const plan = (instruction: string) => {
    if (planning) { setNotice(PLAN_RUNNING); return; }
    if (!handoffGate(status, queued)) {
      if (onQueuePlan) onQueuePlan(handoff(instruction));
      else setArmedPlan(instruction);
      return;
    }
    onPlan?.(handoff(instruction));
  };
  useEffect(() => {
    if (armedPlan === null || !handoffGate(status, queued)) return;
    const instruction = armedPlan;
    setArmedPlan(null);
    onPlan?.(handoff(instruction));
  }, [armedPlan, status, queued, onPlan, companionId, messages, project, me?.title]);
  useEffect(() => { if (armedRun && handoffGate(status, queued)) { setArmedRun(null); onRun?.({...armedRun,messages}); } }, [armedRun, status, queued, onRun,messages]);
  const retryReceipt = () => {
    if (!receipt) return;
    if (receipt.kind === "run") {
      const request = handoff(receipt.instruction);
      if (handoffGate(status,queued)) onRun?.(request); else setArmedRun(request);
    } else plan(receipt.instruction);
  };
  // A ⏎ this mode can't take: the box shakes, and says why above the card.
  const [refusal, setRefusal] = useState<FrontDoorProps["refusal"]>(null);
  const refuse = (reason: string | null = null) => setRefusal((last) => ({ item: null, reason, nonce: (last?.nonce ?? 0) + 1 }));
  const submit = (steerNow = false) => {
    // Files alone are a message: a screenshot says enough by itself.
    const instruction = appendFileContext(draft.trim(), files);
    if (mode === "chat") {
      if (!instruction) { refuse(); return; }
      send(instruction, steerNow && streaming);
      setDraft(""); setFiles([]);
      return;
    }
    if (mode === "websearch") {
      if (!hasWords) { refuse("Type what to look for."); return; }
      if (onWebsearch?.(draft.trim(), files) === false) { refuse(); return; }
    } else {
      if (!instruction && !talked) { refuse(); return; }
      if (mode === "plan") {
        if (planning) { refuse(PLAN_RUNNING); return; }
        if (armedInstruction !== null) { refuse("A plan is already waiting for this reply."); return; }
        plan(instruction);
      } else if (mode === "build") {
        if (!projectLoaded || !project?.path) { refuse(NEEDS_REPO); return; }
        if (armedRun) { refuse("A build is already waiting for this reply."); return; }
        if (handoffGate(status, queued)) onRun?.(handoff(instruction)); else setArmedRun(handoff(instruction));
      } else if (!talked) onDraft?.(instruction);
      else if (streaming) { refuse("Wait for the reply to finish, so the draft can carry it."); return; }
      else onDraftPrompt?.(handoff(instruction));
    }
    // A hand-off is one send: what you say next is for this chat again.
    setDraft(""); setFiles([]); setMode("chat");
  };
  const queueRows: QueueItem[] = queue.map(row => ({ id: row.id, text: messageLabel(row.body), mode: row.mode ?? "chat", assignee: "chat" }));
  if (armedInstruction !== null) queueRows.push({ id: "armed-plan", text: messageLabel(armedInstruction), mode: "plan" });
  if (armedRun) queueRows.push({ id: "armed-run", text: messageLabel(armedRun.instruction), mode: "build", assignee: "agent" });
  /** × on a queued row: out of the queue, its text back in the composer. */
  const removeQueue = async (id: string) => {
    let text: string | null = null;
    if (id === "armed-plan") { text = armedInstruction; setArmedPlan(null); onCancelQueuedPlan?.(); }
    else if (id === "armed-run") { text = armedRun?.instruction ?? null; setArmedRun(null); }
    else { text = await unqueue(id); if (text !== null) onContextLost?.("unsent"); }
    if (text) giveBack(text, true);
  };
  const note = mode === "build"
    ? !projectLoaded ? null : !project?.path ? NEEDS_REPO
      : buildConflict ? "Another agent is building in this repo."
      : backend === "codex" ? "Codex builds with no approvals and no sandbox." : null
    : deferredDraft === null ? null
      : `No repo picked, so this plan opens in ${planLandsIn ? planLandsIn.replace(/\/+$/, "").split("/").pop() : "your home folder"}.`;
  const continueAs = (destination: ContinueDestination) => {
    const request = prepareConversationPreview({ conversationKind: "companion", conversationId: companionId, messages });
    window.dispatchEvent(new CustomEvent(CONTINUE_EVENT, { detail: { ...request, destination } }));
  };
  // Read replies aloud. Persisted per install, not per chat: it is a property
  // of how the user likes to work, not of one conversation.
  const [speakReplies, setSpeakReplies] = usePersistedState<boolean>(
    "redline.chat.speakReplies",
    false,
  );
  // Why the studio voice's stand-in reads, shown until the studio voice speaks
  // again, unless another notice has taken its place by then.
  const studioNote = useRef<string | null>(null);
  const readAloud = useReadAloud({
    enabled: speakReplies,
    liveText,
    streaming,
    threadKey: companionId,
    onError: (m) => setNotice(`🔇 The voice engine failed, so the system voice is reading — ${m}`),
    onFallback: (n) => {
      const shown = studioNote.current;
      studioNote.current = n;
      setNotice((cur) => n ?? (cur === shown ? null : cur));
    },
  });
  // Stop what is being read, else flip reading aloud — and turning it on is
  // the moment to start the voice engine, never the chat's mount.
  const toggleReadAloud = () => {
    if (readAloud.speaking) {
      readAloud.stop();
      return;
    }
    if (!speakReplies) readAloud.warm();
    setSpeakReplies((value) => !value);
  };
  const newChat = useCallback(() => {
    // In this one's repo: a new chat beside it is about the same thing.
    void newChatIn(project?.path ?? null)
      .then((c) => {
        // It starts on the model this one was given.
        if (picked) localStorage.setItem(`rl.chatHarness.${c.companionId}`, JSON.stringify(pick));
        refreshChats();
        // App's list has its repo before its tab opens on it.
        window.dispatchEvent(new Event(CHATS_CHANGED_EVENT));
        onSelectChat(c.companionId);
      })
      .catch((e) => setNotice(String(e)));
  }, [onSelectChat, refreshChats, picked, pick, project?.path]);

  const [chatAction, setChatAction] = useState<{ kind: "rename" | "delete" | "project"; id: string; title: string } | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const rename = useCallback((id: string, title: string) => { setActionError(null); setChatAction({ kind: "rename", id, title }); }, []);
  const remove = useCallback((id: string) => { setActionError(null); setChatAction({ kind: "delete", id, title: "" }); }, []);
  const commitChatAction = async () => {
    if (!chatAction || actionBusy) return;
    setActionBusy(true); setActionError(null);
    try {
      if (chatAction.kind === "rename") {
        await invoke("companion_rename", { companionId: chatAction.id, title: chatAction.title.trim(), byUser: true });
        refreshChats();
      } else if (chatAction.kind === "project") {
        const path = await onCreateProject?.(chatAction.title.trim());
        if (!path) throw new Error("The folder wasn't made. Try another name.");
        setProject({ path });
      } else {
        await invoke("companion_delete", { companionId: chatAction.id });
        const rows = await invoke<Companion[]>("companion_list");
        setChats(rows);
        onDeleted(chatAction.id);
      }
      setChatAction(null);
    } catch (error) { setActionError(String(error)); }
    finally { setActionBusy(false); }
  };

  // The header carries the same actions whether this room has the whole plate
  // or is the ~360px column beside a surface, and labelled they do not fit the
  // second — they used to run off the right edge, taking Close with them.
  // Measured rather than told: the column is user-draggable, so its width is
  // not something the host can predict on this component's behalf.
  const headerRef = useRef<HTMLDivElement>(null);
  const roomRef = useRef<HTMLDivElement>(null);
  useRoomHeight(roomRef);
  const [pose, setPose] = useState<ToolbarPose>("full");
  useEffect(() => {
    const el = headerRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) =>
      setPose((prev) => toolbarPose(entry.contentRect.width, prev)),
    );
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const compact = pose === "compact";
  const roomy = expanded && !compact;
  // The thread's text column is the composer's measure (D27: 720px, the
  // design's), plus the thread's own side padding.
  const columnWidth = roomy ? 768 : 760;

  // Per-reply capture, so an idea does not evaporate with the scrollback.
  // All three reuse existing paths: the plan graduation, the Drafter seed and
  // a standalone memory note.
  const saveIdea = useCallback(async (body: string) => {
    await invoke("memory_note_write", {
      write: standaloneNote(ideaNote(body, { id: companionId, title: me?.title ?? "Chat" }, project?.path ?? null)),
    });
  }, [companionId, me?.title, project?.path]);
  // Stable, so a settled bubble sits out every render that isn't about it —
  // a keystroke in the composer re-renders this room, never the transcript.
  const planRef = useRef(plan);
  planRef.current = plan;
  const planFromReply = useCallback((body: string) => planRef.current(planFromReplyInstruction(body)), []);
  const [activityOpen, setActivityOpen] = useState(false);
  useEffect(() => setActivityOpen(false), [companionId]);

  // What was under More and is not in the mode menu: this conversation's own
  // actions, on its title.
  const titleMenu = <ComposerMenu label="Chat options" className="rl-chat-title-menu" options={[
    { value: "voice", label: readAloud.speaking ? "Stop reading aloud" : speakReplies ? "Turn off reading aloud" : "Read replies aloud" },
    { value: "activity", label: "Activity and usage", detail: "Tokens and activity in this chat" },
    { value: "brief", label: "Edit the brief…", detail: "Read and change what a plan would carry", disabled: !talked || streaming },
    { value: "rename", label: "Rename…" },
    { value: "delete", label: "Delete…" },
  ]} onChange={value => {
    if (value === "voice") toggleReadAloud();
    else if (value === "activity") setActivityOpen(true);
    else if (value === "brief") continueAs("plan");
    else if (value === "rename") rename(companionId, me?.title ?? "Chat");
    else remove(companionId);
  }}>⋯</ComposerMenu>;

  return (
    <ConversationSourceContext.Provider value={{ conversationKind: "companion", conversationId: companionId, messages }}>
    {chatAction && <BrowserDialog title={chatAction.kind === "rename" ? "Name this conversation" : chatAction.kind === "project" ? "New project" : "Delete this conversation?"}
      closeLabel="Cancel" onClose={() => { if (!actionBusy) setChatAction(null); }}
      footer={<button className="rb-button rb-button-primary" type="button" disabled={actionBusy || (chatAction.kind !== "delete" && !chatAction.title.trim())} onClick={() => void commitChatAction()}>{actionBusy ? "Saving…" : chatAction.kind === "rename" ? "Save name" : chatAction.kind === "project" ? "Create folder" : "Delete conversation"}</button>}>
      {chatAction.kind !== "delete" ? <input aria-label={chatAction.kind === "rename" ? "Conversation name" : "Project name"} className="rb-input" value={chatAction.title} onChange={event => setChatAction({ ...chatAction, title: event.target.value })} onKeyDown={event => { if (event.key === "Enter" && chatAction.title.trim()) void commitChatAction(); }}/>
        : <p>The conversation and the files added to it will be deleted. Its captured memory stays in the lake.</p>}
      {actionError && <p role="alert">{actionError}</p>}
    </BrowserDialog>}
    <div ref={roomRef} data-chat-room data-file-drop-room="Drop to add to this chat" data-room={roomy || undefined} data-chat-empty={loaded && messages.length === 0 && status === "idle" && !receipt} className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden" style={{ height: "100%", background: "var(--color-paper)" }}>
      {/* Header: which chat, what it was handed, and the two ways out of it.
          The Context chip's list hangs from this row over the thread. */}
      <div
        ref={headerRef}
        data-chat-toolbar
        className="relative flex min-w-0 shrink-0 items-center gap-2 px-3 py-2"
        style={{ borderBottom: "1px solid var(--color-rule)", flexWrap: "nowrap" }}
      >
        <ChatsMenu
          chats={chats}
          activeId={companionId}
          onSelect={onSelectChat}
          onNew={newChat}
          onRename={rename}
          onDelete={remove}
        />
        <span
          className="font-sans truncate"
          style={{
            fontSize: 12.5,
            fontWeight: 600,
            color: "var(--color-ink)",
            // The title yields room before any action does: it is the one
            // thing in this row that the conversation below also says.
            flex: "0 1 auto",
            minWidth: 0,
          }}
          title={me?.title}
        >
          {me?.title ?? "Chat"}
        </span>
        {titleMenu}
        {projectLoaded && <ProjectPicker value={project?.path ?? null} none="No repo" options={projectOptions} onChange={path => setProject({ path })}
          onNewProject={onCreateProject && (() => { setActionError(null); setChatAction({ kind: "project", id: companionId, title: "" }); })} />}
        <span style={{ flex: "1 1 0%" }} />
        {context && <ChatContextChip context={context} onOpenPlan={onOpenPlan} maxWidth={columnWidth} />}
        <ToolbarButton label={compact ? <X size={13} strokeWidth={2} /> : "Close"} title="Close chat" onClick={onClose} />
      </div>

      {/* Thread */}
      <div
        ref={scrollRef}
        data-chat-messages
        className="rl-thin-scroll-y"
        style={{ flex: "1 1 0%", minHeight: 0, minWidth: 0, overflowY: "auto", overflowX: "hidden", overflowWrap: "anywhere" }}
      >
        <div
          style={{
            maxWidth: columnWidth,
            margin: "0 auto",
            // The bottom keeps the queue tray's pill clear of the newest line:
            // the tray overlays the thread rather than shrinking it.
            padding: roomy ? "22px 24px 40px" : "18px 20px 36px",
            display: "flex",
            flexDirection: "column",
            gap: roomy ? 22 : 14,
          }}
        >
          {!loaded ? null : messages.length === 0 && status === "idle" ? (
            !receipt && <ChatEmptyState onAsk={resend} />
          ) : (
            messages.map((m) => (
              <ChatBubble
                key={m.id}
                msg={m}
                meter={meters[m.id]}
                contextReset={resets.has(m.id)}
                room={roomy}
                provider={provider}
                seat={seat.model}
                inspectKey={companionId}
                onPlan={onPlan && planFromReply}
                onDraft={onDraft}
                onSaveIdea={saveIdea}
                onResend={resend}
              />
            ))
          )}
          {changes.map(change => <ChangesCard key={change.messageId} changes={change} companionId={companionId} onReview={onReviewChanges} onUndone={refreshChanges} />)}
          {receipt && <div data-chat-plan-receipt={companionId} className="rl-fd-morph rl-fd-planning-prompt" role="status" style={{ padding: 16, border: "1px solid var(--color-rule)", borderRadius: 12 }}>
            {receipt.status === "starting" ? "Starting…" : receipt.status === "planning" ? <>{receipt.kind === "run" ? "Build started" : "Planning: watch it in the terminal ↓"} {receipt.terminalId && onShowTerminal && <button type="button" onClick={() => onShowTerminal(receipt.terminalId!)}>Show</button>}</> : receipt.status === "error" ? <>{receipt.error} <button type="button" onClick={retryReceipt}>Retry</button>{receipt.blocked && onFix && <button type="button" onClick={() => void onFix(receipt.blocked!).then(fixed => { if (fixed) retryReceipt(); })}>Fix</button>}</> : <>{receipt.kind === "run" ? "Build session" : "Became a plan"}: {receipt.title ?? "Plan"} {receipt.sessionId && <button type="button" onClick={() => onOpenPlan?.(receipt.sessionId!)}>Open →</button>}</>}
          </div>}
          {graduations.filter(item => item.sessionId !== receipt?.sessionId).map(item => <div key={item.sessionId} className="rl-fd-planning-prompt">Became a plan: {item.title} <button type="button" onClick={() => onOpenPlan?.(item.sessionId)}>Open →</button></div>)}
          {streaming && (
            // The reply as it will settle: the same skeleton, and its tail is
            // the turn's one status line. It streams plain; the settled row
            // draws a diagram the stream showed as its fence. Its ⋯ reaches
            // the raw stream mid-turn — a new thread's first turn included.
            <ReplyBlock
              phase="live"
              byline={providerByline(meter, provider)}
              seat={seat.model}
              text={liveText}
              meter={meter}
              activity={activity}
              startedAt={startedAt}
              status={retrieving}
              room={roomy}
              inspect={{ surface: "companion", key: companionId }}
            />
          )}
          {/* In-turn notices end the thread, quietly: a bar above it would
              take height from the thread mid-turn. */}
          {notice && <p className="rl-thread-note" aria-live="polite">{notice}</p>}
        </div>
      </div>

      {/* Over the thread's reserved bottom, never taking height from it. */}
      <JumpToLatest show={away} onJump={jump} />
      <QueueTray rows={queueRows} onRemove={id => { void removeQueue(id); }} onSteer={id => { void steer(id).catch(error => setNotice(String(error))); }} onPromote={id => { if (!id.startsWith("armed-")) void promote(id).catch(error => setNotice(String(error))); }} />
      {activityOpen && <MonochatTrace conversationId={companionId} busy={streaming} onClose={() => setActivityOpen(false)} />}
      {/* Home's composer (D27), on this chat's own draft: centred under the
          thread, pinned to the room's bottom. */}
      <CompactComposer pose={compact ? "compact" : "full"}>
        <FrontDoor {...NOT_HOME}
          chips={chips} readiness={readiness} onFix={onFix ?? (async () => false)} refusal={refusal}
          draftKey={draftKey} attachments={files} onAttachmentsChange={setFiles} projectOptions={projectOptions}
          // The sentence that opened this chat left a caret behind it.
          autoFocusOnShow={!!seed}
          allowedDestinations={modes} destination={mode} onDestinationChange={setMode}
          backend={mode === "chat" ? seat : harness} onBackendChange={next => setPick({ ...next, picked: true })}
          modelCatalogs={catalogs} modelError={modelErrors[backend]} modelStatus={modelStatus[backend]}
          onNeedModels={() => { readRunsOn(); requestModels(backend, "chat"); }} onRefreshModels={() => requestModels(backend, "chat", true)}
          workbench={{
            cycleMode: () => setMode(modes[(modes.indexOf(mode) + 1) % modes.length]),
            onSubmit: submit,
            canSend: hasWords || (files.length > 0 && mode !== "websearch") || (talked && mode !== "chat" && mode !== "websearch"),
            placeholder: mode === "chat" ? (streaming ? "Type ahead: this waits for the reply" : "What are we working on?") : mode === "websearch" ? "What should the agent look for?" : talked ? "Anything to add? (optional)" : "What do you want to build?",
            note, streaming, onStop: cancel,
            area: roomRef, keeper: { owner: `chat-${companionId}`, inPlace: [project?.path] },
          }} />
      </CompactComposer>
    </div>
    </ConversationSourceContext.Provider>
  );
}

const PLAN_RUNNING = "This chat's plan is still being written.";
const NEEDS_REPO = "Auto Build changes files, so it needs a repo. Pick one beside the title.";

/** The provider a reply is signed with (BC-26): the family of the model that
 *  answered once the meter has seen it, otherwise the one it was sent to. The
 *  live reply and its settled row read the same meter, so the same name. */
function providerByline(meter: TurnMeter | null | undefined, sentTo: string): string {
  const family = modelInfo(meter?.model)?.family;
  return family === "gpt" ? "Codex" : family === "claude" ? "Claude" : sentTo;
}

// Memoized: every prop is stable while the composer is being typed in, so the
// transcript's markdown is not re-rendered per keystroke.
const ChatBubble = memo(function ChatBubble({
  msg,
  onResend,
  meter,
  contextReset,
  room = false,
  provider,
  seat,
  inspectKey,
  onPlan,
  onDraft,
  onSaveIdea,
}: {
  msg: CompanionMessage;
  onResend: (body: string) => void;
  /** This row's settled meter — the byline, steps line and tail it keeps. */
  meter?: TurnMeter | null;
  /** This turn's context restarted (compaction or a fresh CLI session). */
  contextReset?: boolean;
  /** Plate scale: roomier prose and cards, larger meta text. */
  room?: boolean;
  /** The chat's provider, for a reply whose meter names no model. */
  provider: string;
  /** The model this chat asked for, if it named one. */
  seat: string | null;
  /** The conversation's raw-wire key, for the reply's ⋯. */
  inspectKey: string;
  /** The reply's capture row (Copy · → Plan · → Draft · Save idea), each
   *  handed the reply's body. */
  onPlan?: (body: string) => void;
  onDraft?: (body: string) => void;
  onSaveIdea: (body: string) => Promise<void>;
}) {
  if (msg.role === "user") {
    return <UserTurn body={msg.body} room={room} unsent={msg.status === "unsent"} onResend={() => onResend(msg.body)} />;
  }
  const isError = msg.status === "error";
  return (
    <ReplyBlock
      phase="settled"
      // Redline wrote an error row's sentence, not the model.
      byline={isError ? "Redline" : providerByline(meter, provider)}
      seat={seat}
      text={msg.body}
      error={isError}
      meter={meter}
      contextReset={contextReset}
      room={room}
      inspect={{ surface: "companion", key: inspectKey }}
      actions={
        !isError && msg.body.trim() ? (
          <ReplyActions
            body={msg.body}
            onPlan={onPlan && (() => onPlan(msg.body))}
            onDraft={onDraft && (() => onDraft(msg.body))}
            onSaveIdea={() => onSaveIdea(msg.body)}
          />
        ) : undefined
      }
    />
  );
});

/** Copy · → Plan · → Draft · Save idea, in a settled reply's tail. Each label
 *  flips to a short confirmation in place rather than raising a toast. */
function ReplyActions({
  body,
  onPlan,
  onDraft,
  onSaveIdea,
}: {
  body: string;
  onPlan?: () => void;
  onDraft?: () => void;
  onSaveIdea: () => Promise<void>;
}) {
  const [done, setDone] = useState<"copy" | "idea" | "idea-failed" | null>(null);
  const timer = useRef<number | null>(null);
  useEffect(() => () => { if (timer.current !== null) window.clearTimeout(timer.current); }, []);
  const flash = (what: NonNullable<typeof done>) => {
    setDone(what);
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setDone(null), 1600);
  };
  return (
    <span data-reply-actions className="contents">
      <button type="button" className="rl-reply-action" title="Copy this reply as markdown"
        onClick={() => void navigator.clipboard?.writeText(body).then(() => flash("copy"), () => {})}>
        {done === "copy" ? "Copied ✓" : "Copy"}
      </button>
      {onPlan && <button type="button" className="rl-reply-action" title="Plan from this conversation, built around this reply" onClick={onPlan}>→ Plan</button>}
      {onDraft && <button type="button" className="rl-reply-action" title="Open the Drafter with this reply" onClick={onDraft}>→ Draft</button>}
      <button type="button" className="rl-reply-action" title="Save this reply to your memory as a note"
        onClick={() => void onSaveIdea().then(() => flash("idea"), () => flash("idea-failed"))}>
        {done === "idea" ? "Saved ✓" : done === "idea-failed" ? "Couldn't save" : "Save idea"}
      </button>
    </span>
  );
}

function ToolbarButton({
  label,
  title,
  onClick,
  onPointerEnter,
  disabled,
  on,
}: {
  label: ReactNode;
  title: string;
  onClick: () => void;
  onPointerEnter?: () => void;
  disabled?: boolean;
  /** A toggle that is currently ON — tinted rather than merely pressed, the
   *  same signal the browser chrome's pills use. */
  on?: boolean;
}) {
  return (
    <button
      type="button"
      className="font-sans"
      onClick={onClick}
      onPointerEnter={onPointerEnter}
      disabled={disabled}
      title={title}
      // The compact pose is an icon and nothing else, so the accessible name
      // has to come from here rather than from the button's content.
      aria-label={title}
      style={{
        fontSize: 11,
        padding: "3px 10px",
        borderRadius: 999,
        cursor: disabled ? "default" : "pointer",
        // One shorthand either way: a `borderColor` dropped from under
        // `border` when the toggle turns off would take the rule's colour
        // with it.
        border: `1px solid ${on ? "var(--color-info)" : "var(--color-rule)"}`,
        background: "transparent",
        color: on ? "var(--color-info-text)" : "var(--color-ink)",
        opacity: disabled ? 0.45 : 1,
        whiteSpace: "nowrap",
      }}
      aria-pressed={on}
    >
      {label}
    </button>
  );
}

/** `⌄ Chats` — the way between conversations, and the only place a chat is
 *  renamed or deleted. A dropdown rather than a sidebar: chats are a list you
 *  visit, not a workspace you keep on screen. */
function ChatsMenu({
  chats,
  activeId,
  onSelect,
  onNew,
  onRename,
  onDelete,
}: {
  chats: Companion[];
  activeId: string;
  onSelect: (id: string) => void;
  onNew: () => void;
  onRename: (id: string, current: string) => void;
  onDelete: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  useMenuOverlay(open);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);
  return (
    <div ref={rootRef} data-no-drag="true" style={{ position: "relative" }}>
      <button
        type="button"
        className="font-sans"
        onClick={() => setOpen((o) => !o)}
        title="Your chats"
        style={{
          fontSize: 11,
          padding: "3px 10px",
          borderRadius: 999,
          cursor: "pointer",
          border: "1px solid var(--color-rule)",
          background: "transparent",
          color: "var(--color-ink)",
          whiteSpace: "nowrap",
        }}
      >
        Chats <span style={{ opacity: 0.6 }}>▾</span>
      </button>
      {open && (
        <div
          className="font-sans"
          style={{
            position: "absolute",
            top: "calc(100% + 6px)",
            left: 0,
            zIndex: 60,
            minWidth: 260,
            maxHeight: 340,
            overflowY: "auto",
            padding: 4,
            borderRadius: 10,
            border: "1px solid var(--color-rule)",
            background: "var(--color-bg-elevated)",
            boxShadow: "0 10px 30px rgba(0,0,0,0.18)",
          }}
        >
          <button
            type="button"
            className="font-sans"
            onClick={() => {
              setOpen(false);
              onNew();
            }}
            style={rowStyle(false)}
          >
            <span>＋ New chat</span>
          </button>
          {chats.map((c) => (
            <div key={c.companionId} style={{ display: "flex", alignItems: "center" }}>
              <button
                type="button"
                className="font-sans truncate"
                onClick={() => {
                  setOpen(false);
                  if (c.companionId !== activeId) onSelect(c.companionId);
                }}
                title={c.title}
                style={{ ...rowStyle(c.companionId === activeId), flex: 1, minWidth: 0 }}
              >
                <Check
                  size={11}
                  style={{
                    opacity: c.companionId === activeId ? 1 : 0,
                    flexShrink: 0,
                  }}
                />
                <span className="truncate">{c.title}</span>
              </button>
              <button
                type="button"
                title="Rename"
                onClick={() => onRename(c.companionId, c.title)}
                style={miniStyle}
              >
                ✎
              </button>
              <button
                type="button"
                title="Delete"
                onClick={() => onDelete(c.companionId)}
                style={miniStyle}
              >
                <X size={11} />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

const rowStyle = (on: boolean): React.CSSProperties => ({
  display: "flex",
  alignItems: "center",
  gap: 6,
  width: "100%",
  padding: "5px 8px",
  borderRadius: 6,
  cursor: "pointer",
  border: "none",
  textAlign: "left",
  fontSize: 12,
  background: on ? "color-mix(in srgb, var(--color-info) 12%, transparent)" : "transparent",
  color: "var(--color-ink)",
});

const miniStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  width: 22,
  height: 22,
  borderRadius: 6,
  cursor: "pointer",
  border: "none",
  background: "transparent",
  color: "var(--color-ink-muted)",
  fontSize: 11,
  flexShrink: 0,
};

const EXAMPLES = [
  "What did I decide about the loop orchestrator?",
  "I've been thinking about how anchoring should work…",
  "Talk me through whether this is worth building.",
];

function ChatEmptyState({ onAsk }: { onAsk: (q: string) => void }) {
  return (
    <div
      className="font-sans"
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 10,
        padding: "28px 0 8px",
        color: "var(--color-ink-muted)",
        fontSize: 12.5,
        lineHeight: 1.6,
      }}
    >
      <div style={{ fontSize: 14, fontWeight: 600, color: "var(--color-ink)" }}>
        Think out loud
      </div>
      <div>
        A conversation with no fixed goal — for the half-formed idea that isn&rsquo;t a
        plan yet. It knows your record: the prompts you&rsquo;ve sent, the decisions
        you&rsquo;ve made, what you were researching, every plan session. When it turns
        into something, switch <strong>Chat</strong> below to <strong>Plan</strong> or <strong>Draft Prompt</strong>:
        both carry this conversation with them.
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 4 }}>
        {EXAMPLES.map((q) => (
          <button
            key={q}
            type="button"
            className="font-sans"
            onClick={() => onAsk(q)}
            style={{
              fontSize: 11,
              padding: "3px 10px",
              borderRadius: 999,
              cursor: "pointer",
              border: "1px solid var(--color-rule)",
              background: "var(--color-paper)",
              color: "var(--color-ink)",
            }}
          >
            {q}
          </button>
        ))}
      </div>
    </div>
  );
}
