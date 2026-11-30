const $=id=>document.getElementById(id);
const SAMPLE='<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Sunday Studio</title><style>*{box-sizing:border-box}body{margin:0;background:#f5f1e8;color:#2c352e;font:16px/1.6 Georgia,serif}nav{display:flex;justify-content:space-between;padding:24px 7%;border-bottom:1px solid #d5d8cd}main{padding:12% 7%;max-width:900px}h1{font-size:clamp(42px,8vw,88px);letter-spacing:-.06em;line-height:1;margin:20px 0}p{max-width:500px;color:#526052}small{font-family:system-ui;letter-spacing:.18em;text-transform:uppercase}.tag{display:inline-block;background:#c9d8b3;padding:12px 20px;border-radius:40px;color:#2c352e;font-family:system-ui}footer{padding:28px 7%;border-top:1px solid #d5d8cd}</style></head><body><nav><strong>Sunday Studio</strong><small>Design with intention</small></nav><main><small>Independent creative studio</small><h1>Make room for beautiful things.</h1><p>Thoughtful digital experiences for brands, people and ideas that deserve to be seen.</p><span class="tag">Explore our work</span></main><footer>Sunday Studio · A sample website</footer></body></html>';
let html=SAMPLE, busy=false, publishedId=null;
const policy="<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'\">";
function render(){ $("preview").srcdoc=policy+html; if($("code").value!==html)$("code").value=html; }
function status(message){$("status").textContent=message;}
function setBusy(v){busy=v;for(const id of ["generate","refine","publish","import","sample","download","code"])$(id).disabled=v;}
function complete(v){return typeof v==="string"&&v.length<=160000&&/^\s*(?:<!doctype html>\s*)?<html(?:\s[^>]*)?>/i.test(v)&&/<\/html>\s*$/i.test(v);}
async function api(path,body){
  const token=$("token").value.trim();if(!token)throw new Error("Enter the founder pilot token first.");
  const res=await fetch("/api/"+path,{method:"POST",headers:{"Content-Type":"application/json","Authorization":"Bearer "+token},body:JSON.stringify(body)});
  const data=await res.json();if(!res.ok)throw new Error(data.error||"Request failed");return data;
}
async function generate(refine){
  if(busy)return;const prompt=$("prompt").value.trim();if(!prompt)return status("Describe your idea or the changes you want.");
  setBusy(true);status("Generating your website…");
  try{const data=await api("generate",{prompt,...(refine?{html}:{})});html=data.html;render();status("Website generated. Review before publishing.");}catch(e){status(e.message);}finally{setBusy(false);}
}
$("generate").onclick=()=>generate(false);$("refine").onclick=()=>generate(true);
$("sample").onclick=()=>{html=SAMPLE;render();status("Sample loaded.");};
$("code").oninput=()=>{html=$("code").value;$("preview").srcdoc=policy+html;};
$("import").onchange=async()=>{const file=$("import").files[0];if(!file)return;if(file.size>160000){status("HTML file exceeds the pilot limit.");return;}try{const value=await file.text();if(!complete(value))throw new Error("Choose a complete standalone HTML document.");html=value;render();status("HTML imported.");}catch(e){status(e.message);}finally{$("import").value="";}};
$("download").onclick=()=>{const a=document.createElement("a");a.href=URL.createObjectURL(new Blob([html],{type:"text/html"}));a.download="liveward-website.html";a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);};
$("publish").onclick=async()=>{if(busy)return;if(!complete(html))return status("Complete the HTML document first.");if(!confirm("Publish this website to a public URL? Anyone with the link can view it."))return;setBusy(true);status("Publishing…");try{const result=await api("publish",{html,title:$("title").value});publishedId=result.id;const a=document.createElement("a");a.href=result.url;a.target="_blank";a.rel="noopener noreferrer";a.textContent=result.url;const remove=document.createElement("button");remove.textContent="Unpublish this release";remove.onclick=async()=>{if(!confirm("Remove this public website?"))return;remove.disabled=true;try{await api("unpublish",{id:result.id});$("published").replaceChildren();status("Release unpublished.");}catch(e){status(e.message);remove.disabled=false;}};$("published").replaceChildren(a,remove);status("Published. Open the link to verify.");}catch(e){status(e.message);}finally{setBusy(false);}};
function tab(code){$("code").hidden=!code;$("preview").hidden=code;$("showCode").setAttribute("aria-pressed",String(code));$("showPreview").setAttribute("aria-pressed",String(!code));}
$("showCode").onclick=()=>tab(true);$("showPreview").onclick=()=>tab(false);
function mobile(on){$("preview").classList.toggle("mobile",on);$("mobile").setAttribute("aria-pressed",String(on));$("desktop").setAttribute("aria-pressed",String(!on));}
$("mobile").onclick=()=>mobile(true);$("desktop").onclick=()=>mobile(false);
render();fetch("/api/health").then(r=>r.json()).then(r=>{$("health").textContent=r.configured?"Pilot service ready":"Cloud setup required";}).catch(()=>{$("health").textContent="Cloud service unavailable";});
