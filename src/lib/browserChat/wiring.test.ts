// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import contract from "./contract.json";

// Cross-file conformance: the laws a future edit could break silently because
// they span two languages, the skill, or three components. The Rust half is
// `mod contract` in browse.rs, which reads the same contract.json.
//
// Two kinds of test:
//   it(...)        holds today; keep it green.
//   it.fails(...)  a KNOWN VIOLATION found on 2026-10-10. It passes while the
//                  code is still wrong and turns RED the moment someone fixes
//                  it, which is the cue to change `it.fails` to `it` in the
//                  same change. A ratchet: the fix lands with its guard.

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
const browseRs = read("src-tauri/src/browse.rs");
const actionsRs = read("src-tauri/src/browser_actions.rs");
const libRs = read("src-tauri/src/lib.rs");
const turnRs = read("src-tauri/src/turn.rs");
const codeRs = read("src-tauri/src/code.rs");
const procRs = read("src-tauri/src/claude_proc.rs");
const skillRs = read("src-tauri/src/skill.rs");
const skill = read("skills/browse/SKILL.md");
const chat = read("src/components/BrowserChat.tsx");
const header = read("src/components/BrowserChatHeader.tsx");
const composer = read("src/components/BrowserChatComposer.tsx");
const parts = read("src/components/BrowserChatParts.tsx");
const pane = read("src/components/BrowserPane.tsx");
const replyBlock = read("src/components/ReplyBlock.tsx");
const app = read("src/App.tsx");
/** App plus the Front Door and the pill's card, wherever they are drawn. */
const door = [app, ...readdirSync(join(process.cwd(), "src/components"))
  .filter((f) => /^(FrontDoor|.*Island).*\.tsx$/.test(f) && !f.includes(".test."))
  .map((f) => read(`src/components/${f}`))].join("\n");

/** The body of `fn name(` up to the next top-level closing brace. */
const fnBody = (src: string, name: string) => {
  const at = src.indexOf(`fn ${name}(`);
  return at < 0 ? "" : src.slice(at, src.indexOf("\n}\n", at));
};
const camel = (s: string) => s.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
/** A route's last segment as text names it (`/navigate`, `/click`). */
const routeLeaf = (route: string) => route.slice(route.lastIndexOf("/"));
/** A test elsewhere in the repo pins this rule; prove it still exists. */
const pinnedBy = (file: string, title: string) =>
  expect(read(file).includes(title), `${file} no longer has "${title}"`).toBe(true);

describe("backend and front end speak one contract", () => {
  it("BC-12 the envelope's keys are browse_send's parameters", () => {
    const at = browseRs.indexOf("pub async fn browse_send(");
    const sig = browseRs.slice(at, browseRs.indexOf(") -> Result<SendOutcome", at));
    const params = [...sig.matchAll(/^\s{4}(\w+): (?!tauri::State|AppHandle)/gm)].map((m) => camel(m[1]));
    expect(params).toEqual(contract.sendParams);
  });
  it("BC-12 per-turn scope phrases are the ones the backend writes", () => {
    for (const phrase of Object.values(contract.scopePhrases)) expect(browseRs).toContain(`"${phrase}"`);
  });
  it("BC-19 the action kinds the contract names are the ones the route accepts", () => {
    const at = actionsRs.indexOf("pub enum Operation");
    const op = actionsRs.slice(at, actionsRs.indexOf("}\n", at));
    expect([...op.matchAll(/^\s{4}(\w+) \{/gm)].map((m) => m[1].toLowerCase())).toEqual(contract.actionKinds);
    expect(libRs).toContain(`"${contract.actionRoute}"`);
    const served = [...contract.readRoutes, ...contract.tabRoutes, contract.writeRoute, ...contract.codeRoutes];
    for (const route of served) expect(libRs).toContain(`"${route}"`);
  });
  it("BC-19 the old page routes keep answering an agent that still calls them", () => {
    for (const route of contract.legacyRoutes) expect(libRs).toContain(`"${route}"`);
  });
  it("BC-27 the queue cap is turn.rs's", () => {
    expect(turnRs).toContain(`pub const QUEUE_CAP: usize = ${contract.queueCap};`);
  });
  it("BC-17 the project cap is code.rs's", () => {
    expect(codeRs).toContain(`pub const MAX_PROJECTS: usize = ${contract.maxProjects};`);
  });
  it("BC-13 a Mosaic's page chat is captured as 'no mission'", () => {
    const capture = fnBody(browseRs, "captured_browse_mission");
    for (const prefix of contract.noMissionWorkspaces.prefixes) expect(capture).toContain(`"${prefix}"`);
  });
});

describe("the skill and the prompt teach what the backend does", () => {
  it("BC-1 BC-20 BC-21 tabs by number, web tools granted, download is the only write", () => {
    expect(skill).toContain("never the internal id");
    expect(skill).toContain("You are granted WebSearch and WebFetch");
    expect(skill).toContain("*only* path to disk");
  });
  it("BC-R2 the linked skill stays retired", () => {
    expect(skillRs).toMatch(/RETIRED_SKILLS: &\[&str\] = &\[[^\]]*"linked"/);
    expect(existsSync(join(process.cwd(), "skills/linked"))).toBe(false);
  });
  it("BC-19 the skill teaches the captured page, the action route, and the chat and repo the header shows", () => {
    for (const phrase of contract.skill.mustMention) expect(skill.toLowerCase(), `SKILL.md should mention ${phrase}`).toContain(phrase.toLowerCase());
    for (const route of contract.legacyRoutes) expect(skill, `SKILL.md still teaches ${route}`).not.toContain(routeLeaf(route));
  });
  it("BC-19 the first-turn tool docs teach the action route, not the old page routes", () => {
    const docs = fnBody(browseRs, "build_first_turn_prompt");
    expect(docs).toContain(contract.actionRoute);
    for (const route of contract.legacyRoutes) expect(docs, `the first turn still teaches ${route}`).not.toContain(routeLeaf(route));
  });
  it("BC-19 BC-21 every route the page agent may call is taught by its first turn or the skill", () => {
    const docs = fnBody(browseRs, "build_first_turn_prompt");
    const reach = [...contract.readRoutes, ...contract.codeRoutes, contract.actionRoute, ...contract.tabRoutes, contract.writeRoute];
    for (const route of reach) {
      expect(docs.includes(route) || skill.includes(route), `nothing teaches ${route}`).toBe(true);
    }
  });
  it("BC-R3 retired behaviour is gone from the skill", () => {
    for (const phrase of contract.skill.mustNotMention) expect(skill, `SKILL.md still teaches: ${phrase}`).not.toContain(phrase);
  });
  it("BC-R3 the retired sources strip's commands are gone", () => {
    for (const command of ["set_source_feedback", "get_source_feedback"]) expect(libRs, `${command} is retired with its strip`).not.toMatch(new RegExp(`\\b${command}\\b`));
  });
  it("BC-13 a page chat's first turn reads the CAPTURED mission's routes, not the global ones", () => {
    expect(browseRs).not.toMatch(/[^_]mission_context_block\(/);
    expect(browseRs).toContain("captured_mission_context_block(");
  });
  it("BC-22 the consult framing names its real caller", () => {
    expect(fnBody(browseRs, "consult_framing")).toContain("Companion");
    for (const phrase of contract.consultMustNotMention) expect(browseRs).not.toContain(phrase);
  });
  it("BC-22 /thread?tab= returns the turns about that tab, whichever chat they were in", () => {
    // The chat follows the user, so the discussion about a tab is spread over
    // chats: each turn's rows keep the tab they were sent against (schema v9).
    expect(fnBody(libRs, "handle_browser_thread")).toContain("browse.load_thread(");
    expect(browseRs).toMatch(/pub fn load_thread\([^)]*\)[^{]*\{\s*self\.db\.load_browse_thread_about\(/);
    expect(fnBody(browseRs, "browse_send")).toContain("target_browse_id");
    pinnedBy("src-tauri/src/db_tests.rs", "fn a_tabs_thread_includes_the_shared_chat_turns_about_it");
    pinnedBy("src-tauri/src/db_tests.rs", "fn a_v8_database_gains_the_browse_message_target");
  });
  it("BC-23 pinned by browse.rs first_turn_prompt_embeds_active_mission_goal", () => pinnedBy("src-tauri/src/browse.rs", "fn first_turn_prompt_embeds_active_mission_goal"));
  it("BC-17 pinned by browse.rs project_cards_are_once_per_session_and_never_match_snapshot_text", () => pinnedBy("src-tauri/src/browse.rs", "fn project_cards_are_once_per_session_and_never_match_snapshot_text"));
  it("BC-18 pinned by browse.rs provider-switch tests", () => {
    pinnedBy("src-tauri/src/browse.rs", "fn a_provider_switch_never_resumes_the_other_providers_id");
    pinnedBy("src-tauri/src/browse.rs", "fn a_switched_provider_is_handed_the_turns_it_missed");
  });
  it("BC-30 pinned by db_tests.rs a_browse_chat_pick_outlives_its_session_but_not_its_thread", () => pinnedBy("src-tauri/src/db_tests.rs", "fn a_browse_chat_pick_outlives_its_session_but_not_its_thread"));
});

describe("the activity line names what the agent is doing", () => {
  it("BC-34 a page action is named in the activity line, not as a bare 'Bash…'", () => {
    const phrases = [...Object.values(contract.activityLabels), ...Object.values(contract.actionLabels), ...Object.values(contract.tabActivityLabels)];
    for (const phrase of phrases) expect(procRs, `claude_proc.rs has no "${phrase}"`).toContain(phrase);
    for (const route of contract.retiredRoutes) expect(procRs, `dead branch for ${route}`).not.toContain(route);
  });
  it("BC-34 a page action's acknowledgement says what it did and on which tab", () => {
    const result = actionsRs.slice(actionsRs.indexOf("pub struct ActionResult"), actionsRs.indexOf("}\n", actionsRs.indexOf("pub struct ActionResult")));
    expect(result).toMatch(/pub kind: /);
    expect(result).toMatch(/pub tab: /);
  });
  it("BC-34 BC-41 the action route's acknowledgements reach the chat's live line and the tab", () => {
    expect(actionsRs).toContain('emit("browser-action"');
    // Wherever the listener lands (the chat, the pane, a hook), typed or not.
    const ui = ["src/components", "src/hooks", "src/lib"].flatMap((dir) =>
      readdirSync(join(process.cwd(), dir), { recursive: true, encoding: "utf8" })
        .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
        .map((f) => read(`${dir}/${f}`)));
    expect(ui.some((src) => /\blisten(?:<[^()]*?>)?\(\s*["'`]browser-action["'`]/.test(src)), "nothing listens to browser-action").toBe(true);
    // The pane hands the running actions to the chat and the dots to the tabs.
    expect(pane).toContain("usePageActions()");
    expect(pane).toMatch(/pageActions=\{pageActions\.running\}/);
    expect(pane).toMatch(/<BrowserTabRail[^>]*acting=\{/);
  });
  it("BC-41 every accepted action is answered, and its dot is its own turn's to clear", () => {
    // A request dropped mid-action (Stop kills the agent's curl) still
    // acknowledges an outcome: the guard is armed before the page's queue is
    // awaited, and settled only once an outcome has been reported.
    const execute = fnBody(actionsRs, "execute");
    expect(execute.indexOf("let mut owed = Owed {")).toBeGreaterThan(-1);
    expect(execute.indexOf("let mut owed = Owed {")).toBeLessThan(execute.indexOf("queue.serial.lock()"));
    expect(actionsRs).toMatch(/impl<R: Fn\(&ActionResult\)> Drop for Owed<R>/);
    // The acknowledgement names the turns driving the page; the dots clear
    // by them, not on any turn ending.
    expect(actionsRs).toContain("browse.turns_targeting(&request.label)");
    expect(read("src/hooks/usePageActions.ts")).toContain("[...by].every((turn) => ended.has(turn))");
  });
  it("BC-34 BC-41 what an action did is written onto the turn that targets its page, so the row outlives a relaunch", () => {
    // Every outcome path reports, and reporting writes the step.
    expect(fnBody(actionsRs, "report")).toContain("note_action(");
    expect(actionsRs.match(/report\(&app, &result\)/g)?.length).toBeGreaterThanOrEqual(3);
    expect(browseRs).toContain("turn::push_activity(");
    for (const verb of Object.values(contract.actionOutcomes.done)) expect(actionsRs, `no "${verb}" outcome`).toContain(`"${verb} `);
    expect(actionsRs).toContain(`"${contract.actionOutcomes.tookOver}"`);
  });
});

describe("the page chat's UI laws", () => {
  it("BC-27 the composer is never disabled, and its one button is the layer's", () => {
    expect(composer).toContain("<textarea");
    const textarea = composer.slice(composer.indexOf("<textarea"), composer.indexOf("/>", composer.indexOf("<textarea")));
    expect(textarea).not.toMatch(/\bdisabled=/);
    expect(chat).toContain("composerModel({");
    expect(composer).toMatch(/<SendStopButton[^>]*state=\{model\.button\}/);
  });
  it("BC-33 nothing in the chat takes the caret on mount", () => {
    for (const src of [chat, composer, parts]) expect(src).not.toMatch(/autoFocus/);
  });
  it("BC-25 BC-36 the model picker sits in the composer's footer, never in the header", () => {
    expect(header).not.toContain("BrowseHarnessChip");
    expect(chat).not.toContain("data-browser-chat-harness");
    expect(chat).toMatch(/picker=\{<BrowseHarnessChip harness=\{harness\} footer \/>\}/);
  });
  it("BC-39 the status rail sits between the thread and the composer, over the thread, never in it", () => {
    const thread = chat.indexOf("data-browser-chat-messages");
    const rail = chat.indexOf("<StatusRail");
    const composerAt = chat.indexOf("data-browser-chat-composer");
    expect(thread).toBeGreaterThan(0);
    expect(rail).toBeGreaterThan(thread);
    expect(composerAt).toBeGreaterThan(rail);
    // A zero-height anchor (the queue tray's), so nothing it opens takes height.
    expect(parts).toMatch(/className="rl-queue-anchor rb-rail-anchor"/);
  });
  it("BC-40 a highlight, an element or a Task-list item arrives as a chip, and the card shows it again", () => {
    expect(chat).toMatch(/const parts = userTurnParts\(seed\.text\);\s*addChips\(parts\.chips\)/);
    expect(chat).toContain("composeTurn(chips, draft)");
    expect(chat).toMatch(/context=\{<TurnContext chips=\{parts\.chips\} pictures \/>\}/);
  });
  it("BC-38 the thread scrolls by the rule every chat shares, and End and the rail's pill jump", () => {
    expect(chat).toMatch(/= useStickToBottom<HTMLDivElement>\(\[messages, liveText\]\)/);
    expect(chat, "a scroll rule of its own is back").not.toMatch(/scrollTop|scrollIntoView/);
    expect(chat).toMatch(/e\.key === "End" && !typingIn\(e\.target\)\) \{\s*e\.preventDefault\(\);\s*jump\(\);/);
    expect(chat).toContain("onJump={jump}");
    pinnedBy("src/hooks/useStickToBottom.test.tsx", "BC-38 follows a new reply, then holds it at its start once it outgrows the view");
  });
  it("BC-35 links in replies open as Redline tabs", () => {
    // Every turn the chat draws hands its link handler to the one reply
    // anatomy, which gives it to the markdown live and settled.
    const turns = [...chat.matchAll(/<(ReplyBlock|UserTurn)\b[^>]*/g)].map((m) => m[0]);
    expect(turns.length).toBeGreaterThanOrEqual(3);
    for (const turn of turns) expect(turn).toContain("onOpenLink={onOpenLink}");
    expect(replyBlock).toMatch(/<StreamingText[^>]*onOpenLink=\{onOpenLink\}/);
    expect(replyBlock).toMatch(/<MarkdownView[^>]*onLinkClick=\{onOpenLink\}/);
  });
  it("BC-3 BC-36 BC-42 'Keep on this tab' is an icon in the chat header, and New chat is in its Chats list", () => {
    expect(header).toContain('aria-label="Keep on this tab"');
    expect(header).toMatch(/<BrowserPopover[^>]*title="Chats"[\s\S]*>New chat<[\s\S]*<ChatList/);
    expect(header).toContain('invoke<ListedChat[]>("browse_chats")');
    pinnedBy("src/components/BrowserChat.header.test.tsx", "lists every chat with its repo and where it is kept, and opens the one picked");
    pinnedBy("src-tauri/src/db_tests.rs", "fn the_chats_list_has_every_page_chat_newest_first");
  });
  it("BC-12 BC-43 the header says which page and which repo in the words the turn carries", () => {
    expect(header).toContain("contextLine(conversation)");
    expect(header).toMatch(/<ProjectPicker value=\{repo\.path\} none="No repo"/);
    expect(chat).toMatch(/turnEnvelope\(target, place, text, repo\?\.path \?\? null, snapshot\)/);
  });
  it("BC-43 what the page chat keeps is what Files, Changes and the tab strip are told", () => {
    expect(pane).toMatch(/onPageContext\?\.\(\{.*saved: savedRepo/);
    // With none kept, the chat, a mission and the strip read one answer.
    expect(app).toContain("ownPageProject === undefined ? tabProject : ownPageProject");
    expect(app).toMatch(/projectDir=\{pageProject\}\s*projectOptions=\{projectOptions\}/);
    // Picked in Files instead, where it has none: the same write.
    expect(app).toContain('new CustomEvent("redline-page-repo", { detail: path })');
    expect(read("src/hooks/useChatRepos.ts")).toContain('PAGE_REPO_EVENT = "redline-page-repo"');
    pinnedBy("src-tauri/src/browse.rs", "fn a_first_message_settles_the_repo_the_chip_showed");
  });
  it("BC-45 pinned by BrowserPane.lifecycle.test and the one place a chat is replaced", () => {
    expect(read("src/hooks/useChatWorld.ts")).toContain("for (const chat of letGo(from, next)) void handOver(chat, on);");
    pinnedBy("src/components/BrowserPane.lifecycle.test.tsx", "goes to the chat that takes its place, whichever way it does");
    pinnedBy("src/components/BrowserPane.lifecycle.test.tsx", "takes its files into that chat's folder, which is all its agent may read");
  });
  it("BC-44 pinned by browse.rs and mission.rs resume tests", () => {
    pinnedBy("src-tauri/src/browse.rs", "fn a_codex_chat_from_before_repos_goes_on_in_the_folder_its_thread_records");
    pinnedBy("src-tauri/src/browse.rs", "fn a_chat_from_before_repos_resumes_where_it_started");
    pinnedBy("src-tauri/src/browse.rs", "fn a_session_that_cannot_resume_starts_over_with_a_recap");
    pinnedBy("src-tauri/src/mission.rs", "fn a_mission_stays_where_it_started_whichever_page_is_in_front");
    pinnedBy("src-tauri/src/mission.rs", "fn a_mission_from_before_folders_were_kept_resumes_where_it_started");
    pinnedBy("src-tauri/src/mission.rs", "fn a_mission_that_cannot_resume_starts_over_with_a_recap_in_the_same_message");
  });
  it("BC-R4 BC-R5 no rail, no pane-owned switcher, no iframe", () => {
    expect(existsSync(join(process.cwd(), "src/components/DockEdgeTab.tsx"))).toBe(false);
    expect(pane).not.toContain("DiscussionSwitcher");
    expect(pane + chat).not.toMatch(/^\s*<iframe\b/m);
  });
  it("BC-R1 pinned by BrowserPane.lifecycle.test 'forgets the retired per-tab chat key'", () => pinnedBy("src/components/BrowserPane.lifecycle.test.tsx", "forgets the retired per-tab chat key"));
  it("BC-2 BC-3 BC-R7 pinned by BrowserPane.lifecycle.test's follow cases", () => {
    pinnedBy("src/components/BrowserPane.lifecycle.test.tsx", "keeps one chat on screen from tab to tab, and moves the page under it");
    pinnedBy("src/components/BrowserPane.lifecycle.test.tsx", "keeps a chat on its tab, and a new one follows");
    for (const src of [pane, chat, header]) expect(src).not.toMatch(/linkedMode|[Ll]inked mode/);
  });
  it("BC-25 pinned by BrowseHarnessChip.test", () => {
    pinnedBy("src/components/BrowseHarnessChip.test.tsx", "is never disabled, so a pick can change while a reply streams");
    pinnedBy("src/components/BrowseHarnessChip.test.tsx", "inherits the last pick on a new chat and stores it on the first send only");
  });
  it("BC-26 pinned by BrowserChat.header.test", () => {
    pinnedBy("src/components/BrowserChat.header.test.tsx", "signs each reply with the provider that wrote it");
    pinnedBy("src/components/BrowserChat.header.test.tsx", "bylines the streaming reply with the provider it was sent to, not a pick made since");
  });
  it("BC-28 pinned by useAgentTurn.test", () => {
    pinnedBy("src/hooks/useAgentTurn.test.ts", "restores a mid-turn stream from the probe, then folds only the new deltas");
    pinnedBy("src/hooks/useAgentTurn.test.ts", "drops a send whose args were still building when the panel went away");
  });
  it("BC-32 pinned by browseChatState.test", () => pinnedBy("src/lib/browseChatState.test.ts", "NEVER drops a tab that still exists, however stale"));
  it("BC-24 no reply action is threaded that can never render", () => {
    const providerAlwaysWraps = /<ConversationSourceContext\.Provider value=\{\{/.test(chat);
    const gatedOff = /!source && onSendTo(Redline|Drafter)/.test(chat);
    expect(providerAlwaysWraps && gatedOff, "Send to Claude Code / Open in Drafter are dead props").toBe(false);
  });
  it("BC-24 Add to mission records the page the reply was about, not the anchored tab", () => {
    // The pane's handler, handed to the chat while a mission is active.
    expect(pane).toContain("onAddToMission={mission.activeMission ? chatHandlers.addToMission : undefined}");
    const pin = pane.slice(pane.indexOf("addToMission: (body"), pane.indexOf("});", pane.indexOf("addToMission: (body")));
    expect(pin).not.toMatch(/sourceUrl:\s*discussionTab\.url/);
    // The tab its turn targeted, which the message keeps, so an older reply
    // is not filed under the tab on screen now.
    expect(pin).toMatch(/\(body: string, targetBrowseId\?: string \| null\) =>/);
    expect(pin).toContain("t.browseId === targetBrowseId");
    expect(chat).toMatch(/onAddToMission\?\.\(body, targetBrowseId\)/);
    pinnedBy("src/components/BrowserPane.lifecycle.test.tsx", "pins an older reply to the page its turn targeted");
  });
  it("BC-11 the grounding watermark moves only once a send succeeds", () => {
    const build = chat.slice(chat.indexOf("buildSendArgs:"), chat.indexOf("makeMessage:"));
    expect(build, "a failed send would skip the next re-snapshot").not.toMatch(/lastGroundedLabel\.current\s*=/);
  });
  it("BC-9 BC-10 the pane shows and advertises only the conversation the layer resolves", () => {
    expect(pane).toMatch(/conversation=\{conversation\}/);
    expect(pane).toContain("resolveConversation(chatWorld)");
    expect(pane).toContain("dockDescriptor(chatWorld)");
    // Every move of the conversation is an event; no cell of its own is left.
    for (const cell of ["setDiscussionId", "setFlipFor", "setLinkedByWorkspace", "pageChatIdentity"]) expect(pane, `${cell} is back`).not.toContain(cell);
  });
  it("BC-12 BC-13 a turn sends the layer's envelope, grounded by its snapshot rule", () => {
    const build = chat.slice(chat.indexOf("buildSendArgs:"), chat.indexOf("makeMessage:"));
    expect(build).toContain("turnEnvelope(");
    expect(build).toContain("needsSnapshot(");
    expect(build).not.toMatch(/\bfollowingTabs:|\bworkspaceId:/);
  });
  it("BC-14 BC-33 a seed does what seedPolicy says its gesture means", () => {
    expect(chat).toContain("seedPolicy(seed.source)");
    expect(pane).toContain("seedPolicy(source).toChat");
    expect(chat).not.toMatch(/seed\.autoSend/);
  });
  it("BC-24 a reply offers what replyActions lists, in its order", () => {
    expect(chat).toContain("replyActions({");
  });
  it("BC-31 a tab a running turn TARGETS stays live (a chat runs on a thread no tab owns)", () => {
    expect(browseRs).toContain("record_target(");
    expect(fnBody(libRs, "browser_can_suspend")).toContain("is_targeted(");
    pinnedBy("src-tauri/src/browse.rs", "fn a_tab_a_running_turn_targets_stays_live");
  });
  it("BC-R6 there is no pill and no hover composer over the browser (D27)", () => {
    expect(door).not.toMatch(/onPillClick|compactOpen|renderMonochatComposer\("card"\)/);
    expect(door).not.toContain("pillComposerDestinations");
  });
});
