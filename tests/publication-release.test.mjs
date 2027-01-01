// Publishing as released (#62): the default Studio Worker, the deployer Worker
// and the reviewed production schema, joined over SQLite and a fake Cloudflare.
// Synthetic accounts and pages only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { digestToken } from "../src/auth/session.mjs";
import { BADGE_HTML } from "../src/badge.mjs";
import { prepareNewSavedFavicon, buildConfirmedV1FaviconExport } from "../public/v1-favicon.mjs";
import { repairDocument } from "../public/design.js";
import {
  LAUNCH_LIMITS,
  PUBLISHING_CRON,
  SITES_ORIGIN,
  publishingPorts,
  runPublishingSchedule,
} from "../src/publication-release.mjs";
import { artifactDigest, SCHEMA_PROJECTION } from "../src/publication.mjs";
import deployer from "../src/sites-deployer.mjs";
import { MAX_STATIC_SITES, SCHEMA_STATIC } from "../src/static-sites.mjs";
import worker from "../src/worker.mjs";
import {
  RELEASE_WORKSPACE_ASSETS as release,
  productionWorkspaceRoute,
} from "../src/workspace-production-router.mjs";
import { createHash } from "node:crypto";
import { workspacePublicationSchema } from "../src/workspace/publication.mjs";
import {
  productionSchemaDigest,
  productionSchemaQuery,
} from "../src/workspace/schema-attestation.mjs";
import { ACCOUNT, ORIGIN, TOKEN, cloud, d1 as shim, world } from "./fixtures/static-cloud.mjs";

const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const production = JSON.parse(read("tests/fixtures/workspace-production-schema.json"));
const migration = read("migrations/0013_publication.sql");
const studio = "https://studio.example.invalid";
const uid = () => crypto.randomUUID();
const token = Buffer.alloc(32, 1).toString("base64url");
const PAGE = (text) => `<!doctype html><html><body><h1>${text}</h1></body></html>`;

const load = (sql, rows) => {
  for (const type of ["table", "index", "trigger"])
    for (const row of rows) if (row.type === type) sql.exec(row.sql);
};
// D1 also runs a statement that was never bound.
const d1 = (sql) => {
  const inner = shim(sql);
  const db = {
    batch: inner.batch,
    prepare(query) {
      const statement = inner.prepare(query);
      return { ...statement.bind(), bind: statement.bind };
    },
    withSession: () => db,
  };
  return db;
};

async function released(t, { migrated = true, flag = "on" } = {}) {
  const sql = new DatabaseSync(":memory:");
  const receipts = new DatabaseSync(":memory:");
  t.after(() => (sql.close(), receipts.close()));
  load(sql, production.rows);
  load(receipts, production.receiptRows);
  sql.exec("PRAGMA foreign_keys=ON");
  if (migrated) sql.exec(migration);
  const [owner, project, revision] = [uid(), uid(), uid()];
  const now = Date.now();
  sql
    .prepare("INSERT INTO auth_accounts VALUES (?,'https://accounts.google.com','synthetic',1)")
    .run(owner);
  const digest = await digestToken(token);
  sql.prepare("INSERT INTO auth_account_sessions VALUES (?,?,?,0)").run(digest, owner, now + 6e5);
  sql
    .prepare(
      "INSERT INTO public_oauth_challenges(intent,browser_digest,issued_at,expires_at) VALUES ('i','b',?,?)",
    )
    .run(now - 1000, now + 1000);
  sql
    .prepare("INSERT INTO public_oauth_flows VALUES ('s','i','p','b','','',?,?,2)")
    .run(now - 1000, now + 1000);
  sql.prepare("INSERT INTO public_oauth_session_links VALUES ('s',?)").run(digest);
  sql
    .prepare(
      "INSERT INTO workspace_projects(id,owner,title,brief,input_version,updated_at) VALUES (?,?,'Cafe','{}',1,?)",
    )
    .run(project, owner, now);
  const save = (html, id = uid()) => {
    sql
      .prepare("INSERT INTO workspace_revisions VALUES (?,?,?,NULL,?,?,?)")
      .run(
        id,
        project,
        owner,
        "0".repeat(64),
        JSON.stringify({ documentContractVersion: 1, html }),
        now,
      );
    return id;
  };
  save(PAGE("One"), revision);
  // The identity rows the reviewed cutover wrote.
  const protectedId = uid();
  const authority = [release.sourceId, release.incarnation, protectedId];
  sql.prepare("INSERT INTO deployment_identity VALUES (1,?,1)").run(release.sourceId);
  for (const target of [sql, receipts])
    target.prepare("INSERT INTO workspace_erasure_authority VALUES (1,?,?,?)").run(...authority);
  receipts
    .prepare(
      "INSERT INTO workspace_lifecycle_control(singleton,source_id,frozen,role) VALUES (1,?,0,'workspace_receipt_ledger')",
    )
    .run(release.sourceId);
  const db = d1(sql);
  const w = world();
  const c = cloud();
  const env = {
    WORKSPACE_MOUNT_ENABLED: "true",
    WORKSPACE_RELEASE_READY: "true",
    GOOGLE_AUTH_MODE: "public",
    PUBLIC_GOOGLE_AUTH_ENABLED: "true",
    STUDIO_ORIGIN: studio,
    WORKSPACE_ACCOUNT_REF_KEY: "0123456789abcdef".repeat(4),
    WORKSPACE_PUBLISHING: flag,
    AI: { run() {} },
    ASSETS: {
      fetch: async (request) =>
        new Response(read("public" + new URL(request.url).pathname), {
          headers: { "Content-Type": "application/json" },
        }),
    },
    DB: db,
    WORKSPACE_CLOSURE_LEDGER: d1(receipts),
    PUBLIC_SITES: w.db,
  };
  w.db.batch = d1(w.sqlite).batch;
  const real = globalThis.fetch;
  globalThis.fetch = (url, init) => c.fetch(String(url).replace(SITES_ORIGIN, ORIGIN), init);
  t.after(() => (globalThis.fetch = real));
  const cookie = "__Host-liveward_session=" + token;
  const send = (path, body, headers = {}) =>
    worker.fetch(
      new Request(studio + path, {
        method: body ? "POST" : "GET",
        headers: {
          Cookie: cookie,
          Origin: studio,
          "Content-Type": "application/json",
          "X-Liveward-Mutation": "1",
          ...headers,
        },
        ...(body && { body: JSON.stringify(body) }),
      }),
      env,
    );
  let ref;
  const call = async (path = "", body) => {
    ref ??= (await (await send("/api/workspace/account-binding")).json()).accountRef;
    const res = await send("/api/projects/" + project + "/publication" + path, body, {
      "X-Liveward-Account-Ref": ref,
    });
    return { code: res.status, ...(await res.json()) };
  };
  let minute = 0;
  const deployerEnv = {
    PUBLIC_SITES: w.db,
    CLOUDFLARE_ACCOUNT_ID: ACCOUNT,
    SITES_DEPLOY_TOKEN: TOKEN,
  };
  const tick = async (n = 6) => {
    for (let i = 0; i < n; i++, minute++) {
      const event = { cron: PUBLISHING_CRON, scheduledTime: minute * 60000 };
      await worker.scheduled(event, env);
      await deployer.scheduled(event, deployerEnv);
    }
  };
  const visit = async (name) => {
    const res = await c.fetch(ORIGIN + "/" + name + "/");
    return res.status === 200 ? res.text() : res.status;
  };
  const publish = async (revisionId, expectedEpoch, address) => {
    const review = await call("/review", { revisionId });
    assert.equal(review.code, 200, JSON.stringify(review));
    return {
      html: review.html,
      ...(await call("", {
        operationId: uid(),
        kind: "publish",
        expectedEpoch,
        revisionId,
        digest: review.digest,
        ...(address && { address }),
      })),
    };
  };
  const enabled = async () =>
    (await (await send("/api/studio/publishing-config")).json()).publishingEnabled;
  return {
    sql,
    env,
    w,
    c,
    project,
    revision,
    save,
    send,
    call,
    tick,
    visit,
    publish,
    enabled,
    deployerEnv,
  };
}

test("the migration files are the reviewed schema, and the release pins the result", async (t) => {
  assert.equal(migration, workspacePublicationSchema.map((s) => s + ";\n").join(""));
  assert.equal(
    read("public-sites-migrations/0001_public_sites.sql"),
    (SCHEMA_PROJECTION + SCHEMA_STATIC).trimStart(),
  );
  const { sql } = await released(t);
  const rows = sql.prepare(productionSchemaQuery).all();
  assert.equal(await productionSchemaDigest(rows), release.publishingSchemaSha256);
  // The way back leaves exactly the schema that was there before.
  sql.exec(read("docs/sql/0013_publication.undo.sql"));
  assert.equal(
    await productionSchemaDigest(sql.prepare(productionSchemaQuery).all()),
    release.schemaSha256,
  );
});

test("a saved website is published, updated and unpublished through both released Workers", async (t) => {
  const f = await released(t);
  assert.equal(await f.enabled(), true);
  assert.equal((await f.call()).site.status, "not_published");
  const first = await f.publish(f.revision, 0, "sunrise-cafe");
  assert.equal(first.code, 202, JSON.stringify(first));
  assert.equal(first.site.url, SITES_ORIGIN + "/sunrise-cafe/");
  assert.equal(first.site.status, "publishing", "never Live before the address was checked");
  assert.deepEqual(first.site.slots, { used: 1, limit: 1 });
  await f.tick();
  assert.equal((await f.call()).site.status, "live");
  assert.equal(await f.visit("sunrise-cafe"), first.html);
  assert.ok(first.html.includes(BADGE_HTML), "Free sites carry the Liveward line");

  const update = await f.publish(f.save(PAGE("Two")), 1);
  assert.match(await f.visit("sunrise-cafe"), /One/, "the old page stays until the new one is up");
  await f.tick();
  assert.equal((await f.call()).site.status, "live");
  assert.equal(await f.visit("sunrise-cafe"), update.html);

  const gone = await f.call("", { operationId: uid(), kind: "unpublish", expectedEpoch: 2 });
  assert.equal(gone.site.status, "removing");
  await f.tick();
  assert.equal((await f.call()).site.status, "unpublished");
  assert.equal(await f.visit("sunrise-cafe"), 404);
});

test("pausing hides publishing but finishes an accepted removal", async (t) => {
  const f = await released(t);
  await f.publish(f.revision, 0, "sunrise-cafe");
  await f.tick();
  await f.call("", { operationId: uid(), kind: "unpublish", expectedEpoch: 1 });
  f.env.WORKSPACE_PUBLISHING = "paused";
  assert.equal(await f.enabled(), false);
  assert.equal((await f.call()).code, 404);
  await f.tick();
  assert.equal(await f.visit("sunrise-cafe"), 404);
  assert.equal(f.sql.prepare("SELECT served_state s FROM publications").get().s, "revoked");
});

test("the founder setting takes a site down for good", async (t) => {
  const f = await released(t);
  await f.publish(f.revision, 0, "sunrise-cafe");
  await f.tick();
  f.env.PUBLISHING_TAKEDOWNS = "unknown-name, Sunrise-Cafe";
  await f.tick();
  assert.equal(await f.visit("sunrise-cafe"), 404);
  assert.equal((await f.call()).site.status, "taken_down");
  delete f.env.PUBLISHING_TAKEDOWNS;
  await f.tick();
  assert.equal(await f.visit("sunrise-cafe"), 404);
});

test("without the switch, the schema or the site database, publishing stays off and drafts work", async (t) => {
  const off = await released(t, { flag: "off" });
  assert.equal(await off.enabled(), false);
  assert.equal((await off.call()).code, 404);
  assert.equal(
    await runPublishingSchedule({ scheduledTime: 0 }, { WORKSPACE_PUBLISHING: "off" }),
    null,
  );
  // Released before the database change: the workspace keeps working.
  const early = await released(t, { migrated: false });
  assert.equal((await early.call()).code, 404);
  assert.equal((await early.send("/api/workspace/account-binding")).status, 200);
  // Any other schema is refused, as before.
  early.sql.exec("CREATE TABLE extra (id)");
  assert.equal((await early.send("/api/workspace/account-binding")).status, 503);

  const unbound = await released(t);
  delete unbound.env.PUBLIC_SITES;
  assert.equal(await unbound.enabled(), false);
  assert.equal((await unbound.call()).code, 404);
  assert.equal(publishingPorts({ DB: unbound.env.DB, PUBLIC_SITES: unbound.env.DB }), null);
  await assert.rejects(worker.scheduled({ cron: PUBLISHING_CRON, scheduledTime: 0 }, unbound.env));
});

test("the publisher does nothing without its key, and capacity fits one deploy", async (t) => {
  const f = await released(t);
  await f.publish(f.revision, 0, "sunrise-cafe");
  await deployer.scheduled({ scheduledTime: 0 }, { ...f.deployerEnv, SITES_DEPLOY_TOKEN: "" });
  assert.equal(f.c.calls.length, 0);
  assert.ok(LAUNCH_LIMITS.totalSites < MAX_STATIC_SITES);
});

test("released guarded publication ports include saved-v1 favicon without changing legacy or private state", async (t) => {
  const f = await released(t);
  const source =
    "<!doctype html><html><head><title>Orchard</title></head><body><h1>Orchard</h1></body></html>";
  const marked = await prepareNewSavedFavicon(source, { siteName: "Orchard" });
  const revision = f.save(marked);
  const download = buildConfirmedV1FaviconExport({
    expectedRevisionId: revision,
    revision: { id: "rev-" + revision, documentContractVersion: 1, html: marked },
    repair: repairDocument,
  });
  const icon = (html) => html.match(/data:image\/png;base64,[A-Za-z0-9+/=]+/)?.[0];
  const review = await f.call("/review", { revisionId: revision });
  assert.equal(review.code, 200, JSON.stringify(review));
  assert.equal(download.favicon, "embedded");
  assert.equal(icon(review.html), icon(download.html));
  assert.equal(review.digest, await artifactDigest(review.html));
  assert.equal(review.html.split(BADGE_HTML).length - 1, 1);
  assert.equal(review.html.includes("liveward-favicon-v1"), false);
  const out = await f.publish(revision, 0, "orchard-fixture");
  assert.equal(out.code, 202, JSON.stringify(out));
  await f.tick();
  assert.equal(await f.visit("orchard-fixture"), review.html);
  assert.equal((await f.call()).site.status, "live");
  const privateRevision = f.save(marked.replace("<h1>Orchard</h1>", "<h1>Private</h1>"));
  const privateReview = await f.call("/review", { revisionId: privateRevision });
  assert.equal(privateReview.code, 200);
  assert.notEqual(privateReview.digest, review.digest);
  assert.equal(await f.visit("orchard-fixture"), review.html);
  const defaultLegacy = await f.call("/review", { revisionId: f.revision });
  assert.equal(defaultLegacy.code, 200);
  assert.equal(icon(defaultLegacy.html), undefined);
  const none = f.save(await prepareNewSavedFavicon(source, { mode: "none" }));
  const noneReview = await f.call("/review", { revisionId: none });
  assert.equal(noneReview.code, 200);
  assert.equal(icon(noneReview.html), undefined);
  assert.equal(noneReview.html.includes("liveward-favicon-v1"), false);
  assert.equal(await f.visit("orchard-fixture"), review.html);
});

test("rolling compatibility on actual publication schema keeps writes paused but recovers and promotes exact owner copy", async (t) => {
  const f = await released(t);
  const desc = {
    ...release,
    manifestSha256: createHash("sha256")
      .update(read("public/workspace-runtime/manifest.json"))
      .digest("hex"),
    rollingSchemaSha256: "61b5485be4bceea9bec929660354d7e7b929d0b25f55f7985ab74b2cafcfb234",
    rollingPublishingSchemaSha256:
      "2c221ac6d22df6715844e3576c2c3bf6ecace55cb6578ca6fbbef81b8ebf67e0",
  };
  let ref;
  const send = async (path, method = "GET", body, refOverride = ref) => {
    const response = await productionWorkspaceRoute(
      new Request(studio + path, {
        method,
        headers: {
          Cookie: "__Host-liveward_session=" + token,
          Origin: studio,
          ...(refOverride ? { "X-Liveward-Account-Ref": refOverride } : {}),
          ...(method === "GET"
            ? {}
            : { "X-Liveward-Mutation": "1", "Content-Type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
      f.env,
      { release: desc },
    );
    return { code: response.status, body: await response.json() };
  };
  ref = (await send("/api/workspace/account-binding")).body.accountRef;
  assert.match(ref, /^w1_/);
  assert.deepEqual((await send("/api/workspace/rolling-capability")).body, {
    available: false,
    writeAllowed: false,
  });
  const created = await send("/api/projects", "POST", {
    operationId: uid(),
    title: "Rolling fixture",
    brief: "Synthetic private",
  });
  assert.equal(created.code, 201);
  const path = "/api/projects/" + created.body.project.id;
  const first = await send(path + "/draft", "POST", {
    operationId: uid(),
    baseRevisionId: null,
    draftVersion: 0,
    document: { documentContractVersion: 1, html: PAGE("Before migration") },
  });
  assert.equal(first.code, 200);
  const head = first.body;
  f.sql.exec(
    read("local-production-review/migration-draft/workspace-rolling-autosave.proposed.sql"),
  );
  assert.deepEqual((await send("/api/workspace/rolling-capability")).body, {
    available: true,
    writeAllowed: false,
  });
  assert.equal(
    (await send("/api/workspace/rolling-capability", "GET", undefined, "w1_" + "B".repeat(43)))
      .code,
    409,
  );
  const working = {
    operationId: uid(),
    baseRevisionId: head.revisionId,
    draftVersion: 1,
    expectedToken: null,
    document: { documentContractVersion: 1, html: PAGE("Working") },
  };
  assert.deepEqual(await send(path + "/rolling-draft", "PUT", working), {
    code: 409,
    body: { error: "rolling_paused" },
  });
  f.env.WORKSPACE_ROLLING_AUTOSAVE = "on";
  const stored = await send(path + "/rolling-draft", "PUT", working);
  assert.equal(stored.code, 200);
  assert.equal(stored.body.token, working.operationId);
  f.sql.exec("UPDATE workspace_rolling_daily_budget SET accepted_writes=500");
  assert.deepEqual(
    await send(path + "/rolling-draft", "PUT", {
      ...working,
      operationId: uid(),
      expectedToken: working.operationId,
    }),
    { code: 429, body: { error: "rolling_limit" } },
  );
  assert.deepEqual(
    await send(path + "/rolling-draft", "PUT", working),
    stored,
    "current receipt replay at cap",
  );
  f.env.WORKSPACE_ROLLING_AUTOSAVE = "off";
  assert.deepEqual((await send("/api/workspace/rolling-capability")).body, {
    available: true,
    writeAllowed: false,
  });
  assert.deepEqual(
    await send(path + "/rolling-draft", "PUT", {
      ...working,
      operationId: uid(),
      expectedToken: working.operationId,
    }),
    { code: 409, body: { error: "rolling_paused" } },
  );
  assert.equal((await send(path + "/rolling-draft")).body.rolling.html, PAGE("Working"));
  const ordinary = await send(path + "/draft", "POST", {
    operationId: uid(),
    baseRevisionId: head.revisionId,
    draftVersion: 1,
    document: working.document,
  });
  assert.equal(ordinary.code, 409);
  const promoted = await send(path + "/rolling-draft/promote", "POST", {
    ...working,
    operationId: uid(),
    expectedToken: working.operationId,
  });
  assert.equal(promoted.code, 200);
  assert.equal(promoted.body.draftVersion, 2);
  assert.deepEqual((await send(path + "/rolling-draft")).body, { rolling: null });
  assert.equal((await send(path)).body.project.revision.html, PAGE("Working"));
});
