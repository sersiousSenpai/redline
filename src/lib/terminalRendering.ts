// SPDX-License-Identifier: Apache-2.0
// A glyph atlas can be shared by several xterms. Invalidate the entire fleet
// in one task, before any renderer paints against an atlas another cleared.
export interface TerminalRenderer {
  invalidate(): void;
  repaint(): void;
}

const fleet = new Set<TerminalRenderer>();
let scheduled = false;
export function registerTerminalRenderer(renderer: TerminalRenderer): () => void {
  fleet.add(renderer);
  return () => { fleet.delete(renderer); };
}

export function recoverTerminalRendering(): void {
  if (scheduled) return;
  scheduled = true;
  queueMicrotask(() => {
    scheduled = false;
    const live = [...fleet];
    for (const renderer of live) renderer.invalidate();
    for (const renderer of live) renderer.repaint();
  });
}
