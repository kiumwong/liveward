// Local review artifact only; independently assemble the proposed schema in a
// disposable reference database. Does not establish an approved hosted schema.
import assert from "node:assert/strict";
import { readFile, writeFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Miniflare } from "miniflare";
import { workspaceFixtureSchemaDigest } from "../../scripts/lib/workspace-schema-review.mjs";
import { workspaceErasureCandidateSchema } from "../../scripts/lib/workspace-erasure-candidate.mjs";
import { workspaceRestoreCandidateSchema } from "../../scripts/lib/workspace-restore-candidate.mjs";
const root=await mkdtemp(join(tmpdir(),"lw-lifecycle-reference-"));
const mf=new Miniflare({resourcePersistencePath:join(root,"data"),unsafeDevRegistryPath:join(root,"registry"),workers:[{config:{name:"reference-only",compatibilityDate:"2026-03-24",env:{DB:{type:"d1",id:"reference-only-db"}},manifest:{mainModule:"entry.mjs",modules:{"entry.mjs":{type:"esm",contents:"export default { fetch(){return new Response('reference only')} }"}}}}}]});
try{
 const {DB:db}=await mf.getBindings();
 const statements=JSON.parse(await readFile(new URL("./statements.json",import.meta.url)));
 for(const [p,sql] of Object.entries(statements)) if(!p.includes("0006_")) await db.batch(sql.map(s=>db.prepare(s)));
 const schema=async()=>(await db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE type IN ('table','index','trigger','view') AND sql IS NOT NULL AND substr(name,1,4)<>'_cf_' AND substr(name,1,7)<>'sqlite_' ORDER BY type,name").all()).results;
 const closeManifest=await schema();
 assert.deepEqual(closeManifest,JSON.parse(await readFile(new URL("./local-schema-manifest.json",import.meta.url))));
 const closeOnly=workspaceFixtureSchemaDigest(closeManifest);
 await db.batch([...workspaceErasureCandidateSchema,...workspaceRestoreCandidateSchema].map(s=>db.prepare(s)));
 const expanded=await schema(),erasureAndRestore=workspaceFixtureSchemaDigest(expanded);
 assert.ok(closeOnly && erasureAndRestore && closeOnly!==erasureAndRestore);
 await writeFile(new URL("./expanded-lifecycle-schema-manifest.json",import.meta.url),JSON.stringify(expanded,null,2)+"\n");
 const lock={format:"liveward-workspace-fixture-ddl-v1",scope:"synthetic-workerd-only",closeOnly,erasureAndRestore};
 await writeFile(new URL("./production-baseline-lifecycle-lock.json",import.meta.url),JSON.stringify(lock,null,2)+"\n");
 console.log("PASS separately constructed local reference:",closeManifest.length,expanded.length,lock);
}finally{await mf.dispose();await rm(root,{recursive:true,force:true});}
