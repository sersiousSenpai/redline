// SPDX-License-Identifier: Apache-2.0
// The first-frame shell carries only this boundary. Warming the editor also
// warms its chrome, so the door's spring never animates a loading fallback.
import { lazy, Suspense } from "react";
import type { DrafterPaneProps } from "./drafterImpl";
export type { DrafterPaneProps, DrafterRecovery } from "./drafterImpl";
const loadDrafterPane = () => import("./drafterImpl");
const Pane = lazy(() => loadDrafterPane().then(m => ({ default: m.DrafterPane })));
export const loadPromptDrafter = () => Promise.all([import("../../components/PromptDrafter"), loadDrafterPane()]).then(([editor]) => editor);
export function DrafterPane(props: DrafterPaneProps) {
  return <Suspense fallback={null}><Pane {...props} /></Suspense>;
}
