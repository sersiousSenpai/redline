// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
// @vitest-environment jsdom
import { Editor } from "@tiptap/core";
import { expect, it } from "vitest";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";

import { planExtensions } from "../editor/extensions/planExtensions";
import { presenceUser } from "./liveSession";

// The cursor extension writes `user` after PlanEditor does. With only a name
// and a color in it, the owner's list had no invite to take back: no Remove.
it("the editor's cursor keeps who a person is and the invite they came in on", () => {
  const document_ = new Y.Doc();
  const awareness = new Awareness(document_);
  const user = presenceUser({ user: { name: "Lin", color: "#123456" }, role: "collaborator", inviteHash: "h1" });
  const editor = new Editor({ element: document.createElement("div"), extensions: planExtensions({ document: document_, cursor: { awareness, user } }) });
  expect(awareness.getLocalState()?.user).toEqual({ name: "Lin", color: "#123456", role: "collaborator", inviteHash: "h1" });
  editor.destroy();
  awareness.destroy();
});
