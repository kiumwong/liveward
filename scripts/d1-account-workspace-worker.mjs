// Actual Worker fetch dispatch, local canonical D1 fixture and mock provider.
// This cannot mount production, apply migrations or exercise the real Studio.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
const createHashForFixture = (text) => createHash("sha256").update(text).digest("hex");
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { pathToFileURL } from "node:url";
import { stageWorkspaceBrowserAssets } from "./stage-workspace-browser.mjs";
import { Miniflare } from "miniflare";
import {
  reserveFreeOperation,
  claimFreeDispatch,
  settleFreeDispatch,
} from "../src/free-usage-reservation.mjs";
import { digestToken } from "../src/auth/session.mjs";
import {
  createAccountEditorSnapshot,
  createAccountGenerationClient,
  createBoundEditorGenerationClient,
} from "../public/account-generation-client.mjs";
import { createAccountQuotaClient } from "../public/account-quota-client.mjs";
import { loadWorkspaceMountFlag } from "../public/studio-config-client.mjs";
import { createD1WorkspaceStore } from "../src/workspace/d1.mjs";
import { createRevisionStore } from "../src/workspace/revisions.mjs";
import { createStudioSaveClient } from "../src/workspace/studio-save-client.mjs";
import { createStudioBindingReader } from "../src/workspace/studio-binding-reader.mjs";
import { createStudioBindingController } from "../src/workspace/studio-binding-controller.mjs";
import { createCanonicalAdapter } from "../public/canonical-adapter.mjs";
import { workspaceSchema } from "../tests/fixtures/workspace-d1-schema.mjs";
import { projectMetadataSchema } from "../tests/fixtures/project-metadata-schema.mjs";
import { rollingAutosaveSchema } from "../tests/fixtures/rolling-autosave-schema.mjs";
import {
  productionSchemaDigest,
  productionSchemaQuery,
} from "../src/workspace/schema-attestation.mjs";
import { sectionRevisionSchema } from "../tests/fixtures/section-revisions-schema.mjs";
import {
  workspaceErasureCandidateSchema,
  workspaceErasureAuthoritySchema,
} from "./lib/workspace-erasure-candidate.mjs";
import { workspaceRestoreCandidateSchema } from "./lib/workspace-restore-candidate.mjs";
import { workspaceClosureLedgerSchema } from "./lib/workspace-closure-ledger.mjs";
const schemaProof = JSON.parse(
  await readFile(new URL("../tests/fixtures/workspace-production-schema.json", import.meta.url)),
);
const sourceId = "a1234567-1234-4234-8234-a123456789ab";
const incarnation = "b1234567-1234-4234-8234-a123456789ab";
const protectedId = "c1234567-1234-4234-8234-a123456789ab";

const origin = "https://studio.example.invalid";
const html =
  "<html><head><title>Private draft</title></head><body><h1>Private draft</h1></body></html>";
// A real generated page is JSON-escaped on the wire (newlines, quotes, backslashes, unicode).
// The ordinary fixture page has none of that, which hid a client decode bug. Prompts that
// carry the marker below get this page back from the mock provider.
const ESCAPE_FIXTURE_MARKER = "ESCAPE-FIXTURE";
// #69: the mock provider's section reply, used only with --sections-only.
const SECTION_FIXTURE = {
  sections: [
    {
      id: "hero",
      kind: "hero",
      fields: {
        title: "Corner Cafe",
        body: "Fresh coffee and pastries",
        ctaLabel: "Visit",
        ctaTarget: "contact",
      },
      photo: "SECTION_HERO_PHOTO",
    },
    {
      id: "menu",
      kind: "menu",
      fields: { title: "Menu", body: "Espresso and croissants" },
      photo: "espresso-pouring-into-a-cup",
    },
    { id: "contact", kind: "contact", fields: { title: "Find us", body: "Come say hello" } },
  ],
};
// The photo files the section fixture's photos can use (every variant of the
// coffee photos), served by the mock ASSETS binding with --sections-only.
const { PHOTO_ASSETS: sectionPhotoCatalog } = await import("../src/section-render.mjs");
const { photoName: sectionPhotoName } = await import("../src/curated-preresolve.mjs");
const coffeePhotos = sectionPhotoCatalog.filter((a) => a.industry === "coffee");
SECTION_FIXTURE.sections[0].photo = sectionPhotoName(coffeePhotos[0]);
const SECTION_PHOTO_FILES = {};
for (const asset of coffeePhotos)
  for (const v of asset.variants)
    SECTION_PHOTO_FILES["/" + v.path] = (
      await readFile(new URL("../public/" + v.path, import.meta.url))
    ).toString("base64");
const escapedHtml =
  '<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>Rise &amp; Crumb</title>\n<style>\nbody { font-family: "Inter", sans-serif; }\n.a::after { content: "\\201C"; }\n</style>\n</head>\n<body>\n<h1>Rise &amp; Crumb — café 🍞</h1>\n<p>Path C:\\bakery\\menu, tab\there, "quoted" and \'single\'</p>\n"}</script>\n' +
  "<p>Fresh bread every morning</p>\n".repeat(120) +
  "</body>\n</html>";
const moduleGraph = {};
async function addModule(path) {
  if (moduleGraph[path]) return;
  const source = await readFile(new URL("../" + path, import.meta.url), "utf8");
  moduleGraph[path] = { type: "esm", contents: source };
  for (const match of source.matchAll(/(?:from\s*|import\s*)["'](\.[^"']+)["']/g))
    await addModule(posix.normalize(posix.join(posix.dirname(path), match[1])));
}
await addModule("src/worker.mjs");
await addModule("src/free-route-ledger.mjs");
await addModule("src/free-quota-projection.mjs");
const schemaSql = await readFile(
  new URL("../tests/fixtures/canonical-free-account-usage.sql", import.meta.url),
  "utf8",
);
function splitSql(schemaSql) {
  const result = [];
  let pending = "",
    trigger = false;
  for (const raw of schemaSql.split("\n")) {
    const sql = raw.replace(/--.*$/, "");
    if (!sql.trim()) continue;
    pending += sql + "\n";
    if (/^\s*CREATE TRIGGER/i.test(sql)) trigger = true;
    if (trigger ? /^\s*END;\s*$/i.test(sql) : /;\s*$/.test(sql)) {
      result.push(pending.trim());
      pending = "";
      trigger = false;
    }
  }
  assert.equal(pending, "");
  return result;
}
const canonicalSchema = splitSql(schemaSql);
const metadataNative = process.argv.includes("--metadata-native");
const metadataPins = {
  base: "702a716ba048592f467576965dcd02ee80f5dd491941400f26239935008573e2",
  publishing: "9e930f0a9902a841416f3259bab3c9e52693f598baaf880b0042646bfbb5e863",
  rolling: "7ab4462d4fbca76ae680c8b9133f0b11f92f47e250f479ae5f4b62eb45fd508e",
  rollingPublishing: "ed4fd9053980fb12037dec42a3252902a789103bfb4136f854937b061b33a646",
};
const rollingNative = process.argv.includes("--rolling-native");
const rollingProduction = rollingNative || process.argv.includes("--rolling-production");
const rollingPins = {
  publishingSchemaSha256: "b3d265e15337449905f4b3a171f9b93efceb4b10a5821a90f945986d0b142afe",
  rollingSchemaSha256: "61b5485be4bceea9bec929660354d7e7b929d0b25f55f7985ab74b2cafcfb234",
  rollingPublishingSchemaSha256: "2c221ac6d22df6715844e3576c2c3bf6ecace55cb6578ca6fbbef81b8ebf67e0",
};
const root = await mkdtemp(join(tmpdir(), "lw-account-worker-"));
const productionStage = join(root, "production-browser");
await stageWorkspaceBrowserAssets({ mode: "production", outputDir: productionStage });
const releaseManifest = await readFile(join(productionStage, "manifest.json"), "utf8");
const stageManifest = JSON.parse(releaseManifest);
const stagedAssetMap = Object.fromEntries(
  await Promise.all(
    Object.keys(stageManifest.files).map(async (name) => [
      name,
      await readFile(join(productionStage, name), "utf8"),
    ]),
  ),
);

const mf = new Miniflare({
  resourcePersistencePath: join(root, "data"),
  unsafeDevRegistryPath: join(root, "registry"),
  workers: [
    {
      config: {
        name: "lw-account-worker",
        compatibilityDate: "2026-03-24",
        env: {
          DB: { type: "d1", id: "lw-account-worker" },
          WORKSPACE_CLOSURE_LEDGER: { type: "d1", id: "lw-independent-fixture-ledger" },
          WORKSPACE_MOUNT_ENABLED: { type: "json", value: "true" },
          // The landing route exists only behind the activation flag, so it is exercised by its own
          // run (--landing-only); every other run keeps the flag off, as on production.
          R92_FE1_ENABLED: {
            type: "json",
            value: process.argv.includes("--landing-only") ? "true" : "false",
          },
          // Inspiration in Create (#229) follows the same rule: on only in the landing run.
          WORKSPACE_INSPIRATION: {
            type: "json",
            value: process.argv.includes("--landing-only") ? "on" : "off",
          },
          // Photos as inspiration (#176): on only in the inspiration run.
          WORKSPACE_PHOTO_INSPIRATION: {
            type: "json",
            value: process.argv.includes("--inspiration-only") ? "on" : "off",
          },
          GOOGLE_AUTH_MODE: { type: "json", value: "public" },
          PUBLIC_GOOGLE_AUTH_ENABLED: { type: "json", value: "true" },
          STUDIO_ORIGIN: { type: "json", value: origin },
          PILOT_TOKEN: { type: "json", value: "fixture-pilot-bearer-not-a-real-secret" },
        },
        manifest: {
          mainModule: "entry.mjs",
          modules: {
            ...moduleGraph,
            "entry.mjs": {
              type: "esm",
              contents: `
import worker,{createAccountWorkspaceCandidateWorker} from "./src/worker.mjs";
import {makeFreeLedgerForRequest} from "./src/free-route-ledger.mjs";
import {readFreeQuota} from "./src/free-quota-projection.mjs";
import {productionWorkspaceRoute} from "./src/workspace-production-router.mjs";
import {WORKSPACE_MANIFEST_PATH} from "./src/workspace-production-policy.mjs";
let mockCalls = 0;
let holdMockProvider = false;
let mockFailure = "none";
let lastProviderInput = "";
let blockedSiteReads = 0;
// Synthetic public web for #229. Every outbound request of this Worker ends here, so no
// real address is ever contacted; anything unexpected throws.
globalThis.fetch = async (input) => {
  const url = new URL(typeof input === "string" ? input : input.url);
  if (["cloudflare-dns.com","dns.google"].includes(url.hostname))
    return Response.json({Status:0,Answer:url.searchParams.get("type")==="A"?[{type:1,data:"93.184.216.34"}]:[]});
  const page = (body) => new Response("<!doctype html><html><head><style>.g{display:grid;color:#aabbcc}</style></head><body>"+body+"</body></html>",{headers:{"Content-Type":"text/html"}});
  if (url.hostname === "ready.example.com") return page("<header></header><main><h1>Ready</h1></main>");
  if (url.hostname === "large.example.com") return page("<main><h1>Large</h1><section></section></main>"+"<p>word</p>".repeat(230000));
  // Refuses the first read of each run, then answers: the retry case.
  if (url.hostname === "flaky.example.com") return blockedSiteReads++ % 2 === 0 ? new Response("",{status:403}) : page("<main><h1>Flaky</h1></main>");
  if (url.hostname === "blocked.example.com") return new Response("",{status:403});
  throw Error("Unexpected outbound request in fixture");
};
// Local fixture instrumentation only. No query text, inputs or customer rows logged.
function fixtureMeter(){
 const counts={source:{queries:0,reads:0,writes:0,missing:0},receipt:{queries:0,reads:0,writes:0,missing:0}};
 const stmts=new WeakMap();
 function record(result,role){
   const c=counts[role];c.queries++;
   const m=result?.meta;
   if(!Number.isSafeInteger(m?.rows_read)||!Number.isSafeInteger(m?.rows_written)){c.missing++;return result;}
   c.reads+=m.rows_read;c.writes+=m.rows_written;return result;
 }
 function wrapStmt(original,role){
   const port={
     bind(...values){return wrapStmt(original.bind(...values),role)},
     async all(){return record(await original.all(),role)},
     async run(){return record(await original.run(),role)},
     async first(column){
       // Instrumented equivalent for local measurement; underlying D1 all()
       // returns meta which the native first() does not expose.
       const result=record(await original.all(),role);
       const row=result.results?.[0];
       return row?(column===undefined?row:row[column]):null;
     }
   };
   stmts.set(port,original);return port;
 }
 function wrap(db,role){
   return {
     prepare(sql){return wrapStmt(db.prepare(sql),role)},
     async batch(batch){const res=await db.batch(batch.map(x=>stmts.get(x)));return res.map(r=>record(r,role))},
     withSession(constraint){return wrap(db.withSession(constraint),role)}
   };
 }
 return {counts,wrap};
}
const googleCalls=[];
const ordinaryFetch=globalThis.fetch;
globalThis.fetch=async(url,init)=>{
  if(typeof url!=="string"||new URL(url).hostname!=="generativelanguage.googleapis.com")return ordinaryFetch(url,init);
  if(!init.body)return new Response("");
  const body=JSON.parse(init.body);
  const gemma=/models\\/(.+):generateContent$/.exec(new URL(url).pathname)?.[1];
  googleCalls.push({model:body.model??body.agent??gemma,messages:JSON.stringify(body.messages??body.input??body.contents)});
  if(mockFailure==="throw")return new Response("overloaded",{status:503});
  const content=JSON.stringify(${JSON.stringify(SECTION_FIXTURE)});
  if(gemma)return Response.json({candidates:[{finishReason:"STOP",content:{parts:[{text:content}]}}]});
  if(body.agent)return Response.json({id:"run-1",status:"completed",steps:[{type:"model_output",content:[{type:"text",text:content}]}]});
  return Response.json({choices:[{finish_reason:"stop",message:{content}}],usage:{prompt_tokens:100,completion_tokens:100}});
};
const candidate=createAccountWorkspaceCandidateWorker({
  mode:"test",studioOrigin:${JSON.stringify(origin)},key:new Uint8Array(32).fill(9),
  ledgerForRequest:makeFreeLedgerForRequest,
  readQuota:readFreeQuota,
  provider:{async run(){mockCalls++;const deadline=Date.now()+3000;while(holdMockProvider && Date.now()<deadline) await new Promise(resolve=>setTimeout(resolve,15));if(holdMockProvider) throw Error('Fixture hold expired');if(mockFailure==="throw") throw Error('Synthetic uncertain provider result');if(mockFailure==="invalid") return {choices:[{finish_reason:"stop",message:{content:"not an HTML document"}}],usage:{prompt_tokens:100,completion_tokens:100}};return {choices:[{finish_reason:"stop",message:{content:${JSON.stringify(html)}}}],usage:{prompt_tokens:100,completion_tokens:100}}}}
});
export default {async fetch(req,env,ctx){
  if(req.headers.get("X-Fixture-Rollback")==="1")
    return worker.fetch(req,{...env,WORKSPACE_MOUNT_ENABLED:"false",WORKSPACE_LEGACY_INGRESS_DISABLED:"true",AI:{run(){mockCalls++;throw Error("Unexpected rollback inference");}}});
  if(req.headers.get("X-Fixture-Production")==="1"){
    const manifest=${JSON.stringify(releaseManifest)};
    const bytes=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(manifest));
    const manifestSha256=[...new Uint8Array(bytes)].map(b=>b.toString(16).padStart(2,"0")).join("");
    const measure=fixtureMeter();
    const sectionsOn=req.headers.get("X-Fixture-Sections")==="on";
    // Only this local fixture can switch Gemini on; Google itself is the stub below.
    const geminiMode=req.headers.get("X-Fixture-Gemini");
    if(geminiMode)req=new Request(req,{cf:{country:"US"}});
    const rollingOn=${JSON.stringify(rollingProduction)}&&req.headers.get("X-Fixture-Rolling")==="on";

    const metadataOn=${JSON.stringify(metadataNative)}&&req.headers.get("X-Fixture-Metadata")==="on";
    const productionEnv={...env,...(metadataOn?{WORKSPACE_PROJECT_METADATA:"on"}:{}),...(rollingOn?{WORKSPACE_ROLLING_AUTOSAVE:"on"}:{}),...(sectionsOn?{WORKSPACE_SECTION_EDITING:"on",ASSETS_PHOTOS_ENABLED:"true"}:{}),FOUNDER_ALLOWANCE_ACCOUNT_ID:req.headers.get("X-Fixture-Founder-Account"),DB:measure.wrap(env.DB,"source"),WORKSPACE_CLOSURE_LEDGER:measure.wrap(env.WORKSPACE_CLOSURE_LEDGER,"receipt"),WORKSPACE_RELEASE_READY:"true",WORKSPACE_ACCOUNT_REF_KEY:"0123456789abcdef".repeat(4),
      ASSETS:{fetch:async(request)=>{
        const path=new URL(request.url).pathname;
        if(path===WORKSPACE_MANIFEST_PATH)return new Response(manifest,{headers:{"Content-Type":"application/json"}});
        const photos=sectionsOn?${JSON.stringify(SECTION_PHOTO_FILES)}:{};
        if(Object.hasOwn(photos,path))return new Response(Uint8Array.from(atob(photos[path]),c=>c.charCodeAt(0)),{headers:{"Content-Type":"image/webp"}});
        const assets=${JSON.stringify(stagedAssetMap)};
        const name=path.slice("/workspace-runtime/".length);
        return path.startsWith("/workspace-runtime/")&&Object.hasOwn(assets,name)
          ?new Response(assets[name],{headers:{"Content-Type":"text/javascript"}}):new Response(null,{status:404});
      }},
      ...(geminiMode?{GEMINI_API_KEY:"fixture-gemini-key",GEMINI_IN_CREATE:geminiMode,GEMINI_ADDED_MODELS:"gemma-4-31b-it,gemma-4-26b-a4b-it,antigravity-preview-09-2026"}:{}),
      AI:{run(_id,options){mockCalls++;lastProviderInput=JSON.stringify(options?.messages??"");if(lastProviderInput.includes("image_url"))return {choices:[{finish_reason:"stop",message:{content:'{"colors":["#a1b2c3"],"mood":["cozy"],"layouts":["gallery-masonry"]}'}}],usage:{prompt_tokens:100,completion_tokens:30}};if(sectionsOn&&lastProviderInput.includes("Return only one JSON object"))return {choices:[{finish_reason:"stop",message:{content:JSON.stringify(${JSON.stringify(SECTION_FIXTURE)})}}],usage:{prompt_tokens:100,completion_tokens:100}};return {choices:[{finish_reason:"stop",message:{content:JSON.stringify(options?.messages??"").includes(${JSON.stringify(ESCAPE_FIXTURE_MARKER)})?${JSON.stringify(escapedHtml)}:${JSON.stringify(html)}}}],usage:{prompt_tokens:100,completion_tokens:100}};}}};
    const result=new URL(req.url).pathname==="/api/health" && req.method==="GET"
      ? await worker.fetch(req,{...productionEnv,PILOT_TOKEN:undefined},ctx)
      : await productionWorkspaceRoute(req,productionEnv,{release:{...(${JSON.stringify(rollingProduction || metadataNative)}?${JSON.stringify(rollingPins)}:{}),...(${JSON.stringify(metadataNative)}?{metadataSchemaPins:${JSON.stringify(metadataPins)}}:{}),manifestSha256,assetPath:WORKSPACE_MANIFEST_PATH,schemaSha256:${JSON.stringify(schemaProof.schemaSha256)},receiptSchemaSha256:${JSON.stringify(schemaProof.receiptSchemaSha256)},sourceId:${JSON.stringify(sourceId)},incarnation:${JSON.stringify(incarnation)}}});
    const headers=new Headers(result.headers);
    headers.set("X-Fixture-D1-Meter",JSON.stringify(measure.counts));
    return new Response(result.body,{status:result.status,headers});
  }
  if (req.method === "GET" && new URL(req.url).pathname === "/__fixture/mock-calls")
    return Response.json(mockCalls);
  if (req.method === "GET" && new URL(req.url).pathname === "/__fixture/google-calls")
    return Response.json(googleCalls);
  if (req.method === "GET" && new URL(req.url).pathname === "/__fixture/last-provider-input")
    return Response.json(lastProviderInput);
  if (req.method === "POST" && new URL(req.url).pathname === "/__fixture/hold-provider") {
    holdMockProvider = true;
    return new Response(null,{status:204});
  }
  if (req.method === "POST" && new URL(req.url).pathname === "/__fixture/release-provider") {
    holdMockProvider = false;
    return new Response(null,{status:204});
  }
  if (req.method === "POST" && new URL(req.url).pathname === "/__fixture/provider-failure") {
    const outcome = req.headers.get("X-Fixture-Outcome");
    if (!["none","throw","invalid"].includes(outcome)) return new Response(null,{status:400});
    mockFailure = outcome;
    return new Response(null,{status:204});
  }
  // Only this local fixture can choose the untouched default export.
  return req.headers.get("X-Fixture-Default")==="1"?worker.fetch(req,env,ctx):candidate.fetch(req,env,ctx);
}};
`,
            },
          },
        },
      },
    },
  ],
  cf: false,
});
try {
  // Same actual Worker and exact env: explicit local candidate may advertise
  // the presentation flag, default export remains false and cannot opt in.
  const config = await mf.dispatchFetch(origin + "/api/studio/config");
  assert.equal(config.status, 200);
  assert.equal(config.headers.get("Cache-Control"), "no-store, private");
  assert.deepEqual(await config.json(), { workspaceMountEnabled: true });
  const inert = await mf.dispatchFetch(origin + "/api/studio/config", {
    headers: { "X-Fixture-Default": "1" },
  });
  assert.equal(inert.status, 200);
  assert.deepEqual(await inert.json(), { workspaceMountEnabled: false });
  const spoof = await mf.dispatchFetch(origin + "/api/studio/config?workspaceMountEnabled=true");
  assert.equal(spoof.status, 403);
  assert.deepEqual(await spoof.json(), { workspaceMountEnabled: false });
  console.log(
    "PASS actual Worker config: local opt-in, default inert even with env true, query override refused",
  );
  const fetchFlag = (useDefault) =>
    loadWorkspaceMountFlag({
      fetchFn: (path, init) => {
        assert.equal(path, "/api/studio/config");
        assert.equal(init.credentials, "omit");
        const headers = new Headers(init.headers);
        assert.equal(headers.has("Authorization"), false);
        assert.equal(headers.has("Cookie"), false);
        if (useDefault) headers.set("X-Fixture-Default", "1");
        return mf.dispatchFetch(origin + path, { method: init.method, headers });
      },
    });
  assert.equal(await fetchFlag(false), true);
  assert.equal(await fetchFlag(true), false);
  console.log(
    "PASS standalone Studio config client uses real default/candidate Worker response, no credential or override",
  );
  const db = await mf.getD1Database("DB");
  for (const name of [
    "0001_initial.sql",
    "0002_operation_metrics.sql",
    "0003_reference_metrics.sql",
    "0004_quality_metrics.sql",
    "0005_reference_telemetry.sql",
    "0007_google_auth_test.sql",
    "0012_public_google_oauth.sql",
  ]) {
    const sql = await readFile(new URL("../migrations/" + name, import.meta.url), "utf8");
    await db.batch(splitSql(sql).map((q) => db.prepare(q)));
  }
  await db.batch(
    [
      ...workspaceSchema,
      ...sectionRevisionSchema,
      ...canonicalSchema,
      ...workspaceErasureCandidateSchema,
      ...workspaceRestoreCandidateSchema,
    ].map((sql) => db.prepare(sql)),
  );
  await db.prepare("INSERT INTO deployment_identity VALUES (1,?,1)").bind(sourceId).run();
  await db
    .prepare("INSERT INTO workspace_erasure_authority VALUES (1,?,?,?)")
    .bind(sourceId, incarnation, protectedId)
    .run();
  const closureLedger = await mf.getD1Database("WORKSPACE_CLOSURE_LEDGER");
  await closureLedger.batch(
    [...workspaceClosureLedgerSchema, workspaceErasureAuthoritySchema].map((q) =>
      closureLedger.prepare(q),
    ),
  );
  await closureLedger
    .prepare("INSERT INTO workspace_lifecycle_control VALUES (1,?,0,'workspace_receipt_ledger')")
    .bind(sourceId)
    .run();
  await closureLedger
    .prepare("INSERT INTO workspace_erasure_authority VALUES (1,?,?,?)")
    .bind(sourceId, incarnation, protectedId)
    .run();
  async function seed(n, existingAccountId) {
    const token = Buffer.alloc(32, n).toString("base64url"),
      accountId = existingAccountId ?? crypto.randomUUID(),
      digest = await digestToken(token),
      now = Date.now(),
      state = "fixture-state-" + n;
    await db.batch([
      ...(!existingAccountId
        ? [
            db
              .prepare("INSERT INTO auth_accounts VALUES (?,?,?,1)")
              .bind(accountId, "https://accounts.google.com", "fixture-" + n),
          ]
        : []),
      db
        .prepare("INSERT INTO auth_account_sessions VALUES (?,?,?,0)")
        .bind(digest, accountId, now + 600000),
      db
        .prepare("INSERT INTO public_oauth_flows VALUES (?,?,?,?,?,?,?,?,2)")
        .bind(state, "intent-" + n, "proof-" + n, "browser-" + n, "", "", now, now + 60000),
      db.prepare("INSERT INTO public_oauth_session_links VALUES (?,?)").bind(state, digest),
    ]);
    return { token, accountId, state, digest };
  }
  const A = await seed(1),
    B = await seed(2);
  const request = (identity, path, { method = "GET", ref, body, headers = {} } = {}) => {
    const h = new Headers(headers);
    if (identity) h.set("Cookie", "__Host-liveward_session=" + identity.token);
    if (ref) h.set("X-Liveward-Account-Ref", ref);
    if (method !== "GET") {
      h.set("Origin", origin);
      h.set("Sec-Fetch-Site", "same-origin");
      h.set("Content-Type", "application/json");
      h.set("X-Liveward-Mutation", "1");
    }
    return mf.dispatchFetch(origin + path, {
      method,
      headers: h,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  };
  const bind = async (identity) => {
    const response = await request(identity, "/api/workspace/account-binding");
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("Cache-Control"), "no-store, private");
    const value = await response.json();
    assert.deepEqual(Object.keys(value).sort(), ["accountRef", "expiresAt", "status"]);
    assert.equal(value.status, "authenticated");
    assert.match(value.accountRef, /^w1_[A-Za-z0-9_-]{43}$/);
    assert.ok(Date.parse(value.expiresAt) > Date.now());
    assert.doesNotMatch(JSON.stringify(value), new RegExp(identity.accountId));
    return value.accountRef;
  };
  const aRef = await bind(A),
    bRef = await bind(B);
  assert.notEqual(aRef, bRef);
  // Real D1, synthetic release descriptor/assets/key: production composition
  // capability shares the genuine OAuth and ledger stores; no provider call.
  const productionHeaders = { "X-Fixture-Production": "1" };
  await db.prepare("UPDATE deployment_identity SET restore_ready=0").run();
  const frozenConfig = await request(A, "/api/studio/config", { headers: productionHeaders });
  assert.deepEqual(await frozenConfig.json(), { workspaceMountEnabled: true });
  assert.equal(
    (await request(A, "/api/workspace/quota", { headers: productionHeaders })).status,
    503,
  );
  await db.prepare("UPDATE deployment_identity SET restore_ready=1").run();
  console.log(
    "PASS frozen source does not permit private quota even with public presentation flag",
  );
  await closureLedger.prepare("UPDATE workspace_lifecycle_control SET frozen=1").run();
  assert.deepEqual(
    (await request(A, "/api/workspace/account-binding", { headers: productionHeaders })).status,
    503,
  );
  await closureLedger.prepare("UPDATE workspace_lifecycle_control SET frozen=0").run();
  await db.prepare("CREATE TABLE unreviewed_owner (owner TEXT)").run();
  assert.deepEqual(
    (await request(A, "/api/workspace/account-binding", { headers: productionHeaders })).status,
    503,
  );
  await db.prepare("DROP TABLE unreviewed_owner").run();
  await closureLedger.prepare("DROP TRIGGER workspace_closure_receipt_preserve").run();
  assert.deepEqual(
    (await request(A, "/api/workspace/account-binding", { headers: productionHeaders })).status,
    503,
  );
  await closureLedger
    .prepare(
      schemaProof.receiptRows.find((row) => row.name === "workspace_closure_receipt_preserve").sql,
    )
    .run();

  console.log(
    "PASS exact real D1 schema attestation and independent ledger freeze reject unreviewed source and receipt state",
  );
  const reportMeter = (label, response) => {
    const counts = JSON.parse(response.headers.get("X-Fixture-D1-Meter"));
    for (const r of Object.values(counts)) assert.equal(r.missing, 0, label);
    assert.ok(counts.source.queries + counts.receipt.queries < 50, label);
    console.log("METER", label, JSON.stringify(counts));
  };
  const prodConfig = await request(A, "/api/studio/config", { headers: productionHeaders });
  reportMeter("config", prodConfig);
  const guest = await request(null, "/api/workspace/account-binding", {
    headers: productionHeaders,
  });
  assert.equal(guest.status, 401);
  reportMeter("anonymous-binding", guest);
  const forged = await request({ token: "a".repeat(42) + "A" }, "/api/workspace/account-binding", {
    headers: productionHeaders,
  });
  assert.equal(forged.status, 401);
  reportMeter("forged-binding", forged);
  assert.equal(JSON.parse(forged.headers.get("X-Fixture-D1-Meter")).receipt.queries, 0);

  assert.deepEqual(await prodConfig.json(), { workspaceMountEnabled: true });
  const prodBinding = await request(A, "/api/workspace/account-binding", {
    headers: productionHeaders,
  });
  assert.equal(prodBinding.status, 200);
  reportMeter("binding", prodBinding);
  const prodRef = (await prodBinding.json()).accountRef;
  assert.notEqual(prodRef, aRef);
  const prodQuota = await request(A, "/api/workspace/quota", {
    ref: prodRef,
    headers: productionHeaders,
  });
  assert.equal(prodQuota.status, 200);
  reportMeter("quota", prodQuota);
  assert.equal((await prodQuota.json()).generateRemaining, 2);
  assert.equal(
    (await request(B, "/api/workspace/quota", { ref: prodRef, headers: productionHeaders })).status,
    409,
  );
  console.log(
    "PASS production-composition capability with exact staged release manifest and synthetic key uses real D1 account binding/quota; cross-account refused",
  );
  // Test-only injection of a synthetic private configuration into production composition.
  const founderHeaders = { ...productionHeaders, "X-Fixture-Founder-Account": A.accountId };
  const founderQuota = await request(A, "/api/workspace/quota", {
    ref: prodRef,
    headers: founderHeaders,
  });
  assert.equal(founderQuota.status, 200);
  const founderView = await founderQuota.json();
  assert.equal(founderView.generateCap, null);
  assert.equal(founderView.refineCap, null);
  assert.equal(founderView.generateRemaining, founderView.sharedAttemptsRemaining);
  assert.equal(founderView.refineRemaining, founderView.sharedAttemptsRemaining);
  const otherBinding = await request(B, "/api/workspace/account-binding", {
    headers: founderHeaders,
  });
  assert.equal(otherBinding.status, 200);
  const otherQuota = await request(B, "/api/workspace/quota", {
    ref: (await otherBinding.json()).accountRef,
    headers: founderHeaders,
  });
  assert.equal(otherQuota.status, 200);
  assert.equal((await otherQuota.json()).generateCap, 2);
  assert.equal(
    (await request(B, "/api/workspace/quota", { ref: prodRef, headers: founderHeaders })).status,
    409,
  );
  console.log(
    "PASS production-composed private founder allowance: exact actor only, other account unchanged",
  );
  const quota = (identity, ref, headers = {}) =>
    request(identity, "/api/workspace/quota", { ref, headers });
  assert.equal((await quota(null, aRef)).status, 401);
  assert.equal((await quota(B, aRef)).status, 409);
  assert.equal(
    (await quota(A, aRef, { Authorization: "Bearer fixture-pilot-bearer-not-a-real-secret" }))
      .status,
    403,
  );
  const initialQuota = await quota(A, aRef);
  assert.equal(initialQuota.status, 200);
  const initial = await initialQuota.json();
  assert.deepEqual(
    [
      initial.generateRemaining,
      initial.refineRemaining,
      initial.sharedAttemptsRemaining,
      initial.inFlight,
    ],
    [2, 3, 25, false],
  );
  const draft = async (identity, ref, stream = false, extra = {}, model) => {
    const response = await request(identity, "/api/generate", {
      method: "POST",
      ref,
      body: {
        prompt: "Build private draft",
        ...(stream ? { html } : {}),
        ...(model ? { model } : {}),
      },
      headers: {
        "X-Liveward-Operation": crypto.randomUUID(),
        Accept: stream ? "application/x-ndjson" : "application/json",
        ...extra,
      },
    });
    return response.headers.get("Content-Type")?.startsWith("application/x-ndjson")
      ? JSON.parse((await response.text()).trim())
      : { status: response.status, data: await response.json() };
  };
  assert.equal((await draft(null, aRef)).status, 401);
  assert.equal((await draft(B, aRef, true)).status, 401);
  assert.equal(
    (
      await draft(A, aRef, false, {
        Authorization: "Bearer fixture-pilot-bearer-not-a-real-secret",
      })
    ).status,
    403,
  );
  assert.equal((await draft(A, aRef, false, { "X-Fixture-Default": "1" })).status, 503);
  assert.equal(
    (
      await request(A, "/api/publish", {
        method: "POST",
        ref: aRef,
        body: {},
        headers: { Authorization: "Bearer fixture-pilot-bearer-not-a-real-secret" },
      })
    ).status,
    404,
  );
  assert.equal((await request(A, "/api/projects/not-a-project", { ref: aRef })).status, 404);
  assert.equal(
    (await db.prepare("SELECT COUNT(*) AS count FROM account_operations").first()).count,
    0,
  );
  const operationHeader = (id) => ({ "X-Liveward-Operation": id });
  const firstIds = [crypto.randomUUID(), crypto.randomUUID()];
  const fixtureGate = (action) =>
    mf.dispatchFetch(origin + "/__fixture/" + action + "-provider", { method: "POST" });
  const fixtureCalls = async () =>
    (await mf.dispatchFetch(origin + "/__fixture/mock-calls")).json();
  assert.equal(await fixtureCalls(), 0);
  assert.equal((await fixtureGate("hold")).status, 204);
  const starts = firstIds.map(async (id) => ({
    id,
    response: await draft(A, aRef, false, operationHeader(id)),
  }));
  let firstRace;
  try {
    const refusedFirst = await Promise.race(starts);
    assert.deepEqual(refusedFirst.response, { status: 409, data: { status: "active" } });
    // The losing request can finish while the winning request is still
    // recording its claim; await the mock call rather than assume its order.
    const startDeadline = performance.now() + 1500;
    while ((await fixtureCalls()) === 0 && performance.now() < startDeadline)
      await new Promise((resolve) => setTimeout(resolve, 15));
    assert.equal(await fixtureCalls(), 1);
    const reading = await quota(A, aRef);
    assert.equal(reading.status, 200);
    const inProgress = await reading.json();
    assert.equal(inProgress.inFlight, true);
    assert.equal(inProgress.sharedAttemptsRemaining, initial.sharedAttemptsRemaining - 1);
  } finally {
    await fixtureGate("release");
    firstRace = await Promise.all(starts);
  }
  const winners = firstRace.filter(({ response }) => response.status === 200);
  assert.equal(winners.length, 1);
  assert.equal(await fixtureCalls(), 1);
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM account_operations").first()).n, 1);
  const { id: generateId, response: generated } = winners[0];
  const refineId = crypto.randomUUID();
  assert.match(generated.data.html, /Private draft/);
  console.log("PASS two simultaneous first starts reserve and dispatch only once");
  const streamed = await draft(A, aRef, true, operationHeader(refineId));
  assert.equal(streamed.status, 200);
  assert.equal(streamed.data.html, generated.data.html);
  const replaySnapshot = async () => ({
    operations: (
      await db.prepare("SELECT * FROM account_operations ORDER BY account_id,op_key").all()
    ).results,
    shared: (await db.prepare("SELECT day,count FROM generation_quota ORDER BY day").all()).results,
    calls: await (await mf.dispatchFetch(origin + "/__fixture/mock-calls")).json(),
  });
  const original = await replaySnapshot();
  assert.equal(original.calls, 2);
  for (const [stream, id, status] of [
    [false, generateId, "replay"],
    [true, refineId, "replay"],
    [true, generateId, "conflict"],
    [false, refineId, "conflict"],
  ]) {
    const response = await draft(A, aRef, stream, operationHeader(id));
    assert.equal(response.status, 409);
    assert.deepEqual(response.data, { status });
  }
  assert.deepEqual(await replaySnapshot(), original);
  console.log(
    "PASS mounted Worker refuses duplicate and cross-kind operation IDs without redispatch or debit",
  );
  const counts = (
    await db
      .prepare("SELECT account_id AS owner,kind,state,units FROM account_operations ORDER BY kind")
      .all()
  ).results;
  assert.deepEqual(
    counts.map(({ owner, kind, state }) => ({ owner, kind, state })),
    [
      { owner: A.accountId, kind: "generation", state: "finished" },
      { owner: A.accountId, kind: "refine", state: "finished" },
    ],
  );
  const shared = (
    await db
      .prepare("SELECT day,count FROM generation_quota WHERE day NOT LIKE '!model:%' ORDER BY day")
      .all()
  ).results;
  assert.deepEqual(
    shared.map((x) => x.count),
    [counts.reduce((sum, row) => sum + row.units, 0), 2],
  );
  const balanceA = await (await quota(A, aRef)).json();
  const balanceB = await (await quota(B, bRef)).json();
  assert.deepEqual(
    [balanceA.generateRemaining, balanceA.refineRemaining, balanceA.sharedAttemptsRemaining],
    [1, 2, 23],
  );
  assert.deepEqual(
    [balanceB.generateRemaining, balanceB.refineRemaining, balanceB.sharedAttemptsRemaining],
    [2, 3, 23],
  );
  assert.equal(
    (await db.prepare("SELECT COUNT(*) AS count FROM account_operations").first()).count,
    2,
  );
  assert(!Object.hasOwn(balanceA, "sessionDigest") && !Object.hasOwn(balanceA, "accountId"));
  // A's two rows survive an incomplete restore; the plausible-looking
  // shared totals are lower. B has no personal history to reveal the gap.
  const replaceShared = (row, value) =>
    db.prepare("UPDATE generation_quota SET count=? WHERE day=?").bind(value, row.day);
  await db.batch(shared.map((row) => replaceShared(row, 1)));
  const frozenUsage = (
    await db.prepare("SELECT * FROM account_operations ORDER BY account_id,op_key").all()
  ).results;
  const frozenShared = (
    await db
      .prepare("SELECT day,count FROM generation_quota WHERE day NOT LIKE '!model:%' ORDER BY day")
      .all()
  ).results;
  const unknownQuota = await quota(B, bRef);
  assert.equal(unknownQuota.status, 503);
  assert.deepEqual(await unknownQuota.json(), { status: "unknown", known: false });
  assert.deepEqual(await draft(B, bRef), { status: 503, data: { status: "unknown" } });
  assert.deepEqual(
    (await db.prepare("SELECT * FROM account_operations ORDER BY account_id,op_key").all()).results,
    frozenUsage,
  );
  assert.deepEqual(
    (
      await db
        .prepare(
          "SELECT day,count FROM generation_quota WHERE day NOT LIKE '!model:%' ORDER BY day",
        )
        .all()
    ).results,
    frozenShared,
  );
  await db.batch(shared.map((row) => replaceShared(row, row.count)));
  assert.equal((await quota(B, bRef)).status, 200);
  console.log(
    "PASS cross-account incomplete restore: display unknown, no admission or shared debit",
  );
  const blocked = async (who, ref, stream, status, data) => {
    const beforeOps = (
      await db.prepare("SELECT * FROM account_operations ORDER BY account_id,op_key").all()
    ).results;
    const beforeShared = (
      await db
        .prepare(
          "SELECT day,count FROM generation_quota WHERE day NOT LIKE '!model:%' ORDER BY day",
        )
        .all()
    ).results;
    const got = await draft(who, ref, stream);
    assert.equal(got.status, status);
    assert.deepEqual(got.data, data);
    assert.deepEqual(
      (await db.prepare("SELECT * FROM account_operations ORDER BY account_id,op_key").all())
        .results,
      beforeOps,
    );
    assert.deepEqual(
      (
        await db
          .prepare(
            "SELECT day,count FROM generation_quota WHERE day NOT LIKE '!model:%' ORDER BY day",
          )
          .all()
      ).results,
      beforeShared,
    );
  };
  assert.equal((await draft(A, aRef, false, {}, "gemma")).status, 200);
  await blocked(A, aRef, false, 429, { status: "limit", reason: "personal_generate" });
  // A's Generate limit must not close the separate whole-site Refine bucket.
  assert.equal((await draft(A, aRef, true, {}, "gemma")).status, 200);
  assert.equal((await draft(A, aRef, true, {}, "gemma")).status, 200);
  await blocked(A, aRef, true, 429, { status: "limit", reason: "personal_refine" });

  const healthy = (
    await db
      .prepare("SELECT day,count FROM generation_quota WHERE day NOT LIKE '!model:%' ORDER BY day")
      .all()
  ).results;
  const day = healthy.find((row) => !row.day.startsWith("!neurons:"));
  const compute = healthy.find((row) => row.day.startsWith("!neurons:"));
  // Corrupt restored values are not a confirmed limit or authorization.
  // Use SQL literals to preserve SQLite's stored type in the fixture.
  for (const row of [day, compute]) {
    for (const literal of ["5.5", "'invalid-counter'", "9007199254740992"]) {
      await db
        .prepare("UPDATE generation_quota SET count=" + literal + " WHERE day=?")
        .bind(row.day)
        .run();
      const unreadable = await quota(B, bRef);
      assert.equal(unreadable.status, 503);
      assert.deepEqual(await unreadable.json(), { status: "unknown", known: false });
      await blocked(B, bRef, false, 503, { status: "unknown" });
      await replaceShared(row, row.count).run();
    }
  }
  console.log("PASS six malformed restored-counter cases: no quota reason, no dispatch, no debit");
  await db.batch([replaceShared(day, 25), replaceShared(compute, Math.max(25, compute.count))]);
  await blocked(B, bRef, false, 429, { status: "limit", reason: "shared_attempts" });
  await db.batch([replaceShared(day, day.count), replaceShared(compute, 9999)]);
  await blocked(B, bRef, false, 429, { status: "limit", reason: "shared_compute" });
  await db.batch(healthy.map((row) => replaceShared(row, row.count)));

  // An earlier unresolved mock attempt stays active across windows and takes
  // priority over personal exhaustion. It exposes no receipt, reset or counts.
  const priorDay = await db.prepare("SELECT date('now','-1 day') AS d").first("d");
  const oldTime = Date.now() - 86400000;
  await db
    .prepare(
      `INSERT INTO account_operations(account_id,op_key,receipt,kind,day,fingerprint,units,plan,state,created_at,updated_at,dispatch_key)
    VALUES (?,?,?,'generation',?, ?,25,'free','unknown',?,?,?)`,
    )
    .bind(
      A.accountId,
      crypto.randomUUID(),
      crypto.randomUUID(),
      priorDay,
      "f".repeat(64),
      oldTime,
      oldTime,
      crypto.randomUUID(),
    )
    .run();
  await blocked(A, aRef, true, 409, { status: "active" });
  await db.batch([replaceShared(day, 1), replaceShared(compute, 1)]);
  await blocked(A, aRef, true, 503, { status: "unknown" });
  await db.batch(healthy.map((row) => replaceShared(row, row.count)));
  console.log(
    "PASS typed Free refusal: personal Generate, personal Refine, shared attempts, shared compute, active, and unknown; no refusal debit",
  );
  const originalCreate = {
    operationId: crypto.randomUUID(),
    title: "Private draft",
    brief: "Fixture",
  };
  const create = await request(A, "/api/projects", {
    method: "POST",
    ref: aRef,
    body: originalCreate,
  });
  assert.equal(create.status, 201);
  const { project } = await create.json();
  // Simulate a lost successful creation response and deliberate same-ID retry.
  const beforeCreateReplay = await (await request(A, "/api/projects", { ref: aRef })).json();
  const beforeCreateMeter = await replaySnapshot();
  const retryCreate = await request(A, "/api/projects", {
    method: "POST",
    ref: aRef,
    body: originalCreate,
  });
  assert.equal(retryCreate.status, 201);
  assert.deepEqual(await retryCreate.json(), { project });
  const wrongCreate = await request(A, "/api/projects", {
    method: "POST",
    ref: aRef,
    body: { ...originalCreate, brief: "Different intent" },
  });
  assert.equal(wrongCreate.status, 409);
  assert.deepEqual(
    await (await request(A, "/api/projects", { ref: aRef })).json(),
    beforeCreateReplay,
  );
  assert.deepEqual(await replaySnapshot(), beforeCreateMeter);
  console.log(
    "PASS real D1 exact original creation replay returns same private project; changed intent refused, no duplicate project/AI call/debit",
  );
  const path = "/api/projects/" + project.id;
  const receiptId = crypto.randomUUID();
  const save = async (baseRevisionId, draftVersion, content, operationId = crypto.randomUUID()) =>
    request(A, path + "/draft", {
      method: "POST",
      ref: aRef,
      body: {
        operationId,
        baseRevisionId,
        draftVersion,
        document: { documentContractVersion: 1, html: content },
      },
    });
  const first = await save(null, 0, generated.data.html, receiptId);
  assert.equal(first.status, 200);
  assert.equal(first.headers.get("Cache-Control"), "no-store, private");
  const rev = await first.json();
  assert.deepEqual(Object.keys(rev).sort(), ["draftVersion", "revisionId"]);
  const receipt = await request(A, path + "/draft/operations/" + receiptId, { ref: aRef });
  assert.equal(receipt.status, 200);
  assert.equal(receipt.headers.get("Cache-Control"), "no-store, private");
  assert.deepEqual(await receipt.json(), { status: "recorded", ...rev });
  console.log(
    "PASS Studio wire contract: verified binding, exact Save and receipt fields, private no-store",
  );
  const read = await request(A, path, { ref: aRef });
  assert.equal(read.status, 200);
  const reopened = (await read.json()).project;
  assert.equal(reopened.revisionId, rev.revisionId);
  assert.equal(reopened.revision.html, generated.data.html);
  const secondDevice = await seed(3, A.accountId);
  const secondDeviceRef = await bind(secondDevice);
  const deviceReadingR1 = await request(secondDevice, path, { ref: secondDeviceRef });
  assert.equal(deviceReadingR1.status, 200);
  const deviceR1 = (await deviceReadingR1.json()).project;
  assert.equal(deviceR1.revisionId, rev.revisionId);
  assert.equal(deviceR1.draftVersion, rev.draftVersion);
  const nextHtml = "<html><body>Edited after reopen</body></html>";
  const lostSaveId = crypto.randomUUID();
  const next = await save(rev.revisionId, rev.draftVersion, nextHtml, lostSaveId);
  assert.equal(next.status, 200);
  // Discard the response after commit. Check status without retrying Save.
  await next.body.cancel();
  const workspaceSnapshot = async () => ({
    pointers: (
      await db
        .prepare("SELECT id,revision_id,draft_version FROM workspace_projects ORDER BY id")
        .all()
    ).results,
    revisions: (await db.prepare("SELECT * FROM workspace_revisions ORDER BY id").all()).results,
    receipts: (
      await db.prepare("SELECT * FROM workspace_draft_operations ORDER BY owner,operation_id").all()
    ).results,
    generation: await replaySnapshot(),
  });
  const beforeStatus = await workspaceSnapshot();
  const receiptUrl = (op) => path + "/draft/operations/" + op;
  const recovered = await request(A, receiptUrl(lostSaveId), { ref: aRef });
  assert.equal(recovered.status, 200);
  const second = await recovered.json();
  assert.equal(second.status, "recorded");
  assert.equal(second.draftVersion, 2);
  const historical = await request(A, receiptUrl(receiptId), { ref: aRef });
  assert.equal(historical.status, 200);
  assert.deepEqual(await historical.json(), { status: "recorded", ...rev });
  const current = await request(A, path, { ref: aRef });
  assert.equal(current.status, 200);
  const currentDraft = (await current.json()).project;
  assert.equal(currentDraft.revisionId, second.revisionId);
  assert.equal(currentDraft.draftVersion, 2);
  assert.equal(currentDraft.revision.html, nextHtml);
  assert.deepEqual(await workspaceSnapshot(), beforeStatus);
  const staleSaveId = crypto.randomUUID();
  const staleSave = await request(secondDevice, path + "/draft", {
    method: "POST",
    ref: secondDeviceRef,
    body: {
      operationId: staleSaveId,
      baseRevisionId: deviceR1.revisionId,
      draftVersion: deviceR1.draftVersion,
      document: { documentContractVersion: 1, html: "<html><body>Stale device edit</body></html>" },
    },
  });
  assert.equal(staleSave.status, 409);
  assert.deepEqual(await staleSave.json(), { error: "conflict" });
  for (const missingId of [staleSaveId, crypto.randomUUID()]) {
    const missing = await request(secondDevice, receiptUrl(missingId), { ref: secondDeviceRef });
    assert.equal(missing.status, 200);
    assert.deepEqual(await missing.json(), { status: "not_recorded" });
  }
  assert.deepEqual(await workspaceSnapshot(), beforeStatus);
  console.log(
    "PASS missing receipts: rejected and never-sent saves remain not_recorded without writes",
  );
  const retainedHtml = "<html><body>My unconfirmed edit</body></html>";
  const pendingRecord = Object.freeze({
    projectId: project.id,
    operationId: crypto.randomUUID(),
    baseRevisionId: second.revisionId,
    draftVersion: second.draftVersion,
    contentHash: Buffer.from(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(retainedHtml)),
    ).toString("hex"),
  });
  let journalMutations = 0;
  const receiptReads = [];
  const returningClient = createStudioSaveClient({
    mode: "test",
    allowTransfer: () => true,
    journal: {
      async read(id) {
        assert.equal(id, project.id);
        return pendingRecord;
      },
      async reserve() {
        journalMutations++;
        return false;
      },
      async clear() {
        journalMutations++;
        return false;
      },
    },
    transport: async (url, init) => {
      assert.equal(init.method, "GET");
      receiptReads.push(url);
      return request(secondDevice, url, { ref: secondDeviceRef });
    },
  });
  assert.deepEqual(await returningClient.check(project.id), { status: "outcome_unconfirmed" });
  assert.deepEqual(
    await returningClient.save({
      projectId: project.id,
      baseRevisionId: second.revisionId,
      draftVersion: second.draftVersion,
      html: retainedHtml,
    }),
    { status: "pending_operation" },
  );
  assert.deepEqual(receiptReads, [receiptUrl(pendingRecord.operationId)]);
  const freshAdapter = createCanonicalAdapter({
    flags: { workspaceMountEnabled: true, canonicalClientEnabled: true },
    captureClient: async () => ({
      client: returningClient,
      contextIsCurrent: () => true,
      close: async () => {},
    }),
  });
  const refreshedCheck = await freshAdapter.check(project.id);
  assert.equal(refreshedCheck.kind, "still_unknown");
  assert.equal(refreshedCheck.unknown, true);
  assert.deepEqual(await freshAdapter.save(project.id, retainedHtml), {
    action: "blocked",
    reason: "unknown_receipt_pending",
    unknown: true,
  });
  assert.deepEqual(receiptReads, [
    receiptUrl(pendingRecord.operationId),
    receiptUrl(pendingRecord.operationId),
  ]);
  await freshAdapter.close();
  assert.equal(journalMutations, 0);
  assert.deepEqual(await workspaceSnapshot(), beforeStatus);
  console.log("PASS canonical client leaves an unconfirmed Save pending after read-only Check");
  // A new device can retain a genuine older receipt while a newer revision is current.
  let olderPending = {
    projectId: project.id,
    operationId: receiptId,
    baseRevisionId: null,
    draftVersion: 0,
    contentHash: Buffer.from(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(generated.data.html)),
    ).toString("hex"),
  };
  const olderReads = [];
  const olderClient = createStudioSaveClient({
    mode: "test",
    journal: {
      async read(projectId) {
        assert.equal(projectId, project.id);
        return olderPending;
      },
      async clear(projectId, operationId) {
        assert.equal(projectId, project.id);
        assert.equal(operationId, receiptId);
        olderPending = null;
        return true;
      },
    },
    transport: async (url, init) => {
      assert.equal(init.method, "GET");
      olderReads.push(url);
      return request(secondDevice, url, { ref: secondDeviceRef });
    },
  });
  const olderAdapter = createCanonicalAdapter({
    flags: { workspaceMountEnabled: true, canonicalClientEnabled: true },
    captureClient: async () => ({
      client: olderClient,
      contextIsCurrent: () => true,
      close: async () => {},
    }),
  });
  const olderResult = await olderAdapter.check(project.id);
  assert.equal(olderResult.kind, "newer_revision");
  assert.equal(olderResult.unknown, false);
  assert.equal(olderResult.revisionId, second.revisionId);
  assert.equal(olderResult.draftVersion, second.draftVersion);
  assert.equal(olderPending, null);
  assert.deepEqual(olderReads, [receiptUrl(receiptId), path]);
  assert.equal((await olderAdapter.save(project.id, retainedHtml)).reason, "reopen_first");
  assert.equal((await olderAdapter.open(project.id)).project.html, nextHtml);
  assert.deepEqual(await workspaceSnapshot(), beforeStatus);
  await olderAdapter.close();
  console.log(
    "PASS older receipt prompts review of newer revision and never unlocks Save before reopen",
  );
  const afterStale = await request(secondDevice, path, { ref: secondDeviceRef });
  assert.equal(afterStale.status, 200);
  assert.deepEqual((await afterStale.json()).project, currentDraft);
  assert.deepEqual(await workspaceSnapshot(), beforeStatus);
  console.log("PASS distinct sessions: stale device save did not overwrite the confirmed revision");
  const bindingReaderFor = (identity) =>
    createStudioBindingReader({
      mode: "test",
      transport: (endpoint, init) => {
        assert.equal(endpoint, "/api/workspace/account-binding");
        assert.equal(init.method, "GET");
        assert.equal(init.credentials, "same-origin");
        assert.equal(init.cache, "no-store");
        assert.equal(init.redirect, "error");
        return request(identity, endpoint);
      },
    });
  const reader = bindingReaderFor(secondDevice);
  const verifiedBefore = await reader();
  assert.equal(verifiedBefore.status, "authenticated");
  assert.equal(verifiedBefore.accountRef, secondDeviceRef);
  assert.ok(Date.parse(verifiedBefore.expiresAt) > Date.now());
  const signOut = await request(secondDevice, "/api/auth/logout", { method: "POST", body: {} });
  assert.equal(signOut.status, 200);
  assert.deepEqual(await signOut.json(), { status: "signed_out" });
  assert.deepEqual(await reader(), { status: "anonymous" });
  const signedOut = await request(secondDevice, path, { ref: secondDeviceRef });
  assert.equal(signedOut.status, 401);
  // Seed the state normally left by a completed sign-in; no external OAuth.
  const returning = await seed(4, A.accountId);
  const returningRef = await bind(returning);
  const verifiedReturn = await bindingReaderFor(returning)();
  assert.equal(verifiedReturn.status, "authenticated");
  assert.equal(verifiedReturn.accountRef, returningRef);
  assert.equal(verifiedReturn.accountRef, verifiedBefore.accountRef);
  console.log(
    "PASS canonical binding reader: authenticated cookie, anonymous after logout, same verified account on return",
  );
  // Use actual D1 identity responses, including a response deliberately
  // held across an identity transition. No real Google or browser involved.
  let browserIdentity = returning,
    hides = 0,
    held = false,
    announce,
    releaseBinding;
  const bindingReached = new Promise((resolve) => {
    announce = resolve;
  });
  const bindingRelease = new Promise((resolve) => {
    releaseBinding = resolve;
  });
  const controlledReader = createStudioBindingReader({
    mode: "test",
    transport: async (endpoint) => {
      const shouldHold = held;
      const response = await request(browserIdentity, endpoint);
      if (shouldHold) {
        announce();
        await bindingRelease;
      }
      return response;
    },
  });
  const bindingController = createStudioBindingController({
    mode: "test",
    readBinding: controlledReader,
    hide: () => {
      hides++;
    },
  });
  try {
    const active = await bindingController.refresh();
    assert.equal(active.status, "authenticated");
    const oldLease = bindingController.capture();
    assert.equal(oldLease.accountRef, aRef);
    const unsaved = {
      projectId: project.id,
      baseRevisionId: second.revisionId,
      draftVersion: second.draftVersion,
      html: "<html><body>Uncommitted A edit</body></html>",
    };
    assert.deepEqual(active.handle.retain(unsaved), { status: "retained" });

    held = true;
    const lateBinding = bindingController.refresh();
    assert.equal(hides, 2, "hide synchronously before awaiting verification");
    assert.equal(oldLease.signal.aborted, true);
    assert.equal(bindingController.capture(), null);
    assert.deepEqual(active.handle.read(project.id), { status: "session_changed" });
    await bindingReached;
    browserIdentity = B;
    held = false;
    const other = await bindingController.refresh();
    assert.equal(other.status, "authenticated");
    const otherLease = bindingController.capture();
    assert.equal(otherLease.accountRef, bRef);
    assert.deepEqual(other.handle.read(project.id), { status: "empty" });
    releaseBinding();
    assert.deepEqual(await lateBinding, { status: "session_changed" });
    assert.equal(bindingController.current(), other.handle);

    bindingController.invalidate();
    assert.equal(otherLease.signal.aborted, true);
    assert.equal(bindingController.current(), null);
    browserIdentity = returning;
    const restored = await bindingController.refresh();
    assert.equal(restored.status, "authenticated");
    assert.equal(bindingController.capture().accountRef, aRef);
    assert.deepEqual(restored.handle.read(project.id), { status: "ok", draft: unsaved });
    assert.deepEqual(await workspaceSnapshot(), beforeStatus);
  } finally {
    releaseBinding();
    bindingController.dispose();
  }
  console.log(
    "PASS binding controller: synchronous privacy fence, stale real response rejected, alternate owner isolated, same owner recovers its unsaved buffer without writes",
  );

  const returned = await request(returning, path, { ref: returningRef });
  assert.equal(returned.status, 200);
  assert.deepEqual((await returned.json()).project, currentDraft);
  assert.deepEqual(await workspaceSnapshot(), beforeStatus);
  console.log(
    "PASS normal local logout revokes the prior session; returning same account reopens exact R2 without writes",
  );
  // Exact captured transport + journal + save client, using a simulated
  // browser IndexedDB property SecurityError. Real D1 reads still work; no
  // new Save may dispatch without durable receipt storage.
  // Use the exact single-source browser staging graph here, not a second
  // copy of the canonical client. The temp entry is not a public asset.
  const stagedDir = join(root, "staged-browser");
  const stagedManifest = await stageWorkspaceBrowserAssets({ mode: "test", outputDir: stagedDir });
  assert.equal(stagedManifest.mode, "test");
  const staged = await import(pathToFileURL(join(stagedDir, "entry.mjs")).href);
  assert.equal(typeof staged.captureBoundWorkspaceClient, "function");
  let selectedIdentity = returning,
    storageReads = 0;
  const boundRequests = [];
  const boundController = staged.createStudioBindingController({
    mode: "test",
    readBinding: staged.createStudioBindingReader({
      mode: "test",
      transport: (endpoint) => request(selectedIdentity, endpoint),
    }),
    hide: () => {},
  });
  const boundCapture = async () =>
    staged.captureBoundWorkspaceClient({
      mode: "test",
      controller: boundController,
      name: "lw-test-denied-storage",
      readIndexedDB: () => {
        storageReads++;
        throw new DOMException("Test storage denied", "SecurityError");
      },
      allowTransfer: () => true,
      transport: (endpoint, init) => {
        const headers = new Headers(init.headers);
        assert.equal(init.credentials, "same-origin");
        assert.equal(init.cache, "no-store");
        assert.equal(init.redirect, "error");
        assert.equal(headers.has("Authorization"), false);
        boundRequests.push({
          method: init.method,
          endpoint,
          ref: headers.get("X-Liveward-Account-Ref"),
        });
        return request(selectedIdentity, endpoint, {
          method: init.method,
          ref: headers.get("X-Liveward-Account-Ref"),
          body: init.body === undefined ? undefined : JSON.parse(init.body),
        });
      },
    });
  let capturedA, capturedB;
  try {
    assert.equal((await boundController.refresh()).status, "authenticated");
    const portA = boundController.readIdentity();
    assert.ok(portA.epoch > 0);
    assert.equal(portA.accountRef, aRef);
    const oldEditor = createAccountEditorSnapshot(portA, {
      kind: "refine",
      prompt: "Synthetic private A revision",
      html: nextHtml,
      model: "gemma",
    });
    assert.ok(oldEditor);
    let mountedEditor = oldEditor;
    const generationDispatches = [];
    const guardedGeneration = createBoundEditorGenerationClient({
      getIdentity: boundController.readIdentity,
      getEditorSnapshot: () => mountedEditor,
      fetchFn: (endpoint, init) => {
        generationDispatches.push(endpoint);
        const headers = new Headers(init.headers);
        return request(selectedIdentity, endpoint, {
          method: init.method,
          ref: headers.get("X-Liveward-Account-Ref"),
          headers,
          body: JSON.parse(init.body),
        });
      },
    });
    const beforeSwitch = await replaySnapshot();
    const correlatedQuotaReads = [];
    const verifiedQuotaClient = createAccountQuotaClient({
      getIdentity: boundController.readIdentity,
      fetchFn: async (endpoint, init) => {
        const headers = new Headers(init.headers);
        assert.equal(endpoint, "/api/workspace/quota");
        assert.match(headers.get("X-Liveward-Quota-Request"), /^[0-9a-f-]{36}$/);
        correlatedQuotaReads.push(headers.get("X-Liveward-Account-Ref"));
        return request(selectedIdentity, endpoint, {
          headers,
          ref: headers.get("X-Liveward-Account-Ref"),
        });
      },
    });
    assert.deepEqual(await verifiedQuotaClient.refresh(), { status: "updated" });
    assert.equal(verifiedQuotaClient.readView().known, true);
    capturedA = await boundCapture();
    assert.ok(capturedA?.contextIsCurrent());
    const listedA = await capturedA.client.list();
    assert.equal(listedA.status, "ok");
    assert.ok(listedA.projects.some((p) => p.id === project.id));
    const reopenedA = await capturedA.client.reopen(project.id);
    assert.equal(reopenedA.status, "ok");
    assert.equal(reopenedA.project.revision.html, nextHtml);
    const beforeDenied = boundRequests.length;
    assert.deepEqual(
      await capturedA.client.save({
        projectId: project.id,
        baseRevisionId: second.revisionId,
        draftVersion: second.draftVersion,
        html: "<html><body>Local-only edit</body></html>",
      }),
      { status: "storage_unavailable" },
    );
    assert.deepEqual(await capturedA.client.check(project.id), { status: "storage_unavailable" });
    assert.equal(
      boundRequests.length,
      beforeDenied,
      "Storage denial must not trigger any network write or receipt query",
    );
    boundController.invalidate();
    assert.equal(boundController.readIdentity(), null);
    assert.deepEqual(verifiedQuotaClient.readView(), { status: "unknown", known: false });
    selectedIdentity = B;
    assert.equal((await boundController.refresh()).status, "authenticated");
    const portB = boundController.readIdentity();
    assert.ok(portB.epoch > portA.epoch);
    assert.equal(portB.accountRef, bRef);
    // Deliberately retain the original A editor after the actual D1-backed
    // controller has verified B; the local guard must refuse before dispatch.
    assert.deepEqual(await guardedGeneration.submit(oldEditor), { status: "editor_changed" });
    mountedEditor = null;
    assert.deepEqual(await guardedGeneration.submit(oldEditor), { status: "editor_changed" });
    assert.deepEqual(generationDispatches, []);
    assert.deepEqual(await replaySnapshot(), beforeSwitch);
    console.log(
      "PASS staged verified A-to-B controller plus bound editor generation refuses old A content without a Worker request, ledger mutation, or provider call",
    );
    assert.deepEqual(verifiedQuotaClient.readView(), { status: "unknown", known: false });
    assert.deepEqual(await verifiedQuotaClient.refresh(), { status: "updated" });
    assert.equal(verifiedQuotaClient.readView().known, true);
    assert.deepEqual(correlatedQuotaReads, [aRef, bRef]);
    console.log(
      "PASS single-source staged canonical browser controller powers actual D1 correlated quota, clears immediately on switch, and re-verifies the new owner's display",
    );
    capturedB = await boundCapture();
    assert.equal(capturedA.contextIsCurrent(), false);
    assert.deepEqual(await capturedA.client.reopen(project.id), { status: "session_changed" });
    assert.equal(boundRequests.length, beforeDenied);
    const listedB = await capturedB.client.list();
    assert.equal(listedB.status, "ok");
    assert.ok(!listedB.projects.some((p) => p.id === project.id));
    assert.deepEqual(await capturedB.client.reopen(project.id), { status: "not_found" });
    assert.equal(storageReads, 2);
    assert.ok(boundRequests.every((r) => r.method === "GET"));
    assert.deepEqual(await workspaceSnapshot(), beforeStatus);
  } finally {
    await capturedA?.close();
    await capturedB?.close();
    boundController.dispose();
  }
  console.log(
    "PASS exact bound captured client: simulated browser storage denial permits authorized reads but refuses Save/Check without dispatch; old account lease cannot read after replacement",
  );

  console.log(
    "PASS lost Save response: read-only receipt recovers R2, checking R1 leaves R2 selected, no new writes or inference",
  );
  const history = await request(A, path + "/history", { ref: aRef });
  assert.equal(history.status, 200);
  assert.deepEqual(
    new Set((await history.json()).revisions.map((r) => r.revisionId)),
    new Set([rev.revisionId, second.revisionId]),
  );
  assert.equal((await request(B, path, { ref: aRef })).status, 409);
  assert.equal((await request(B, path, { ref: bRef })).status, 404);
  // Run the actual standalone Studio transport against the real mounted
  // Worker and canonical D1, not a synthetic response adapter. This still
  // does not mount the real Studio editor.
  const publicBinding = await (await request(B, "/api/workspace/account-binding")).json();
  let clientIdentity = {
    status: "active",
    epoch: 1,
    accountRef: bRef,
    expiresAt: Date.parse(publicBinding.expiresAt),
  };
  let editorEpoch = 1,
    calls = 0,
    hold = false,
    signal,
    release;
  const reached = new Promise((resolve) => {
    signal = resolve;
  });
  const waitForRelease = new Promise((resolve) => {
    release = resolve;
  });
  const generationClient = createAccountGenerationClient({
    getIdentity: () => clientIdentity,
    captureEditor: () => editorEpoch,
    isEditorCurrent: (epoch) => epoch === editorEpoch,
    fetchFn: async (endpoint, init) => {
      calls++;
      assert.equal(endpoint, "/api/generate");
      const headers = new Headers(init.headers);
      assert.equal(headers.has("Authorization"), false);
      headers.set("Cookie", "__Host-liveward_session=" + B.token);
      headers.set("Origin", origin);
      headers.set("Sec-Fetch-Site", "same-origin");
      const response = await mf.dispatchFetch(origin + endpoint, {
        method: init.method,
        headers,
        body: init.body,
      });
      if (hold) {
        signal();
        await waitForRelease;
      }
      return response;
    },
  });
  const readQuota = async () => {
    const response = await quota(B, bRef);
    assert.equal(response.status, 200);
    const view = await response.json();
    assert.equal(view.known, true);
    return view;
  };
  // Give B a saved, distinctive revision before any generation result.
  const privateHtml = "<html><body>Saved before generation</body></html>";
  const privateProjectResponse = await request(B, "/api/projects", {
    method: "POST",
    ref: bRef,
    body: { operationId: crypto.randomUUID(), title: "B's saved draft", brief: "Fixture" },
  });
  assert.equal(privateProjectResponse.status, 201);
  const ownId = (await privateProjectResponse.json()).project.id;
  const ownPath = "/api/projects/" + ownId;
  const delayedSaveId = crypto.randomUUID();
  let pendingSave = {
    projectId: ownId,
    operationId: delayedSaveId,
    baseRevisionId: null,
    draftVersion: 0,
    contentHash: Buffer.from(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(privateHtml)),
    ).toString("hex"),
  };
  let cleared = 0;
  const delayedClient = createStudioSaveClient({
    mode: "test",
    journal: {
      async read() {
        return pendingSave;
      },
      async clear(projectId, operationId) {
        assert.equal(projectId, ownId);
        assert.equal(operationId, delayedSaveId);
        pendingSave = null;
        cleared++;
        return true;
      },
    },
    transport: async (url, init) => {
      assert.equal(init.method, "GET");
      return request(B, url, { ref: bRef });
    },
  });
  const delayedAdapter = createCanonicalAdapter({
    flags: { workspaceMountEnabled: true, canonicalClientEnabled: true },
    captureClient: async () => ({
      client: delayedClient,
      contextIsCurrent: () => true,
      close: async () => {},
    }),
  });
  assert.equal((await delayedAdapter.open(ownId)).reason, "empty");
  assert.equal((await delayedAdapter.check(ownId)).unknown, true);
  assert.equal(cleared, 0);
  // This is the one original Save, not a request issued by Check.
  const ownSavedResponse = await request(B, ownPath + "/draft", {
    method: "POST",
    ref: bRef,
    body: {
      operationId: delayedSaveId,
      baseRevisionId: null,
      draftVersion: 0,
      document: { documentContractVersion: 1, html: privateHtml },
    },
  });
  assert.equal(ownSavedResponse.status, 200);
  const ownSaved = await ownSavedResponse.json();
  const recordedSnapshot = await workspaceSnapshot();
  const originalPending = pendingSave;
  // A real receipt for this operation is still not confirmation for different
  // HTML. Compare a deliberately different synthetic local edit, not a mock ack.
  const differentHtml = "<html><body>Different unsaved local edit</body></html>";
  const differentHash = Buffer.from(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(differentHtml)),
  ).toString("hex");
  pendingSave = { ...originalPending, contentHash: differentHash };
  const unconfirmed = await delayedAdapter.check(ownId);
  assert.equal(unconfirmed.kind, "still_unknown");
  assert.equal(unconfirmed.unknown, true);
  assert.equal(cleared, 0);
  assert.equal(pendingSave.contentHash, differentHash);
  assert.deepEqual(await workspaceSnapshot(), recordedSnapshot);
  console.log("PASS confirmed receipt cannot label different local draft bytes Saved");
  pendingSave = originalPending;
  const delayedConfirmation = await delayedAdapter.check(ownId);
  assert.equal(delayedConfirmation.kind, "newer_revision");
  assert.equal((await delayedAdapter.save(ownId, differentHtml)).reason, "reopen_first");
  assert.equal(delayedConfirmation.unknown, false);
  assert.equal(delayedConfirmation.revisionId, ownSaved.revisionId);
  assert.equal(delayedConfirmation.draftVersion, ownSaved.draftVersion);
  assert.equal(pendingSave, null);
  assert.equal(cleared, 1);
  assert.equal((await delayedAdapter.open(ownId)).project.html, privateHtml);
  assert.deepEqual(await workspaceSnapshot(), recordedSnapshot);
  await delayedAdapter.close();
  console.log(
    "PASS real later receipt releases pending guard, refuses stale editor write and reopens exact saved bytes",
  );
  const assertSavedDraftUnchanged = async () => {
    const response = await request(B, ownPath, { ref: bRef });
    assert.equal(response.status, 200);
    const { project: exact } = await response.json();
    assert.equal(exact.revisionId, ownSaved.revisionId);
    assert.equal(exact.draftVersion, ownSaved.draftVersion);
    assert.equal(exact.revision.html, privateHtml);
  };
  const beforeHeld = await readQuota();
  assert.equal(beforeHeld.inFlight, false);
  const parallelB = await seed(5, B.accountId);
  const parallelBRef = await bind(parallelB);
  const unrelated = await seed(6);
  const unrelatedRef = await bind(unrelated);
  const quotaState = ({
    generateRemaining,
    refineRemaining,
    sharedAttemptsRemaining,
    inFlight,
  }) => ({ generateRemaining, refineRemaining, sharedAttemptsRemaining, inFlight });
  const readVerifiedQuota = async (identity, ref) => {
    const response = await quota(identity, ref);
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.known, true);
    return quotaState(data);
  };
  const unrelatedBefore = await readVerifiedQuota(unrelated, unrelatedRef);
  assert.deepEqual(unrelatedBefore, {
    generateRemaining: 2,
    refineRemaining: 3,
    sharedAttemptsRemaining: beforeHeld.sharedAttemptsRemaining,
    inFlight: false,
  });
  const mockCount = async () => (await mf.dispatchFetch(origin + "/__fixture/mock-calls")).json();
  const gate = (action) =>
    mf.dispatchFetch(origin + "/__fixture/" + action + "-provider", { method: "POST" });
  const originalMockCount = await mockCount();
  assert.equal((await gate("hold")).status, 204);
  let finished;
  const finishing = generationClient
    .submit({ kind: "generate", prompt: "Build private draft" }, { stream: false })
    .then((value) => {
      finished = value;
      return value;
    });
  let clientGenerated;
  try {
    const deadline = performance.now() + 3000;
    while (!finished && (await mockCount()) === originalMockCount && performance.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(
      finished,
      undefined,
      "generation returned before the fixture released its provider",
    );
    assert.equal(await mockCount(), originalMockCount + 1);
    const held = await readQuota();
    assert.equal(held.inFlight, true);
    assert.equal(held.generateRemaining, beforeHeld.generateRemaining - 1);
    assert.equal(held.refineRemaining, beforeHeld.refineRemaining);
    assert.equal(held.sharedAttemptsRemaining, beforeHeld.sharedAttemptsRemaining - 1);
    const heldRows = await replaySnapshot();
    assert.deepEqual(await readVerifiedQuota(parallelB, parallelBRef), quotaState(held));
    assert.deepEqual(await readVerifiedQuota(unrelated, unrelatedRef), {
      ...unrelatedBefore,
      sharedAttemptsRemaining: held.sharedAttemptsRemaining,
    });
    assert.deepEqual(await replaySnapshot(), heldRows);
    const heldOps = heldRows.operations.filter((row) => row.account_id === B.accountId);
    assert.equal(heldOps.length, 1);
    assert.equal(heldOps[0].state, "dispatched");
    // The account-wide gate must block a second operation of either kind,
    // even though Refine still has its own unused allowance.
    const [sameSessionGenerate, secondSessionRefine, secondSessionGenerate] = await Promise.all([
      draft(B, bRef),
      draft(parallelB, parallelBRef, true),
      draft(parallelB, parallelBRef),
    ]);
    const activeRefusal = { status: 409, data: { status: "active" } };
    assert.deepEqual(sameSessionGenerate, activeRefusal);
    assert.deepEqual(secondSessionGenerate, activeRefusal);
    assert.deepEqual(secondSessionRefine, { type: "result", ...activeRefusal });
    console.log("PASS parallel same-account sessions cannot start a second Generate or Refine");
    await assertSavedDraftUnchanged();
    assert.deepEqual(await replaySnapshot(), heldRows);
    assert.equal((await gate("release")).status, 204);
    clientGenerated = await finishing;
    assert.equal(clientGenerated.status, "completed");
    const completed = await readQuota();
    assert.equal(completed.inFlight, false);
    assert.equal(completed.generateRemaining, held.generateRemaining);
    assert.equal(completed.refineRemaining, held.refineRemaining);
    assert.equal(completed.sharedAttemptsRemaining, held.sharedAttemptsRemaining);
    const completedRows = await replaySnapshot();
    const completedOps = completedRows.operations.filter((row) => row.account_id === B.accountId);
    assert.deepEqual(completedRows.shared, heldRows.shared);
    assert.deepEqual(
      completedRows.operations.filter((row) => row.account_id !== B.accountId),
      heldRows.operations.filter((row) => row.account_id !== B.accountId),
    );
    assert.equal(completedRows.calls, heldRows.calls);
    assert.equal(completedOps.length, 1);
    assert.equal(completedOps[0].op_key, heldOps[0].op_key);
    assert.equal(completedOps[0].units, heldOps[0].units);
    assert.equal(completedOps[0].state, "finished");
    assert.deepEqual(await readVerifiedQuota(parallelB, parallelBRef), quotaState(completed));
    assert.deepEqual(await readVerifiedQuota(unrelated, unrelatedRef), {
      ...unrelatedBefore,
      sharedAttemptsRemaining: completed.sharedAttemptsRemaining,
    });
    assert.deepEqual(await replaySnapshot(), completedRows);
    console.log(
      "PASS quota across sessions: same account shares personal state; another account sees only the shared debit",
    );
    assert.notEqual(clientGenerated.html, privateHtml);
    await assertSavedDraftUnchanged();
  } finally {
    await gate("release");
    await finishing.catch(() => {});
  }
  console.log(
    "PASS held local Worker provider: verified quota shows one active charge; concurrent Generate and Refine refused; settlement adds no debit and does not overwrite the saved draft",
  );
  assert.equal(clientGenerated.canApply(), true);
  const clientRefined = await generationClient.submit({
    kind: "refine",
    prompt: "Refine private draft",
    html: clientGenerated.html,
  });
  assert.equal(clientRefined.status, "completed");
  assert.equal(clientRefined.canApply(), true);
  assert.equal(clientGenerated.canApply(), false);
  // The Refine result is not itself a workspace write. Save it only after
  // an explicit action, then reopen the exact bytes through the real Worker.
  await assertSavedDraftUnchanged();
  assert.notEqual(clientRefined.html, privateHtml);
  const beforeRefineSave = await replaySnapshot();
  assert.equal(clientRefined.canApply(), true);
  const explicitRefineSave = await request(B, ownPath + "/draft", {
    method: "POST",
    ref: bRef,
    body: {
      operationId: crypto.randomUUID(),
      baseRevisionId: ownSaved.revisionId,
      draftVersion: ownSaved.draftVersion,
      document: { documentContractVersion: 1, html: clientRefined.html },
    },
  });
  assert.equal(explicitRefineSave.status, 200);
  const savedRefine = await explicitRefineSave.json();
  assert.equal(savedRefine.draftVersion, ownSaved.draftVersion + 1);
  const reopenedRefine = await request(B, ownPath, { ref: bRef });
  assert.equal(reopenedRefine.status, 200);
  const { project: exactRefine } = await reopenedRefine.json();
  assert.equal(exactRefine.revisionId, savedRefine.revisionId);
  assert.equal(exactRefine.revision.html, clientRefined.html);
  const refinedHistory = await request(B, ownPath + "/history", { ref: bRef });
  assert.equal(refinedHistory.status, 200);
  assert.deepEqual(
    new Set((await refinedHistory.json()).revisions.map((item) => item.revisionId)),
    new Set([ownSaved.revisionId, savedRefine.revisionId]),
  );
  assert.deepEqual(await replaySnapshot(), beforeRefineSave);
  console.log(
    "PASS whole-site Refine explicitly saved and reopened exact bytes without a second debit",
  );
  hold = true;
  const late = generationClient.submit(
    { kind: "generate", prompt: "Build private draft" },
    { stream: false },
  );
  await reached;
  editorEpoch++;
  // The actual Worker already settled; stopping the wait cannot undo that charge.
  assert.equal(generationClient.stopWaiting(), true);
  assert.deepEqual(await late, { status: "unknown" });
  release();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(generationClient.stopWaiting(), false);
  assert.equal(calls, 3);
  assert.equal(clientRefined.canApply(), false);
  const bQuota = await (await quota(B, bRef)).json();
  assert.equal(bQuota.generateRemaining, 0);
  assert.equal(bQuota.refineRemaining, 2);
  const quotaBeforeOps = (
    await db.prepare("SELECT * FROM account_operations ORDER BY account_id,op_key").all()
  ).results;
  const quotaBeforeShared = (await db.prepare("SELECT * FROM generation_quota ORDER BY day").all())
    .results;
  let quotaIdentity = clientIdentity,
    quotaHeld = false,
    quotaCalls = 0,
    quotaSignal,
    quotaRelease;
  const quotaReached = new Promise((resolve) => {
    quotaSignal = resolve;
  });
  const quotaProceed = new Promise((resolve) => {
    quotaRelease = resolve;
  });
  const quotaClient = createAccountQuotaClient({
    // Exercise stable slow device clock against the actual correlated D1 read.
    clock: () => Date.now() - 500,
    getIdentity: () => quotaIdentity,
    fetchFn: async (endpoint, init) => {
      quotaCalls++;
      assert.equal(endpoint, "/api/workspace/quota");
      assert.equal(init.method, "GET");
      const headers = new Headers(init.headers);
      assert.equal(headers.has("Authorization"), false);
      assert.equal(headers.has("X-Liveward-Mutation"), false);
      assert.match(headers.get("X-Liveward-Quota-Request"), /^[0-9a-f-]{36}$/);
      headers.set("Cookie", "__Host-liveward_session=" + B.token);
      headers.set("Sec-Fetch-Site", "same-origin");
      const response = await mf.dispatchFetch(origin + endpoint, { method: init.method, headers });
      if (quotaHeld) {
        quotaSignal();
        await quotaProceed;
      }
      return response;
    },
  });
  assert.deepEqual(await quotaClient.refresh(), { status: "updated" });
  const view = quotaClient.readView();
  assert.deepEqual(
    [
      view.generateCap,
      view.generateRemaining,
      view.refineCap,
      view.refineRemaining,
      view.sharedAttemptsRemaining,
      view.guestGenerationEnabled,
    ],
    [2, 0, 3, 2, bQuota.sharedAttemptsRemaining, false],
  );
  assert.equal(Object.hasOwn(view, "canGenerate"), false);
  const observed = new Date(view.observedAtMs);
  assert.ok(Number.isFinite(observed.getTime()));
  const nextUtcMidnight = new Date(
    Date.UTC(observed.getUTCFullYear(), observed.getUTCMonth(), observed.getUTCDate() + 1),
  ).toISOString();
  assert.equal(view.resetAtUtc, nextUtcMidnight);
  assert.equal(view.resetAtUtc, bQuota.resetAtUtc);
  quotaHeld = true;
  const lateQuota = quotaClient.refresh();
  await quotaReached;
  quotaIdentity = { ...quotaIdentity, accountRef: aRef, epoch: 2 };
  quotaRelease();
  assert.deepEqual(await lateQuota, { status: "session_changed" });
  assert.deepEqual(quotaClient.readView(), { status: "unknown", known: false });
  assert.equal(Object.hasOwn(quotaClient.readView(), "resetAtUtc"), false);
  console.log(
    "PASS verified next-midnight UTC reset is available; unsettled identity hides the whole old view",
  );
  quotaHeld = false;
  assert.deepEqual(await quotaClient.refresh(), { status: "session_changed" });
  assert.deepEqual(quotaClient.readView(), { status: "unknown", known: false });
  assert.equal(quotaCalls, 3);
  assert.deepEqual(
    (await db.prepare("SELECT * FROM account_operations ORDER BY account_id,op_key").all()).results,
    quotaBeforeOps,
  );
  assert.deepEqual(
    (await db.prepare("SELECT * FROM generation_quota ORDER BY day").all()).results,
    quotaBeforeShared,
  );
  console.log(
    "PASS standalone quota client: stable slow device clock, exact independent counters, stale read discarded, cookie/ref mismatch refused, no writes or debit",
  );

  hold = false;
  assert.deepEqual(
    await generationClient.submit({ kind: "generate", prompt: "Build private draft" }),
    { status: "limit", reason: "personal_generate" },
  );
  assert.equal(calls, 4);
  clientIdentity = {
    status: "active",
    epoch: 2,
    accountRef: aRef,
    expiresAt: clientIdentity.expiresAt,
  };
  assert.deepEqual(
    await generationClient.submit({ kind: "generate", prompt: "Build private draft" }),
    { status: "session_changed" },
  );
  assert.equal(calls, 5);
  assert.equal(
    (
      await db
        .prepare("SELECT COUNT(*) AS n FROM account_operations WHERE account_id=?")
        .bind(B.accountId)
        .first()
    ).n,
    3,
  );
  console.log(
    "PASS standalone account generation transport: actual JSON/NDJSON, stop waiting after settlement and editor change, typed limit, mismatched cookie/ref refusal, exactly three charges",
  );
  // A synthetic transport failure cannot refund or redispatch a charged attempt.
  // A received but invalid document is terminal/countable, unlike ambiguity.
  const C = await seed(7),
    D = await seed(8);
  const cRef = await bind(C),
    dRef = await bind(D);
  const failureMode = (outcome) =>
    mf.dispatchFetch(origin + "/__fixture/provider-failure", {
      method: "POST",
      headers: { "X-Fixture-Outcome": outcome },
    });
  const failedOperation = crypto.randomUUID();
  const uncertainOperation = crypto.randomUUID();
  const beforeFailure = await replaySnapshot();
  const beforeC = await (await quota(C, cRef)).json();
  try {
    assert.equal((await failureMode("throw")).status, 204);
    assert.deepEqual(await draft(C, cRef, false, operationHeader(uncertainOperation), "gemma"), {
      status: 503,
      data: { status: "unknown" },
    });
    const ambiguous = await replaySnapshot();
    assert.equal(ambiguous.calls, beforeFailure.calls + 1);
    assert.equal(ambiguous.operations.length, beforeFailure.operations.length + 1);
    assert.equal(
      ambiguous.operations.find((r) => r.op_key === uncertainOperation).state,
      "unknown",
    );
    const afterC = await (await quota(C, cRef)).json();
    assert.equal(afterC.generateRemaining, beforeC.generateRemaining - 1);
    assert.equal(afterC.sharedAttemptsRemaining, beforeC.sharedAttemptsRemaining - 1);
    assert.equal(afterC.inFlight, true);
    assert.deepEqual(await draft(C, cRef, false, operationHeader(uncertainOperation), "gemma"), {
      status: 409,
      data: { status: "replay" },
    });
    await blocked(C, cRef, true, 409, { status: "active" });
    assert.deepEqual(await replaySnapshot(), ambiguous);
    console.log(
      "PASS thrown provider: charged unknown remains active, same-ID replay and another-kind retry cannot dispatch or debit",
    );

    assert.equal((await failureMode("invalid")).status, 204);
    const beforeD = await (await quota(D, dRef)).json();
    assert.deepEqual(await draft(D, dRef, true, operationHeader(failedOperation), "gemma"), {
      type: "result",
      status: 502,
      data: { status: "failed_counted" },
    });
    const counted = await replaySnapshot();
    assert.equal(counted.calls, ambiguous.calls + 1);
    assert.equal(
      counted.operations.find((r) => r.op_key === failedOperation).state,
      "failed_counted",
    );
    const afterD = await (await quota(D, dRef)).json();
    assert.equal(afterD.refineRemaining, beforeD.refineRemaining - 1);
    assert.equal(afterD.sharedAttemptsRemaining, beforeD.sharedAttemptsRemaining - 1);
    assert.equal(afterD.inFlight, false);
    assert.deepEqual(await draft(D, dRef, true, operationHeader(failedOperation), "gemma"), {
      type: "result",
      status: 409,
      data: { status: "replay" },
    });
    assert.deepEqual(await replaySnapshot(), counted);
    assert.equal((await failureMode("none")).status, 204);
    // Exercise a full shared compute counter without altering any operation.
    // The synthetic counter is restored before the next independent case.
    const failedDay = counted.operations.find((row) => row.op_key === failedOperation).day;
    const currentCompute = counted.shared.find((row) => row.day === "!neurons:" + failedDay);
    await replaceShared(currentCompute, 10000).run();
    try {
      const full = await replaySnapshot();
      assert.deepEqual(await draft(D, dRef, false, {}, "gemma"), {
        status: 429,
        data: { status: "limit", reason: "shared_compute" },
      });
      assert.deepEqual(await replaySnapshot(), full);
    } finally {
      await replaceShared(currentCompute, currentCompute.count).run();
    }
    assert.deepEqual(await replaySnapshot(), counted);
    console.log(
      "PASS invalid received document: counted terminal failure, no same-ID replay, explicit next request still subject to shared cap",
    );
  } finally {
    await failureMode("none");
  }
  // Revoke a real local session while its provider call is still outstanding.
  // Unlike a browser transport delay, this holds the server dispatch itself.
  const E = await seed(9),
    eRef = await bind(E);
  const otherE = await seed(10, E.accountId),
    otherERef = await bind(otherE);
  const beforeLogout = await replaySnapshot();
  const beforeE = await (await quota(E, eRef)).json();
  const logoutOperation = crypto.randomUUID();
  assert.equal((await fixtureGate("hold")).status, 204);
  const logoutRace = draft(E, eRef, false, operationHeader(logoutOperation), "gemma");
  try {
    const deadline = performance.now() + 1500;
    while ((await fixtureCalls()) === beforeLogout.calls && performance.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 15));
    assert.equal(await fixtureCalls(), beforeLogout.calls + 1);
    const during = await (await quota(otherE, otherERef)).json();
    assert.equal(during.inFlight, true);
    assert.equal(during.generateRemaining, beforeE.generateRemaining - 1);
    const signedOut = await request(E, "/api/auth/logout", { method: "POST", body: {} });
    assert.equal(signedOut.status, 200);
    assert.deepEqual(await signedOut.json(), { status: "signed_out" });
    assert.equal((await quota(E, eRef)).status, 401);
    const held = await replaySnapshot();
    assert.equal((await fixtureGate("release")).status, 204);
    assert.deepEqual(await logoutRace, { status: 401, data: { status: "session_changed" } });
    const settled = await replaySnapshot();
    assert.equal(settled.operations.find((r) => r.op_key === logoutOperation).state, "finished");
    assert.equal(settled.calls, held.calls);
    assert.deepEqual(settled.shared, held.shared);
    const returningQuota = await (await quota(otherE, otherERef)).json();
    assert.equal(returningQuota.inFlight, false);
    assert.equal(returningQuota.generateRemaining, during.generateRemaining);
    assert.equal(returningQuota.sharedAttemptsRemaining, during.sharedAttemptsRemaining);
    console.log(
      "PASS actual logout during provider dispatch: result withheld from revoked session, original debit settled once for remaining authorized same-account session",
    );
  } finally {
    await fixtureGate("release");
    await logoutRace.catch(() => {});
  }
  // Exercise the actual NDJSON response-stream cancellation, not a client
  // mock that delays a response which the server has already settled.
  const F = await seed(11),
    fRef = await bind(F);
  const stopId = crypto.randomUUID();
  const beforeStop = await replaySnapshot();
  const beforeF = await (await quota(F, fRef)).json();
  assert.equal((await fixtureGate("hold")).status, 204);
  let stopResponse;
  try {
    stopResponse = await request(F, "/api/generate", {
      method: "POST",
      ref: fRef,
      body: { prompt: "Build private draft", html, model: "gemma" },
      headers: { ...operationHeader(stopId), Accept: "application/x-ndjson" },
    });
    assert.equal(stopResponse.status, 200);
    assert.match(stopResponse.headers.get("Content-Type"), /^application\/x-ndjson/);
    const deadline = performance.now() + 1500;
    while ((await fixtureCalls()) === beforeStop.calls && performance.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 15));
    assert.equal(await fixtureCalls(), beforeStop.calls + 1);
    const whileActive = await (await quota(F, fRef)).json();
    assert.equal(whileActive.inFlight, true);
    assert.equal(whileActive.refineRemaining, beforeF.refineRemaining - 1);
    const stopped = await replaySnapshot();
    assert.equal(stopped.operations.find((r) => r.op_key === stopId).state, "dispatched");
    await stopResponse.body.cancel();
    // Prove the client stopped before the mock provider was released.
    assert.deepEqual(await replaySnapshot(), stopped);
    assert.equal((await (await quota(F, fRef)).json()).inFlight, true);
    assert.deepEqual(await draft(F, fRef, true, operationHeader(stopId), "gemma"), {
      type: "result",
      status: 409,
      data: { status: "replay" },
    });
    assert.deepEqual(await draft(F, fRef, false, {}, "gemma"), {
      status: 409,
      data: { status: "active" },
    });
    assert.deepEqual(await replaySnapshot(), stopped);
    assert.equal((await fixtureGate("release")).status, 204);
    const settleDeadline = performance.now() + 2500;
    let current;
    do {
      current = await replaySnapshot();
      if (current.operations.find((r) => r.op_key === stopId).state === "finished") break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    } while (performance.now() < settleDeadline);
    assert.equal(
      current.operations.find((r) => r.op_key === stopId).state,
      "finished",
      "disconnect must not strand a successfully completed operation as in-flight",
    );
    assert.deepEqual(current.shared, stopped.shared);
    assert.equal(current.calls, stopped.calls);
    const finalF = await (await quota(F, fRef)).json();
    assert.equal(finalF.inFlight, false);
    assert.equal(finalF.refineRemaining, whileActive.refineRemaining);
    console.log(
      "PASS actual NDJSON reader cancellation: completed dispatch settles once, no refund or repeat call",
    );
  } finally {
    await fixtureGate("release");
    if (stopResponse?.body && !stopResponse.body.locked)
      await stopResponse.body.cancel().catch(() => {});
  }
  await db
    .prepare("UPDATE public_oauth_flows SET phase=3 WHERE state_digest=?")
    .bind(A.state)
    .run();
  assert.equal((await request(A, path, { ref: aRef })).status, 401);
  assert.equal((await draft(A, aRef)).status, 401);
  const invalidQuota = await quota(A, aRef);
  assert.equal(invalidQuota.status, 401);
  assert.equal((await invalidQuota.json()).known, false);
  // Model an identity becoming invalid after the HTTP preflight returned the
  // previously verified owner. Every bound SQL actor must still fail closed.
  const staleContext = { sessionDigest: A.digest, now: Date.now(), projectId: project.id };
  const staleStore = createD1WorkspaceStore(db, { expectedAccountId: A.accountId });
  const staleRevisions = createRevisionStore(db, { expectedAccountId: A.accountId });
  assert.deepEqual(await staleStore.readCurrent(staleContext), { status: "session_ended" });
  assert.deepEqual(await staleRevisions.history(staleContext), { status: "session_ended" });
  await db
    .prepare("UPDATE auth_accounts SET issuer=? WHERE id=?")
    .bind("https://example.invalid", B.accountId)
    .run();
  const wrongIssuer = createD1WorkspaceStore(db, { expectedAccountId: B.accountId });
  assert.deepEqual(await wrongIssuer.list({ sessionDigest: B.digest, now: Date.now() }), {
    status: "session_ended",
  });
  // Synthetic pause fault after the HTTP preflight; the held owner/ledger
  // ports must still refuse SQL work on a frozen or replaced source.
  const G = await seed(12);
  const prodGRef = (
    await (
      await request(G, "/api/workspace/account-binding", { headers: productionHeaders })
    ).json()
  ).accountRef;
  const newProd = await request(G, "/api/projects", {
    method: "POST",
    ref: prodGRef,
    headers: productionHeaders,
    body: {
      operationId: crypto.randomUUID(),
      title: "Real production-composition fixture",
      brief: "Synthetic",
    },
  });
  assert.equal(newProd.status, 201);
  reportMeter("create", newProd);
  const prodProject = (await newProd.json()).project;
  const prodPath = "/api/projects/" + prodProject.id;
  const prodSave = await request(G, prodPath + "/draft", {
    method: "POST",
    ref: prodGRef,
    headers: productionHeaders,
    body: {
      operationId: crypto.randomUUID(),
      baseRevisionId: null,
      draftVersion: 0,
      document: { documentContractVersion: 1, html },
    },
  });
  assert.equal(prodSave.status, 200);
  reportMeter("save", prodSave);
  const prodOpened = await request(G, prodPath, { ref: prodGRef, headers: productionHeaders });
  assert.equal(prodOpened.status, 200);
  reportMeter("reopen", prodOpened);
  for (const [label, path] of [
    ["list", "/api/projects"],
    ["history", prodPath + "/history"],
  ]) {
    const response = await request(G, path, { ref: prodGRef, headers: productionHeaders });
    assert.equal(response.status, 200, label);
    reportMeter(label, response);
  }
  assert.equal((await prodOpened.json()).project.revision.html, html);
  console.log(
    "PASS actual production-composition HTTP create/Save/reopen with exact source and receipt schema pins, no provider invocation",
  );
  // Independent boundary audit: the four explicitly disabled endpoints do not
  // become enabled when the Workspace production descriptor is present.
  const beforeDisabled = await replaySnapshot();
  for (const disabledPath of [
    "/api/publish",
    "/api/unpublish",
    "/api/references",
    "/api/metrics",
  ]) {
    for (const [identity, extra, status, code] of [
      // On in the landing run only (#229): this body is not a permitted link, so still refused.
      disabledPath === "/api/references" && process.argv.includes("--landing-only")
        ? [G, {}, 400, "invalid_input"]
        : [G, {}, 404, "disabled"],
      [null, {}, 401, "sign_in_required"],
      [G, { Authorization: "Bearer fixture-pilot-bearer-not-a-real-secret" }, 403, "forbidden"],
    ]) {
      const res = await request(identity, disabledPath, {
        method: "POST",
        ref: prodGRef,
        body: { projectId: prodProject.id, html },
        headers: { ...productionHeaders, ...extra },
      });
      assert.equal(res.status, status, disabledPath);
      assert.deepEqual(await res.json(), { status: code }, disabledPath);
      const meter = JSON.parse(res.headers.get("X-Fixture-D1-Meter"));
      for (const role of ["source", "receipt"]) {
        assert.equal(meter[role].writes, 0, disabledPath);
        assert.equal(meter[role].missing, 0, disabledPath);
      }
    }
  }
  assert.deepEqual(await replaySnapshot(), beforeDisabled);
  assert.equal(
    (await (await request(G, prodPath, { ref: prodGRef, headers: productionHeaders })).json())
      .project.revision.html,
    html,
  );
  console.log(
    "PASS 12 production-composition disabled endpoint cases: signed-in/anonymous/bearer; zero DB writes or provider/operation/quota changes; exact saved revision preserved",
  );
  const sourceFence = { sourceId, incarnation };
  const actor = { sessionDigest: G.digest, now: Date.now() };
  const fencedStore = createD1WorkspaceStore(db, { expectedAccountId: G.accountId, sourceFence });
  const fencedRevisions = createRevisionStore(db, { expectedAccountId: G.accountId, sourceFence });
  const createdG = await fencedStore.create({
    ...actor,
    operationId: crypto.randomUUID(),
    title: "Fixture freeze",
    brief: "Private synthetic fixture",
  });
  assert.equal(createdG.status, "ok");
  const gctx = { ...actor, projectId: createdG.project.id };
  const saveG = {
    ...gctx,
    operationId: crypto.randomUUID(),
    baseRevisionId: null,
    draftVersion: 0,
    revision: { id: "draft", documentContractVersion: 1, html },
  };
  const ticket = {
    sessionDigest: G.digest,
    accountId: G.accountId,
    opKey: crypto.randomUUID(),
    receipt: crypto.randomUUID(),
    kind: "generation",
    fingerprint: "c".repeat(64),
    units: 1,
    claimKey: crypto.randomUUID(),
    sourceFence,
  };
  await db.prepare("UPDATE deployment_identity SET restore_ready=0").run();
  const frozenBefore = await replaySnapshot();
  assert.deepEqual(await fencedStore.readCurrent(gctx), { status: "session_ended" });
  assert.deepEqual(
    await fencedStore.create({
      ...actor,
      operationId: crypto.randomUUID(),
      title: "Refused",
      brief: "Frozen",
    }),
    { status: "session_ended" },
  );
  assert.deepEqual(await fencedRevisions.apply(saveG), { status: "session_ended" });
  assert.notEqual((await reserveFreeOperation(db, ticket)).status, "reserved");
  assert.deepEqual(await replaySnapshot(), frozenBefore);
  await db.prepare("UPDATE deployment_identity SET restore_ready=1").run();
  assert.equal((await fencedRevisions.apply(saveG)).status, "ok");
  assert.equal((await reserveFreeOperation(db, ticket)).status, "reserved");
  const charged = await replaySnapshot();
  // Replaced incarnation after reservation but before claim cannot dispatch.
  await db
    .prepare("UPDATE workspace_erasure_authority SET incarnation=?")
    .bind(crypto.randomUUID())
    .run();
  assert.notEqual((await claimFreeDispatch(db, ticket)).status, "claimed");
  assert.deepEqual(await replaySnapshot(), charged);
  await db.prepare("UPDATE workspace_erasure_authority SET incarnation=?").bind(incarnation).run();
  assert.equal((await claimFreeDispatch(db, ticket)).status, "claimed");
  const claimed = await replaySnapshot();
  await db.prepare("UPDATE deployment_identity SET restore_ready=0").run();
  assert.notEqual((await settleFreeDispatch(db, ticket, "finished")).status, "settled");
  assert.deepEqual(await replaySnapshot(), claimed);
  await db.prepare("UPDATE deployment_identity SET restore_ready=1").run();
  assert.equal((await settleFreeDispatch(db, ticket, "finished")).status, "settled");
  assert.deepEqual((await replaySnapshot()).shared, charged.shared);
  assert.equal((await replaySnapshot()).calls, charged.calls);
  console.log(
    "PASS real D1 write-time freeze/incarnation fences: Save/create, reserve, claim and settlement refuse stale source; no provider dispatch or duplicate shared charge",
  );
  const H = await seed(13);
  const hRef = (
    await (
      await request(H, "/api/workspace/account-binding", { headers: productionHeaders })
    ).json()
  ).accountRef;
  const beforeH = await replaySnapshot();
  const hOp = crypto.randomUUID();
  const hResponse = await request(H, "/api/generate", {
    method: "POST",
    ref: hRef,
    headers: { ...productionHeaders, "X-Liveward-Operation": hOp, Accept: "application/json" },
    body: { prompt: "Build private draft", model: "gemma" },
  });
  reportMeter("generate", hResponse);
  const hGeneration = { status: hResponse.status, data: await hResponse.json() };
  assert.equal(hGeneration.status, 200);
  assert.equal(typeof hGeneration.data.html, "string");
  const afterH = await replaySnapshot();
  assert.equal(afterH.calls, beforeH.calls + 1);
  assert.equal(afterH.operations.find((row) => row.op_key === hOp).state, "finished");
  const hQuota = await request(H, "/api/workspace/quota", {
    ref: hRef,
    headers: productionHeaders,
  });
  assert.equal((await hQuota.json()).generateRemaining, 1);
  assert.deepEqual(
    await draft(H, hRef, false, { ...productionHeaders, "X-Liveward-Operation": hOp }, "gemma"),
    { status: 409, data: { status: "replay" } },
  );
  assert.deepEqual(await replaySnapshot(), afterH);
  console.log(
    "PASS actual production-composition token-free Generate with local mock only, exact one charge, one dispatch, replay refused",
  );
  if (
    process.argv.includes("--studio-bridge-preflight") ||
    process.argv.includes("--studio-native")
  ) {
    const { runJoinedStudioBridge } = await import("./lib/joined-studio-bridge.mjs");
    // Accounts with no website, for the Create-from-prompt scenarios.
    const createAccounts = {
      desktop: { ok: await seed(14), fail: await seed(15) },
      mobile: { ok: await seed(16), fail: await seed(17) },
      landing: { desktop: await seed(18), mobile: await seed(19) },
      inspiration: { desktop: await seed(20), mobile: await seed(21) },
      reload: {
        // One outcome per width: the shared fixture pool has no room for all four.
        desktop: { generated: await seed(22) },
        mobile: { overdue: await seed(23) },
      },
    };
    await runJoinedStudioBridge({
      createAccounts,
      db,
      escapedHtml,
      marker: ESCAPE_FIXTURE_MARKER,
      mf,
      fixtureOrigin: origin,
      account: G,
      accountRef: prodGRef,
      projectId: prodProject.id,
      manifestSha256: createHashForFixture(releaseManifest),
      native: process.argv.includes("--studio-native"),
    });
  }
  if (rollingProduction) {
    const account = await seed(30);
    const another = await seed(31);
    const boundRef = (
      await (
        await request(account, "/api/workspace/account-binding", { headers: productionHeaders })
      ).json()
    ).accountRef;
    const mockBefore = await (await mf.dispatchFetch(origin + "/__fixture/mock-calls")).json();
    const call = (path, method = "GET", body, on = false, identity = account, ref = boundRef) =>
      request(identity, path, {
        method,
        body,
        ref,
        headers: { ...productionHeaders, ...(on ? { "X-Fixture-Rolling": "on" } : {}) },
      });
    assert.deepEqual(
      await (await call("/api/workspace/rolling-capability", "GET", undefined, true)).json(),
      { available: false, writeAllowed: false },
    );
    const created = await call("/api/projects", "POST", {
      operationId: crypto.randomUUID(),
      title: "Synthetic rolling",
      brief: "Synthetic",
    });
    assert.equal(created.status, 201);
    const rollingPath = "/api/projects/" + (await created.json()).project.id;
    const original = await call(rollingPath + "/draft", "POST", {
      operationId: crypto.randomUUID(),
      baseRevisionId: null,
      draftVersion: 0,
      document: { documentContractVersion: 1, html },
    });
    assert.equal(original.status, 200);
    const savedHead = await original.json();
    await db.batch((await rollingAutosaveSchema()).map((q) => db.prepare(q)));
    const actualSchema = await db.prepare(productionSchemaQuery).all();
    assert.equal(
      await productionSchemaDigest(actualSchema.results),
      rollingPins.rollingSchemaSha256,
    );
    assert.deepEqual(await (await call("/api/workspace/rolling-capability")).json(), {
      available: true,
      writeAllowed: false,
    });
    const working = {
      operationId: crypto.randomUUID(),
      baseRevisionId: savedHead.revisionId,
      draftVersion: 1,
      expectedToken: null,
      document: { documentContractVersion: 1, html: "<html><body>Working copy</body></html>" },
    };
    assert.equal((await call(rollingPath + "/rolling-draft", "PUT", working)).status, 409);
    const put = await call(rollingPath + "/rolling-draft", "PUT", working, true);
    assert.equal(put.status, 200);
    reportMeter("rolling-first-write", put);
    const next = {
      ...working,
      operationId: crypto.randomUUID(),
      expectedToken: working.operationId,
      document: { ...working.document, html: "<html><body>Latest working copy</body></html>" },
    };
    const replace = await call(rollingPath + "/rolling-draft", "PUT", next, true);
    assert.equal(replace.status, 200);
    reportMeter("rolling-replace", replace);
    const replay = await call(rollingPath + "/rolling-draft", "PUT", next, true);
    assert.equal(replay.status, 200);
    reportMeter("rolling-current-replay", replay);
    assert.equal(
      (await db.prepare("SELECT accepted_writes FROM workspace_rolling_daily_budget").first())
        .accepted_writes,
      2,
    );
    await db.prepare("UPDATE workspace_rolling_daily_budget SET accepted_writes=500").run();
    const atCap = await call(
      rollingPath + "/rolling-draft",
      "PUT",
      { ...next, operationId: crypto.randomUUID(), expectedToken: next.operationId },
      true,
    );
    assert.equal(atCap.status, 429);
    reportMeter("rolling-cap-refusal", atCap);
    const current = await call(rollingPath + "/rolling-draft");
    assert.equal(current.status, 200);
    reportMeter("rolling-read-paused", current);
    assert.equal((await current.json()).rolling.html, next.document.html);
    const otherRef = (
      await (
        await request(another, "/api/workspace/account-binding", { headers: productionHeaders })
      ).json()
    ).accountRef;
    assert.equal(
      (await call(rollingPath + "/rolling-draft", "GET", undefined, true, another, otherRef))
        .status,
      404,
    );
    const promote = await call(rollingPath + "/rolling-draft/promote", "POST", {
      ...next,
      operationId: crypto.randomUUID(),
      expectedToken: next.operationId,
    });
    assert.equal(promote.status, 200);
    reportMeter("rolling-explicit-promotion-paused", promote);
    assert.equal((await promote.json()).draftVersion, 2);
    assert.equal(
      (await (await call(rollingPath)).json()).project.revision.html,
      next.document.html,
    );
    assert.equal(
      (await db.prepare("SELECT accepted_writes FROM workspace_rolling_daily_budget").first())
        .accepted_writes,
      500,
    );
    assert.deepEqual(await (await call(rollingPath + "/rolling-draft")).json(), { rolling: null });
    assert.equal(
      await (await mf.dispatchFetch(origin + "/__fixture/mock-calls")).json(),
      mockBefore,
    );
    console.log(
      "PASS actual production-composed rolling compatibility, genuine D1 exact schema, shared cap, owner isolation, pause recovery and promotion; no inference",
    );
    if (rollingNative) {
      // New synthetic fixture after the explicit cap test; reset only this
      // disposable test database counter, never a production database.
      await db.prepare("UPDATE workspace_rolling_daily_budget SET accepted_writes=1").run();
      const nativeAccount = await seed(32);
      const nativeRef = (
        await (
          await request(nativeAccount, "/api/workspace/account-binding", {
            headers: productionHeaders,
          })
        ).json()
      ).accountRef;
      const ncall = (path, method = "GET", body) =>
        request(nativeAccount, path, { method, body, ref: nativeRef, headers: productionHeaders });
      const ncreated = await ncall("/api/projects", "POST", {
        operationId: crypto.randomUUID(),
        title: "Rolling native",
        brief: "Synthetic",
      });
      assert.equal(ncreated.status, 201);
      const nativeId = (await ncreated.json()).project.id;
      const nsaved = await ncall("/api/projects/" + nativeId + "/draft", "POST", {
        operationId: crypto.randomUUID(),
        baseRevisionId: null,
        draftVersion: 0,
        document: { documentContractVersion: 1, html },
      });
      assert.equal(nsaved.status, 200);
      const { runJoinedStudioBridge } = await import("./lib/joined-studio-bridge.mjs");
      await runJoinedStudioBridge({
        mf,
        fixtureOrigin: origin,
        account: nativeAccount,
        accountRef: nativeRef,
        projectId: nativeId,
        manifestSha256: createHashForFixture(releaseManifest),
        db,
        native: true,
        rollingOnly: true,
      });
    }
  }
  if (metadataNative) {
    await db.batch((await projectMetadataSchema()).map((q) => db.prepare(q)));
    assert.equal(
      await productionSchemaDigest((await db.prepare(productionSchemaQuery).all()).results),
      metadataPins.base,
    );
    const { runJoinedStudioBridge } = await import("./lib/joined-studio-bridge.mjs");
    await runJoinedStudioBridge({
      mf,
      fixtureOrigin: origin,
      account: G,
      accountRef: prodGRef,
      projectId: prodProject.id,
      manifestSha256: createHashForFixture(releaseManifest),
      db,
      native: true,
      metadataOnly: true,
    });
  }
  const beforeRollback = await replaySnapshot();
  for (const [path, method] of [
    ["/api/generate", "POST"],
    ["/api/publish", "POST"],
    ["/api/references", "POST"],
    ["/api/projects", "GET"],
    ["/api/workspace/quota", "GET"],
  ]) {
    const response = await request(H, path, {
      method,
      headers: {
        "X-Fixture-Rollback": "1",
        Authorization: "Bearer fixture-pilot-bearer-not-a-real-secret",
      },
      ...(method === "POST" ? { body: { prompt: "Must not launch" } } : {}),
    });
    assert.equal(response.status, 503, path);
  }
  const rollbackConfig = await request(H, "/api/studio/config", {
    headers: { "X-Fixture-Rollback": "1" },
  });
  assert.deepEqual(await rollbackConfig.json(), { workspaceMountEnabled: false });
  assert.deepEqual(await replaySnapshot(), beforeRollback);
  console.log(
    "PASS compatible flag-off rollback on populated real D1 refuses legacy bearer generation and private routes without debit or provider call",
  );
  console.log(
    "PASS mounted actual Worker candidate: auth, no bearer/guest/publishing bypass, JSON/NDJSON, D1 Save/reopen/edit/History, account isolation and quota projection transport; canonical D1 fixture with mock provider only",
  );
} finally {
  await mf.dispose();
  await rm(root, { recursive: true, force: true });
}
