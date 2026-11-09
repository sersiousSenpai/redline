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
  // Native focus/geometry callbacks arrive in separate script evaluations.
  // A microtask drains after EACH evaluation, multiplying fleet-wide work
  // and starving input. Coalesce the whole burst at the next paint instead.
  requestAnimationFrame(() => {
    try {
      const live = [...fleet];
      for (const renderer of live) renderer.invalidate();
      for (const renderer of live) renderer.repaint();
    } finally {
      // Keep the guard through recovery: a renderer's own invalidation must
      // not recursively schedule another fleet-wide recovery.
      scheduled = false;
    }
  });
}
