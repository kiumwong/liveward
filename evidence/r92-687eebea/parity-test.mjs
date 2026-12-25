import fs from "node:fs"; import http from "node:http"; import path from "node:path";
import { chromium } from "/home/hatch/workspace/liveward/combined-test-dec23-1907et-work/tree/node_modules/playwright-core/index.mjs";
const here=path.dirname(new URL(import.meta.url).pathname), root=path.join(here,"tree/public"), out=path.join(here,"evidence"); fs.mkdirSync(out,{recursive:true});
const results=[]; const check=(n,ok,d="")=>{results.push({name:n,ok:!!ok,detail:String(d)});console.log((ok?"PASS ":"FAIL ")+n+(d?" — "+d:""));};
const mime={".html":"text/html",".css":"text/css",".js":"text/javascript",".mjs":"text/javascript",".json":"application/json",".png":"image/png",".svg":"image/svg+xml",".webp":"image/webp"};
const server=http.createServer((req,res)=>{let p=decodeURIComponent(new URL(req.url,"http://x").pathname); if(p==="/")p="/index.html"; const f=path.join(root,p); if(!f.startsWith(root)||!fs.existsSync(f)||fs.statSync(f).isDirectory()){res.writeHead(404);res.end();return;} res.writeHead(200,{"content-type":mime[path.extname(f)]||"application/octet-stream"}); fs.createReadStream(f).pipe(res);});
await new Promise(r=>server.listen(0,"127.0.0.1",r)); const base=`http://127.0.0.1:${server.address().port}`;
const browser=await chromium.launch({headless:true,executablePath:"/home/hatch/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome"});
async function compose(p){await p.route("**/api/**",r=>r.fulfill({status:404,contentType:"application/json",body:"{}"}));await p.emulateMedia({reducedMotion:"reduce"});await p.goto(base+"/");await p.waitForTimeout(250);
 return p.evaluate(async()=>{const {composeLandingPiece}=await import("/lw-landing-entry.mjs");window.__identity={verified:true,accountRef:"mock-a",epoch:1};
 const seam={...globalThis.__LW_JOIN_SEAM__,lease:()=>({projectId:"p1"})};
 const joined={identityHolder:{get:()=>window.__identity},mount:{refreshProjects:async()=>{const v=document.getElementById("projectsView");v.hidden=false;if(!document.getElementById("workspaceMountTitle")){const t=document.createElement("h2");t.id="workspaceMountTitle";t.tabIndex=-1;t.textContent="My websites";v.prepend(t);}}},
 creationContract:{supportsSelectedTemplate:true,quota:async()=>({view:{known:true,generateRemaining:2,refineRemaining:3,resetAtUtc:"2026-12-25T00:00:00.000Z"},known:true}),resolveInspiration:async()=>({status:"resolved",references:[],failedUrls:[]}),submit:async()=>{document.getElementById("editButton")?.click();return{status:"completed",html:"<h1>Crumb</h1>",projectId:"p1",canApply:()=>true};}}};
 const piece=composeLandingPiece({env:{R92_FE1_ENABLED:"true"},joined,seam});return{mounted:piece.mounted,wired:piece.controllerWired};});}
for(const[label,w,h]of[["1440",1440,1000],["390",390,844]]){
 const ctx=await browser.newContext({viewport:{width:w,height:h},timezoneId:"America/New_York"});const p=await ctx.newPage();const errors=[];p.on("pageerror",e=>errors.push(e.message));
 const c=await compose(p);check(label+" compose signed-in",c.mounted&&c.wired,JSON.stringify(c));await p.waitForTimeout(150);
 // dashboard surface
 await p.click("#lw-landing-my-websites").catch(async()=>{await p.evaluate(()=>document.querySelectorAll("button").forEach(b=>{if(/My websites/.test(b.textContent))b.click();}));});
 await p.waitForTimeout(250);
 const dash=await p.evaluate(()=>({projectsHidden:document.getElementById("projectsView").hidden,landingHidden:document.getElementById("lw-landing-root").hidden,focus:document.activeElement.id,heading:document.getElementById("projectsHeading")?.textContent,overflow:document.documentElement.scrollWidth>innerWidth+1}));
 check(label+" dashboard only + focus",!dash.projectsHidden&&dash.landingHidden&&dash.focus!=="BODY"&&!dash.overflow,JSON.stringify(dash));
 await p.screenshot({path:path.join(out,`dashboard-${label}.png`)});
 // keyboard in dashboard: tab order no body loss
 const order=[];for(let i=0;i<8;i++){await p.keyboard.press("Tab");order.push(await p.evaluate(()=>document.activeElement.id||document.activeElement.tagName));}
 check(label+" dashboard keyboard cycles, no trap",order.filter(x=>x==="newProjectButton").length>=2,order.join(" > "));
 // editor + history + tabs
 await p.evaluate(()=>document.getElementById("editButton")?.click());await p.waitForTimeout(200);
 const ed=await p.evaluate(()=>({editorHidden:document.getElementById("editor").hidden,projectsHidden:document.getElementById("projectsView").hidden,historyLabel:document.getElementById("historyList")?.getAttribute("aria-label"),historyRole:document.getElementById("historyList")?.getAttribute("role"),tabs:[...document.querySelectorAll('[role="tab"]')].map(t=>t.id+":"+t.getAttribute("aria-selected")),overflow:document.documentElement.scrollWidth>innerWidth+1}));
 check(label+" editor only, tabs labelled",!ed.editorHidden&&ed.projectsHidden&&ed.tabs.length>=3&&!ed.overflow,JSON.stringify(ed));
 check(label+" history list accessible name",!!ed.historyLabel,JSON.stringify(ed));
 await p.screenshot({path:path.join(out,`editor-${label}.png`)});
 // tab arrow-key pattern
 await p.focus("#tabDesign");await p.keyboard.press("ArrowRight");await p.waitForTimeout(100);
 const tabFocus=await p.evaluate(()=>document.activeElement.id);
 check(label+" editor tabs arrow-key moves focus",tabFocus!=="tabDesign"&&tabFocus!=="",tabFocus);
 // profile / usage
 await p.evaluate(()=>{document.getElementById("homeButton")?.click();});await p.waitForTimeout(150);
 await p.evaluate(()=>document.getElementById("lw-landing-profile")?.click());await p.waitForTimeout(250);
 const prof=await p.evaluate(()=>({panelHidden:document.getElementById("profilePanel").hidden,focus:document.activeElement.id,headingTab:document.getElementById("profileHeading")?.tabIndex,overflow:document.documentElement.scrollWidth>innerWidth+1}));
 check(label+" profile opens, focus inside",!prof.panelHidden&&prof.focus!=="BODY"&&!prof.overflow,JSON.stringify(prof));
 await p.screenshot({path:path.join(out,`profile-usage-${label}.png`)});
 await p.keyboard.press("Escape");await p.waitForTimeout(150);
 const esc=await p.evaluate(()=>({panelHidden:document.getElementById("profilePanel").hidden,focus:document.activeElement.id}));
 check(label+" profile Escape closes + focus returns",esc.panelHidden&&esc.focus!=="BODY",JSON.stringify(esc));
 check(label+" no page errors",errors.length===0,errors.join(";"));
 await ctx.close();
}
await browser.close();server.close();
const pass=results.filter(r=>r.ok).length;fs.writeFileSync(path.join(out,"results.json"),JSON.stringify({pass,total:results.length,results},null,2));
console.log(`TOTAL ${pass}/${results.length}`);process.exit(pass===results.length?0:1);
