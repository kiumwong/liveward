import assert from "node:assert/strict";
import {readFile,mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {Miniflare} from "miniflare";
import {dependencyFence,closePublicAccountResult,closeWorkspacePublicAccountResult} from "../../src/auth/public-account-closure.mjs";
import {createClosureRestoreLedger} from "../../src/auth/closure-restore-ledger.mjs";
import {createD1WorkspaceStore} from "../../src/workspace/d1.mjs";
import {createRevisionStore} from "../../src/workspace/revisions.mjs";
import {digestToken} from "../../src/auth/session.mjs";
import {reserveFreeOperation,claimFreeDispatch,settleFreeDispatch} from "../../src/free-usage-reservation.mjs";
import {readFreeQuota} from "../../src/free-quota-projection.mjs";
const includeOfflineCheckpoints=process.argv.includes("--with-offline-checkpoints");
const statements=JSON.parse(await readFile(new URL("./statements.json",import.meta.url)));
const root=await mkdtemp(join(tmpdir(),"lw-prod-migration-"));
const mf=new Miniflare({resourcePersistencePath:join(root,"data"),unsafeDevRegistryPath:join(root,"registry"),
 workers:[{config:{name:"local-migration",compatibilityDate:"2026-03-24",env:{DB:{type:"d1",id:"migration-db"},LEDGER:{type:"d1",id:"migration-independent-ledger"}},manifest:{mainModule:"entry.mjs",modules:{"entry.mjs":{type:"esm",contents:"export default { fetch(){return new Response('local only')} }"}}}}}]});
try {
 const bindings=await mf.getBindings(),db=bindings.DB,ledgerDb=bindings.LEDGER;
 for(const [path,sql] of Object.entries(statements).filter(([p])=>p.startsWith("migrations/")&&(includeOfflineCheckpoints||!p.includes("0006_")))) {
   await db.batch(sql.map(s=>db.prepare(s)));
 }
 const sourceId=crypto.randomUUID();
 const owner=crypto.randomUUID(), digest=await digestToken("a".repeat(42)+"A"), state="synthetic-flow", ms=Date.now(), day=new Date(ms).toISOString().slice(0,10);
 await db.batch([
  db.prepare("INSERT INTO auth_accounts VALUES(?,?,?,1)").bind(owner,"https://accounts.google.com","synthetic-sub"),
  db.prepare("INSERT INTO auth_account_sessions VALUES(?,?,?,0)").bind(digest,owner,ms+600000),
  db.prepare("INSERT INTO public_oauth_challenges(intent,browser_digest,issued_at,expires_at) VALUES(?,?,?,?)").bind("synthetic-intent","synthetic-browser",ms,ms+60000),
  db.prepare("INSERT INTO public_oauth_flows VALUES(?,?,?,?,?,?,?,?,2)").bind(state,"synthetic-intent","synthetic-token","synthetic-browser","","",ms,ms+60000),
  db.prepare("INSERT INTO public_oauth_session_links VALUES(?,?)").bind(state,digest),
  db.prepare("INSERT INTO generation_quota VALUES(?,?),(?,?)").bind(day,2,"!neurons:"+day,200),
  db.prepare("INSERT INTO deployment_identity VALUES(1,?,1)").bind(sourceId)
 ]);
 const existing=async()=>Object.fromEntries(await Promise.all(["auth_accounts","auth_account_sessions","public_oauth_flows","public_oauth_session_links","generation_quota","deployment_identity"].map(async name=>[name,(await db.prepare("SELECT * FROM "+name+" ORDER BY 1").all()).results])));
 const before=await existing();
 const closureAllowed=async()=> (await db.prepare("SELECT 1 AS allowed WHERE 1=1 "+dependencyFence).all()).results.length===1;
 const baselineClosure = await closureAllowed();
 const ownerColumns=await db.prepare("SELECT t.name AS table_name,c.name AS column_name FROM sqlite_schema t JOIN pragma_table_info(t.name) c WHERE t.type='table' AND lower(c.name) IN ('owner','account_id','owner_id') AND substr(t.name,1,4)<>'_cf_' AND substr(t.name,1,7)<>'sqlite_'").all();
 assert.equal(ownerColumns.results.some(row=>row.table_name==="generation_jobs" && row.column_name==="owner_id"),includeOfflineCheckpoints);
 assert.equal(baselineClosure,!includeOfflineCheckpoints);
 console.log(includeOfflineCheckpoints?"BLOCKER offline 0006 trips legacy closure dependency fence (not present in production table metadata)":"PASS baseline without offline checkpoint schema retains legacy closure eligibility");
 const proposed=Object.entries(statements).filter(([p])=>p.includes("migration-draft"));
 for(const [path,sql] of proposed) await db.batch(sql.map(s=>db.prepare(s)));
 assert.deepEqual(await existing(),before);
 assert.equal(await closureAllowed(),false);
 console.log("PASS additive workspace and ledger draft applied to real local D1 baseline; prior account/session/flow/shared counters/deployment rows byte-equivalent");
 console.log("BLOCKER integrated workspace+ledger also trips legacy closure/erasure fence; no remote migration until reviewed lifecycle replaces it");
 const store=createD1WorkspaceStore(db,{expectedAccountId:owner});
 const created=await store.create({sessionDigest:digest,now:ms,operationId:crypto.randomUUID(),title:"Synthetic website",brief:"Local fixture"});
 console.log("local create result", created.status);
 assert.equal(created.status,"ok");
 const projectId=created.project.id, html="<html><body>Exact synthetic private migration draft</body></html>";
 const revisions=createRevisionStore(db,{expectedAccountId:owner});
 const ctx={sessionDigest:digest,now:Date.now(),projectId};
 const saved=await revisions.apply({...ctx,operationId:crypto.randomUUID(),baseRevisionId:null,draftVersion:0,revision:{id:"draft",documentContractVersion:1,html}});
 assert.equal(saved.status,"ok");
 const reopened=await store.readCurrent({...ctx,now:Date.now()});
 assert.equal(reopened.project.revision.html,html);
 assert.equal(reopened.project.revisionId,saved.revisionId);
 const oldQuota=await readFreeQuota(db,{sessionDigest:digest,accountId:owner});
 assert.equal(oldQuota.sharedAttemptsRemaining,23);
 const ledger={sessionDigest:digest,accountId:owner,opKey:crypto.randomUUID(),receipt:crypto.randomUUID(),kind:"generation",fingerprint:"c".repeat(64),units:25,claimKey:crypto.randomUUID()};
 assert.equal((await reserveFreeOperation(db,ledger)).status,"reserved");
 assert.equal((await claimFreeDispatch(db,ledger)).status,"claimed");
 assert.equal((await settleFreeDispatch(db,ledger,"finished")).status,"settled");
 const afterQuota=await readFreeQuota(db,{sessionDigest:digest,accountId:owner});
 assert.equal(afterQuota.sharedAttemptsRemaining,22);
 assert.equal(afterQuota.generateRemaining,1);
 assert.equal((await reserveFreeOperation(db,ledger)).status,"original");
 assert.deepEqual(await db.prepare("SELECT day,count FROM generation_quota ORDER BY day").all().then(r=>r.results),
 [{day:"!neurons:"+day,count:225},{day,count:3}]);
 assert.equal((await db.prepare("PRAGMA foreign_key_check").all()).results.length,0);
 const schema=(await db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE type IN ('table','index','trigger','view') AND sql IS NOT NULL AND substr(name,1,4)<>'_cf_' AND substr(name,1,7)<>'sqlite_' ORDER BY type,name").all()).results;
 const {writeFile}=await import("node:fs/promises");const manifestPath=new URL(includeOfflineCheckpoints?"./offline-checkpoint-schema-manifest.json":"./local-schema-manifest.json",import.meta.url);
 const priorManifest=JSON.parse(await readFile(manifestPath,"utf8"));
 assert.deepEqual(schema,priorManifest);
 await writeFile(manifestPath,JSON.stringify(schema,null,2)+"\n");
 console.log("PASS canonical private create/Save/exact reopen; original shared counts preserved, one new charge and duplicate replay non-debit; foreign_key_check clean");
 // Separate receipt D1; exact close-only implementation from #218, not a
 // production route. Manifest was captured from the prior disposable migration
 // rehearsal, independently compared above rather than accepted from target.
 const ledgerSql=await readFile(new URL("../../ledger-migrations/0001_closure_ledger.sql",import.meta.url),"utf8");
 const ledgerStatements=ledgerSql.replace(/^--.*$/gm,"").split(";").map(x=>x.trim()).filter(Boolean);
 await ledgerDb.batch(ledgerStatements.map(q=>ledgerDb.prepare(q)));
 await ledgerDb.prepare("INSERT INTO closure_lifecycle_control VALUES(1,?,0)").bind(sourceId).run();
 const receipt=createClosureRestoreLedger({source:db,ledger:ledgerDb,expectedSourceId:sourceId});
 const sec=Math.floor(Date.now()/1000);
 await db.prepare("INSERT INTO public_account_reconfirmation VALUES(?,?,?,?,?,?,?,2)").bind(digest,crypto.randomUUID(),"synthetic-sub","","",sec,sec+300).run();
 const closure={sessionDigest:digest,verifiedSubject:"synthetic-sub",protectedSubject:"fixture-protected",approved:true,confirmed:true};
 const oldShared=(await db.prepare("SELECT * FROM generation_quota ORDER BY day").all()).results;
 assert.equal(await closePublicAccountResult(db,closure,receipt),"not_closed");
 const action=await closeWorkspacePublicAccountResult(db,closure,receipt,priorManifest);
 assert.equal(action,"closed");
 assert.equal((await db.prepare("SELECT active FROM auth_accounts WHERE id=?").bind(owner).first()).active,0);
 assert.equal((await db.prepare("SELECT revoked FROM auth_account_sessions WHERE digest=?").bind(digest).first()).revoked,1);
 assert.equal((await store.readCurrent({...ctx,now:Date.now()})).status,"session_ended");
 assert.equal((await db.prepare("SELECT id FROM workspace_revisions WHERE owner=?").bind(owner).first()).id,saved.revisionId);
 assert.deepEqual((await db.prepare("SELECT * FROM generation_quota ORDER BY day").all()).results,oldShared);
 assert.ok(await ledgerDb.prepare("SELECT closed_at FROM closure_restore_ledger WHERE account_id=?").bind(owner).first());
 console.log("PASS explicit #218 reviewed-schema close on proposed migration: revoked synthetic access, retained exact draft, independent closure receipt, no shared counter refund; legacy entry remains blocked");
}finally{await mf.dispose();await rm(root,{recursive:true,force:true});}
