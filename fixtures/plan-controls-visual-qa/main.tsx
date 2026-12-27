import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { CommentThread } from "../../src/components/CommentThread";
import { MarkdownView } from "../../src/components/MarkdownView";
import { PlanStateMenu } from "../../src/components/PlanStateMenu";
import { MoveToRepoDialog } from "../../src/components/MoveToRepoDialog";
import { ServersPane } from "../../src/components/ServersPane";
import { applyTheme } from "../../src/theme/applyTheme";
import "../../src/styles.css";
function Fixture() {
 const [move,setMove]=useState(false),[surface,setSurface]=useState("plan");
 useEffect(()=>{(window as any).__qa={setTheme:applyTheme,setMove,setSurface};document.documentElement.dataset.qaReady="true";},[]);
 if(surface==="servers")return <ServersPane scan={{running:[{pid:100,port:5173,extraPorts:[5174],url:"http://localhost:5173",comm:"node",args:"vite",projectPath:"/code/redline",projectName:"Redline",stack:"Redline (Vite)",runCommand:"npm run dev",thumbPath:null},{pid:101,port:3000,extraPorts:[],url:"http://localhost:3000",comm:"node",args:"next dev",projectPath:"/code/machine-os",projectName:"MachineOS",stack:"MachineOS (Next.js)",runCommand:"npm run dev",thumbPath:null}],recent:[{id:1,projectPath:"/code/research",projectName:"Research",port:4321,url:"http://localhost:4321",stack:"Research (Astro)",runCommand:"npm run dev",lastSeenAt:Date.now()-1200000,thumbPath:null,portBusy:false}],others:[{pid:9,port:5353,comm:"mDNSResponder"}],redline:[{port:7676,role:"Bridge"}]}} error={null} onRefresh={()=>{(window as any).__qaRefreshed=true;}} onStop={()=>{(window as any).__qaStopped=true;}} onPlanStop={async()=>({root:100,rootLabel:"Vite",pids:[100],collateralPorts:[]})} projectOptions={[]} onRun={(path,command)=>{(window as any).__qaRun={path,command};}} onOpenUrl={url=>{(window as any).__qaOpen=url;}}/>;
 return <main style={{height:"100vh",overflow:"auto",padding:24,background:"var(--color-paper)",color:"var(--color-ink)"}}>
 <h1 style={{fontSize:20,marginBottom:16}}>Redline · Plan discussion</h1>
 <div style={{display:"flex",gap:24,alignItems:"start",flexWrap:"wrap"}}>
 <article data-qa="wide" style={{width:430,border:"1px solid var(--color-rule)",padding:16,borderRadius:12}}>
 <p>How should we scope this?</p>
 <CommentThread sessionId="qa-sidecar" comment={{id:"qa-c",body:"How should we scope this?",type:"question",status:"resolved",createdAt:1,anchorId:"A.1"}} autoOpen/>
 </article>
 <aside style={{width:360}}><h2>Plan controls</h2>
 <div style={{padding:16}}><PlanStateMenu session={{status:"approved",runState:null}} onState={()=>{}} onMove={()=>setMove(true)}>Approved · not built</PlanStateMenu></div>
 <p>The plan editor keeps its light figure plate:</p><MarkdownView rich body={'```mermaid\nflowchart LR\n  review[review] --> build[build]\n```'}/>
 </aside>
 {/* The comment pane's default width (320px), card padding included. */}
 <article data-qa="pane" style={{width:296,border:"1px solid var(--color-rule)",padding:12,borderRadius:6}}>
 <p>Scope this per seat.</p>
 <CommentThread sessionId="qa-sidecar" comment={{id:"qa-d",body:"Scope this per seat.",type:"feedback",status:"draft",createdAt:1,anchorId:"A.2"}} autoOpen/>
 </article>
 </div>
 {move&&<MoveToRepoDialog markdown="# Redline work" currentProject="/code/redline" options={[{path:"/code/redline",name:"redline",source:"folder"}]} onConfirm={async()=>{}} onCancel={()=>setMove(false)}/>}
 </main>;
}
applyTheme("studio");
createRoot(document.getElementById("root")!).render(<Fixture/>);
