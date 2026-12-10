// Only served in explicit controlled test mode; no public onboarding or local storage.
export function authTestPage(nonce) {
  return (
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Liveward | Google sign-in test</title><style>body{font:16px system-ui;background:#f5f5f5;color:#171717;margin:0;padding:24px}main{max-width:440px;margin:10vh auto;background:white;padding:32px;border:1px solid #ddd;border-radius:16px}h1{font-size:26px}p{line-height:1.5}label,input,button{display:block;width:100%;box-sizing:border-box;margin:12px 0}input,button{padding:12px;border-radius:8px;border:1px solid #aaa;font:inherit}button{background:#171717;color:white;cursor:pointer}button:disabled{opacity:.6}#cancel{background:white;color:#171717}</style></head><body><main><p>Liveward · controlled authentication test</p><h1>Sign in with Google</h1><p>This test only verifies account and session security. It does not enable generation or publishing.</p><p id="status" role="status" aria-live="polite">Checking session…</p><form id="signin"><label for="access">Existing pilot access token</label><input id="access" type="password" autocomplete="off" required><button id="start" disabled>Continue with Google</button></form><button id="cancel" type="button" disabled>Sign out</button><button id="cancelFlow" type="button" disabled>Cancel sign-in attempt</button><button id="retry" type="button" disabled>Check session again</button></main><script nonce="' +
    nonce +
    '">' +
    [
      "const status=document.getElementById('status');",
      "const form=document.getElementById('signin');",
      "const input=document.getElementById('access');",
      "const start=document.getElementById('start');",
      "const cancel=document.getElementById('cancel');",
      "const cancelFlow=document.getElementById('cancelFlow');",
      "const retry=document.getElementById('retry');",
      "const controls=[start,cancel,cancelFlow,retry];",
      "const setBusy=v=>controls.forEach(b=>b.disabled=v);",
      "const headers={'Content-Type':'application/json','X-Liveward-Mutation':'1'};",
      "async function refresh(){setBusy(true);try{const r=await fetch('/api/auth/session',{cache:'no-store'});if(!r.ok)throw Error();const d=await r.json();const signed=d.status==='authenticated';const failed=location.hash==='#signin-failed';status.textContent=failed?'Sign-in did not complete. Cancel the attempt to retry without signing out.':signed?'Signed in successfully.':'Not signed in.';form.hidden=signed;}catch{status.textContent='Session unavailable. Check session again.';form.hidden=true;}finally{setBusy(false);}}",
      "form.addEventListener('submit',async e=>{e.preventDefault();setBusy(true);const token=input.value;input.value='';try{const r=await fetch('/api/auth/google/start',{method:'POST',headers:{...headers,Authorization:'Bearer '+token},body:'{}'});if(!r.ok)throw Error();const d=await r.json();const u=new URL(d.authorizationUrl);if(u.origin!=='https://accounts.google.com'||u.pathname!=='/o/oauth2/v2/auth')throw Error();location.assign(u.href);}catch{status.textContent='Could not start sign-in. Cancel any previous attempt and retry.';setBusy(false);}});",
      "cancel.addEventListener('click',async()=>{setBusy(true);input.value='';try{const r=await fetch('/api/auth/logout',{method:'POST',headers,body:'{}'});if(!r.ok)throw Error();history.replaceState(null,'','/auth/test');await refresh();}catch{status.textContent='Sign-out could not be confirmed. Retry.';}finally{setBusy(false);}});",
      "cancelFlow.addEventListener('click',async()=>{setBusy(true);try{const r=await fetch('/api/auth/google/cancel',{method:'POST',headers,body:'{}'});if(!r.ok)throw Error();history.replaceState(null,'','/auth/test');await refresh();}catch{status.textContent='Cancellation could not be confirmed. Retry.';}finally{setBusy(false);}});",
      "retry.addEventListener('click',refresh);",
      "refresh();",
    ].join("\n") +
    "</script></body></html>"
  );
}
