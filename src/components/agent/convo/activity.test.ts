// SPDX-License-Identifier: Apache-2.0
import { expect, it } from "vitest";
import { convoReducer, initialConvoState, MAX_ROWS } from "./reducer";
import type { ActivitySnapshot, ConvoEvent } from "./types";
const activity: ActivitySnapshot = { sessionId: "s", epoch: 0, coverage: "partial", sourceAvailable: true, agents: [{
  id: "child", parentId: "main", turnId: "u", launchId: "launch", task: "Map product", status: "working", latestAction: "Reading",
  startedAt: 1, endedAt: null, lastObservedAt: 2, sourceAvailable: true, summary: null, usage: null, turnUsage: null, actions: [],
}] };
const event = (id: string, offset: number, body: object, epoch = 0): ConvoEvent => ({ id, offset, epoch, ts: offset, ...body } as ConvoEvent);
const observe = (offset: number, value = activity) => event(`a${offset}`, offset, { kind: "activity", activity: value }, value.epoch);
const batch = (events: ConvoEvent[]) => ({ type: "batch" as const, batch: { events } });
it("retains child lifecycle across launch result, parent end, interruption, and trimming", () => {
  let state = convoReducer(initialConvoState(), batch([observe(1), event("result", 2, { kind: "tool_result", toolUseId: "launch", isError: false, preview: "started" }), event("end", 3, { kind: "turn_end" }), event("stop", 4, { kind: "interrupted" })]));
  state = convoReducer(state, batch(Array.from({ length: MAX_ROWS + 10 }, (_, i) => event(`text${i}`, i + 5, { kind: "assistant_text", text: "x" }))));
  expect(state.facts.activity?.value.agents[0].status).toBe("working");
  expect(state.hasOlder).toBe(true);
});
it("deduplicates replay and never rolls activity back on older pages", () => {
  const current = observe(20);
  const state = convoReducer(initialConvoState(), batch([current]));
  expect(convoReducer(state, batch([current]))).toBe(state);
  const old = { ...activity, agents: [] };
  const paged = convoReducer(state, { type: "page", page: { events: [observe(1, old)], hasOlder: false } });
  expect(paged.facts.activity?.value).toEqual(activity);
  expect(paged.events.filter(e => e.kind === "activity")).toHaveLength(1);
});
it("rejects old activity after epoch changes and clears on reset", () => {
  let state = convoReducer(initialConvoState(), batch([observe(20)]));
  state = convoReducer(state, batch([event("clear", 0, { kind: "epoch", reason: "clear" }, 1)]));
  state = convoReducer(state, { type: "page", page: { events: [observe(1)], hasOlder: false } });
  expect(state.facts.activity).toBeNull();
  expect(convoReducer(state, { type: "reset" }).facts.activity).toBeNull();
});
it("bounds snapshot retention independently of transcript rows", () => {
  let state = initialConvoState();
  for (let i = 0; i < 500; i++) state = convoReducer(state, batch([observe(i)]));
  expect(state.events).toHaveLength(1);
  expect(Object.keys(state.seq)).toHaveLength(1);
});
it("reconnect snapshot cannot overwrite a newer live observation", () => {
  const state = convoReducer(initialConvoState(), batch([observe(20)]));
  const next = convoReducer(state, { type: "snapshot", snapshot: { subscriptionId: "sub", events: [observe(10, { ...activity, agents: [] })], hasOlder: false } });
  expect(next.facts.activity?.value).toEqual(activity);
});

it("rejects an older host snapshot at the same timestamp and transcript offset", () => {
  const current = { ...observe(20), id: "host:20" };
  const previous = { ...observe(20, { ...activity, agents: [] }), id: "host:19" };
  const state = convoReducer(initialConvoState(), batch([current]));
  const next = convoReducer(state, { type: "snapshot", snapshot: { subscriptionId: "race", events: [previous], hasOlder: false } });
  expect(next.facts.activity?.value.agents).toHaveLength(1);
});
