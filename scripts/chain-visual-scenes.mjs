// SPDX-License-Identifier: Apache-2.0
// Real App interactions; only provider arrival is simulated by the fixture.
export const CHAIN_SCENES = ["draft-plan-chain", "split-two-plans"];
const active = ".rl-wb-tab-body:not([data-hidden])";
export function chainDrives(drafter, selectPlan, controlsSeated) {
  return {
    "draft-plan-chain": [
      ...drafter.flatMap(step => step.do === "viewport" && step.width ? [step,
        { do: "waitFor", expr: "(() => { const b=document.querySelector('.rl-fd-island .rl-composer-chip[aria-label=Mode]'); return !!b && b.getBoundingClientRect().width>0; })()", timeout: 8000, why: "wait for the Front Door portal to settle after resize" },
      ] : [step]),
      { do: "eval", expr: `window.__qaOriginTab = document.querySelector('${active}').dataset.wbTab; window.__qaOriginTabCount = document.querySelectorAll('.rl-wb-strip [role=tab]').length`, why: "remember the draft's actual tab identity" },
      { do: "click", css: ["button[title='Plan this (⌘⇧⏎)']"], why: "launch the drafted brief through the real App callback" },
      { do: "waitFor", expr: "window.__qa.calls().some(c=>c.cmd==='record_plan_launch' && c.args?.draftId) && window.__qa.terminals().some(t=>t.input.some(s=>s.includes('claude')))", timeout: 12000, why: "draft provenance recorded and the launch submitted to fake PTY" },
      { do: "eval", expr: "document.activeElement?.blur(); window.__qa.advance(6000); window.__qa.arriveDraftPlan()", why: "simulate provider plan arrival correlated to the actual launch id" },
      { do: "waitFor", expr: `(() => { const body=document.querySelector('${active}'); return body?.dataset.wbTab===window.__qaOriginTab && document.querySelectorAll('.rl-wb-strip [role=tab]').length===window.__qaOriginTabCount && !!body.querySelector('[data-pane-kind=plan]') && body.textContent.includes('Drafted queue implementation'); })()`, timeout: 12000, why: "the plan joins the original draft tab without adding a workbench tab" },
      { do: "click", within: ".rl-session-view-tabs", text: "Draft", up: "button", why: "return to the retained source draft through its session view" },
      { do: "waitFor", expr: `document.querySelectorAll('${active} [data-pane-kind=drafter] .ProseMirror').length===1 && document.querySelector('${active} [data-pane-kind=drafter] .ProseMirror')?.textContent.includes('A brief for the durable jobs queue')`, timeout: 8000, why: "one editor retains the authored brief after plan arrival" },
      { do: "snapshot", name: "retained-draft", why: "the source draft remains inspectable in the chain" },
      { do: "click", within: ".rl-session-view-tabs", text: "Plan", up: "button", why: "return to the plan in the same tab" },
    ],
    "split-two-plans": [
      ...selectPlan,
      { do: "eval", expr: `window.__qaOriginTab=document.querySelector('${active}').dataset.wbTab`, why: "remember the first plan tab" },
      { do: "eval", expr: `(() => { const row=[...document.querySelectorAll('.rl-sb .rl-session-row')].find(r=>r.textContent.includes('Din backend: Hono + Fly')); const target=document.querySelector('${active} [data-pane-kind=plan]'); if(!row||!target) throw Error('missing plan drag endpoint'); const dataTransfer=new DataTransfer(); row.dispatchEvent(new DragEvent('dragstart',{bubbles:true,dataTransfer})); const r=target.getBoundingClientRect(); const init={bubbles:true,cancelable:true,dataTransfer,clientX:r.right-16,clientY:r.top+r.height/2}; target.dispatchEvent(new DragEvent('dragover',init)); target.dispatchEvent(new DragEvent('drop',init)); row.dispatchEvent(new DragEvent('dragend',{bubbles:true,dataTransfer})); })()`, why: "drag the second sidebar plan onto the first pane's right edge using the actual native-drop handlers" },
      { do: "waitFor", expr: `(() => { const body=document.querySelector('${active}'); return body?.dataset.wbTab===window.__qaOriginTab && body.querySelectorAll('[data-pane-kind=plan]').length===2 && !!body.querySelector('.rl-split-divider') && body.textContent.includes('Din roadmap: next steps') && body.textContent.includes('Din backend: Hono + Fly'); })()`, timeout: 10000, why: "both distinct plans occupy a generic split in the original tab" },
      { do: "waitFor", expr: controlsSeated(true), timeout: 5000, why: "the outline and the zoom pill sit over the focused plan's text" },
    ],
  };
}
