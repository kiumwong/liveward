import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { googleAccountSchema } from "../src/auth/google-account-store.mjs";
import { publicOAuthSchema } from "../src/auth/public-oauth-allocation.mjs";
import { publicCallbackSchema } from "../src/auth/public-oauth-callback-store.mjs";
import { publicClosureSchema } from "../src/auth/public-account-closure.mjs";
import { digestToken } from "../src/auth/session.mjs";
import { createPageBuilder } from "../src/public-page.mjs";
import { runDeployerStep, runStudioPublicationStep } from "../src/publication-schedule.mjs";
import { siteServing } from "../src/static-sites.mjs";
import { createWorkspaceAccountBinding } from "../src/workspace/account-binding.mjs";
import { createPublicationHttp } from "../src/workspace/publication-http.mjs";
import {
  createWorkspacePublisher,
  d1Adapter,
  workspacePublicationSchema,
} from "../src/workspace/publication.mjs";
import { sectionRevisionSchema } from "./fixtures/section-revisions-schema.mjs";
import { args, cloud, d1, ORIGIN, world } from "./fixtures/static-cloud.mjs";
import { workspaceSchema } from "./fixtures/workspace-d1-schema.mjs";

// Signed-in requests, schedule, core and static hosting joined, offline: the
// real handlers over SQLite and a fake Cloudflare.

const studio = "https://studio.example.invalid";
const uid = () => crypto.randomUUID();
const token = (n) => Buffer.alloc(32, n).toString("base64url");
const MINUTE = 60000;
const badge = (html, plan) =>
  plan === "free" ? html.replace("</body>", "<p>Made with Liveward</p></body>") : html;

async function fixture(t) {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec("PRAGMA foreign_keys=ON");
  for (const statement of [
    ...googleAccountSchema,
    ...publicOAuthSchema,
    ...publicCallbackSchema,
    ...workspaceSchema,
    ...sectionRevisionSchema,
    ...workspacePublicationSchema,
  ])
    sql.exec(statement);
  sql.exec(publicClosureSchema[0]);
  const w = world();
  const c = cloud();
  const db = d1(sql);
  const now = Date.now();
  const [a, b] = [uid(), uid()];
  const plans = { [a]: "free", [b]: "pro" };
  for (const [n, owner] of [
    [1, a],
    [2, b],
  ]) {
    const digest = await digestToken(token(n));
    sql
      .prepare("INSERT INTO auth_accounts VALUES (?,'https://accounts.google.com',?,1)")
      .run(owner, owner);
    sql.prepare("INSERT INTO auth_account_sessions VALUES (?,?,?,0)").run(digest, owner, now + 6e4);
    sql
      .prepare("INSERT INTO public_oauth_flows VALUES (?,?,?,?,'','',?,?,2)")
      .run("state-" + n, "c-" + n, "p-" + n, "b-" + n, now - 1000, now + 1000);
    sql.prepare("INSERT INTO public_oauth_session_links VALUES (?,?)").run("state-" + n, digest);
  }
  const project = (owner, html) => {
    const [id, rev] = [uid(), uid()];
    sql
      .prepare("INSERT INTO workspace_projects VALUES (?,?,'Cafe','brief',1,?,NULL,0)")
      .run(id, owner, now);
    revision(id, owner, html, rev);
    return { id, rev };
  };
  const revision = (id, owner, html, rev = uid()) => {
    const content = JSON.stringify({ documentContractVersion: 1, html });
    sql
      .prepare("INSERT INTO workspace_revisions VALUES (?,?,?,NULL,?,?,?)")
      .run(rev, id, owner, "0".repeat(64), content, now);
    return rev;
  };
  const check = (site) => siteServing(w.db, site);
  const accountBinding = await createWorkspaceAccountBinding({
    mode: "test",
    db,
    key: new Uint8Array(32).fill(7),
  });
  const options = {
    mode: "test",
    studioOrigin: studio,
    sitesOrigin: ORIGIN,
    accountBinding,
    bindPublisher: (expectedAccountId) =>
      createWorkspacePublisher({
        db,
        projection: w.db,
        build: createPageBuilder({ planOf: async (owner) => plans[owner], badge }),
        limits: async (owner) => ({ accountSites: plans[owner] === "pro" ? 5 : 1, totalSites: 20 }),
        check,
        expectedAccountId,
      }),
  };
  const handle = createPublicationHttp(options);
  const cookie = (n) => "__Host-liveward_session=" + token(n);
  const refs = {};
  for (const n of [1, 2]) refs[n] = (await accountBinding(cookie(n))).accountRef;
  const send = (n, id, path = "", body, { headers = {}, method } = {}) =>
    handle(
      new Request(studio + "/api/projects/" + id + "/publication" + path, {
        method: method ?? (body === undefined ? "GET" : "POST"),
        headers: {
          Cookie: cookie(n),
          Origin: studio,
          "Content-Type": "application/json",
          "X-Liveward-Mutation": "1",
          "X-Liveward-Account-Ref": refs[n],
          ...headers,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
  let minute = 0;
  const steps = { db: d1Adapter(db), projection: d1Adapter(w.db), check };
  return {
    sql,
    w,
    a,
    b,
    plans,
    options,
    project,
    revision,
    refs,
    send,
    async call(...input) {
      const res = await send(...input);
      return { code: res.status, ...(await res.json()) };
    },
    // Three minutes of both schedules: every Studio step and every deployer step.
    async tick() {
      const out = [];
      for (let i = 0; i < 3; i++, minute++) {
        out.push(await runStudioPublicationStep(minute * MINUTE, steps));
        out.push(await runDeployerStep(minute * MINUTE, args(w, c)));
      }
      return out;
    },
    visit: async (url) => {
      const res = await c.fetch(url);
      return res.status === 200 ? res.text() : res.status;
    },
  };
}

const HTML = (text) => `<html><body><h1>${text}</h1><script>x()</script></body></html>`;

test("review, publish, update and unpublish through the owner requests and the schedule", async (t) => {
  const f = await fixture(t);
  const { id, rev } = f.project(f.a, HTML("One"));
  assert.equal((await f.call(1, id)).site.status, "not_published");

  const page = await f.call(1, id, "/review", { revisionId: rev });
  assert.equal(page.code, 200);
  assert.equal(
    page.html,
    "<!doctype html><html><body><h1>One</h1><p>Made with Liveward</p></body></html>",
    "repaired, complete and carrying the Free line",
  );
  const publish = {
    operationId: uid(),
    kind: "publish",
    expectedEpoch: 0,
    revisionId: rev,
    digest: page.digest,
    address: "sunrise-cafe",
  };
  assert.deepEqual(await f.call(1, id, "/operations/" + publish.operationId), {
    code: 200,
    recorded: false,
  });
  const out = await f.call(1, id, "", publish);
  assert.equal(out.code, 202);
  assert.deepEqual(
    [out.operation.id, out.operation.status, out.site.status, out.site.url],
    [publish.operationId, "applied", "publishing", ORIGIN + "/sunrise-cafe/"],
  );
  await f.tick();
  await f.tick();
  assert.equal((await f.call(1, id)).site.status, "live");
  assert.equal(await f.visit(out.site.url), page.html, "exactly what was reviewed");
  // A retry of the same operation changes nothing.
  assert.equal((await f.call(1, id, "", publish)).operation.epoch, 1);
  assert.deepEqual(await f.call(1, id, "/operations/" + publish.operationId), {
    code: 200,
    recorded: true,
    kind: "publish",
    epoch: 1,
    status: "applied",
  });

  // Moving to a paid plan changes the next publish only.
  f.plans[f.a] = "pro";
  const next = f.revision(id, f.a, HTML("Two"));
  const review = await f.call(1, id, "/review", { revisionId: next });
  assert.doesNotMatch(review.html, /Made with/);
  const update = {
    operationId: uid(),
    kind: "publish",
    expectedEpoch: 1,
    revisionId: next,
    digest: review.digest,
  };
  assert.equal((await f.call(1, id, "", update)).site.status, "updating");
  assert.match(await f.visit(out.site.url), /One/);
  await f.tick();
  await f.tick();
  assert.equal(await f.visit(out.site.url), review.html);

  const removal = { operationId: uid(), kind: "unpublish", expectedEpoch: 2 };
  assert.equal((await f.call(1, id, "", removal)).site.status, "removing");
  await f.tick();
  await f.tick();
  assert.equal((await f.call(1, id)).site.status, "unpublished");
  assert.equal(await f.visit(out.site.url), 404);
});

test("requests are refused outside the signed-in, same-origin, displayed account", async (t) => {
  const f = await fixture(t);
  const { id, rev } = f.project(f.a, HTML("One"));
  const { digest } = await f.call(1, id, "/review", { revisionId: rev });
  const publish = {
    operationId: uid(),
    kind: "publish",
    expectedEpoch: 0,
    revisionId: rev,
    digest,
    address: "sunrise-cafe",
  };
  const refused = async (code, error, ...input) => {
    const res = await f.send(...input);
    assert.deepEqual([res.status, (await res.json()).error], [code, error]);
    assert.equal(res.headers.get("Cache-Control"), "no-store, private");
  };
  const h = (headers) => ({ headers });
  // Another account: the same answer as a project that doesn't exist.
  await refused(404, "not_found", 2, id, "", publish);
  await refused(404, "not_found", 2, id);
  await refused(404, "not_found", 2, id, "/review", { revisionId: rev });
  await refused(404, "not_found", 1, uid(), "", publish);
  await refused(
    409,
    "session_changed",
    1,
    id,
    "",
    publish,
    h({ "X-Liveward-Account-Ref": f.refs[2] }),
  );
  await refused(401, "session_ended", 1, id, "", publish, h({ Cookie: "" }));
  await refused(403, "forbidden", 1, id, "", publish, h({ Origin: "https://evil.example" }));
  await refused(403, "forbidden", 1, id, "", publish, h({ "X-Liveward-Mutation": "0" }));
  await refused(403, "forbidden", 1, id, "", publish, h({ Authorization: "Bearer x" }));
  await refused(405, "method_not_allowed", 1, id, "/review");
  await refused(405, "method_not_allowed", 1, id, "", publish, { method: "PUT" });
  await refused(404, "not_found", 1, "not-an-id");
  for (const bad of [
    null,
    [],
    { ...publish, owner: f.a },
    { ...publish, limits: { accountSites: 99, totalSites: 99 } },
    { ...publish, plan: "pro" },
    { ...publish, operationId: "short" },
    { ...publish, kind: "takedown" },
    { ...publish, digest: undefined },
    { ...publish, expectedEpoch: "0" },
    { operationId: uid(), kind: "unpublish", expectedEpoch: 0, address: "x-y-z" },
  ]) {
    const res = await f.send(1, id, "", bad);
    assert.equal(res.status, 400, JSON.stringify(bad));
  }
  await refused(400, "invalid_request", 1, id, "", { ...publish, address: "a".repeat(5000) });
  await refused(422, "invalid_address", 1, id, "", { ...publish, address: "www" });
  await refused(409, "review_changed", 1, id, "", { ...publish, digest: "0".repeat(64) });
  await refused(409, "not_published", 1, id, "", {
    operationId: uid(),
    kind: "unpublish",
    expectedEpoch: 0,
  });
  assert.equal(f.sql.prepare("SELECT COUNT(*) n FROM publication_ops").get().n, 0);
  // The Free plan's one site.
  assert.equal((await f.call(1, id, "", publish)).code, 202);
  const second = f.project(f.a, HTML("Second"));
  const page = await f.call(1, second.id, "/review", { revisionId: second.rev });
  const more = { ...publish, operationId: uid(), revisionId: second.rev, digest: page.digest };
  await refused(409, "address_taken", 1, second.id, "", more);
  await refused(409, "site_limit", 1, second.id, "", { ...more, address: "second-cafe" });
  // Switched off, nothing answers.
  const off = createPublicationHttp({ ...f.options, mode: "production" });
  const url = studio + "/api/projects/" + id + "/publication";
  assert.equal((await off(new Request(url))).status, 404);
  assert.equal(await off(new Request(studio + "/api/projects/" + id)), null, "not its route");
});

test("a lost projection write is unconfirmed, and the schedule finishes it", async (t) => {
  const f = await fixture(t);
  const { id, rev } = f.project(f.a, HTML("One"));
  const { digest } = await f.call(1, id, "/review", { revisionId: rev });
  const operationId = uid();
  const publish = {
    operationId,
    kind: "publish",
    expectedEpoch: 0,
    revisionId: rev,
    digest,
    address: "sunrise-cafe",
  };
  f.w.sqlite.exec("ALTER TABLE public_sites RENAME TO gone");
  assert.deepEqual(await f.call(1, id, "", publish), { code: 503, error: "outcome_unconfirmed" });
  f.w.sqlite.exec("ALTER TABLE gone RENAME TO public_sites");
  assert.equal((await f.call(1, id, "/operations/" + operationId)).status, "pending");
  await f.tick();
  await f.tick();
  assert.equal((await f.call(1, id)).site.status, "live");
});

test("closing an account takes its sites down on schedule, then its ID is cleared after erasure", async (t) => {
  const f = await fixture(t);
  const { id, rev } = f.project(f.a, HTML("One"));
  const { digest } = await f.call(1, id, "/review", { revisionId: rev });
  await f.call(1, id, "", {
    operationId: uid(),
    kind: "publish",
    expectedEpoch: 0,
    revisionId: rev,
    digest,
    address: "sunrise-cafe",
  });
  await f.tick();
  await f.tick();
  assert.match(await f.visit(ORIGIN + "/sunrise-cafe/"), /One/);
  f.sql.prepare("UPDATE auth_accounts SET active = 0 WHERE id = ?").run(f.a);
  f.sql
    .prepare(
      "INSERT INTO public_account_erasure_queue (account_id,closed_at,eligible_at) VALUES (?,1,1)",
    )
    .run(f.a);
  const erase = () => f.sql.prepare("DELETE FROM workspace_projects WHERE owner = ?").run(f.a);
  assert.throws(erase, /site removal is not confirmed/);
  const report = [...(await f.tick()), ...(await f.tick())];
  assert.equal(await f.visit(ORIGIN + "/sunrise-cafe/"), 404);
  for (const secret of [f.a, id, "sunrise-cafe"])
    assert.doesNotMatch(JSON.stringify(report), new RegExp(secret));
  erase();
  f.sql.exec("DELETE FROM public_account_erasure_queue");
  f.sql.exec("DELETE FROM public_oauth_session_links WHERE state_digest = 'state-1'");
  f.sql.prepare("DELETE FROM auth_account_sessions WHERE account_id = ?").run(f.a);
  f.sql.prepare("DELETE FROM auth_accounts WHERE id = ?").run(f.a);
  await f.tick();
  for (const table of ["publication_ops", "publication_closures"])
    assert.equal(f.sql.prepare("SELECT COUNT(*) n FROM " + table).get().n, 0, table);
  assert.equal(
    f.sql.prepare("SELECT site_id FROM publications").get().site_id,
    "sunrise-cafe",
    "the address stays taken",
  );
});

test("the page builder refuses unsupported content and needs a plan and badge step", async () => {
  assert.throws(() => createPageBuilder({ planOf: async () => "free" }));
  assert.throws(() => createPageBuilder({ badge }));
  const misplaced = createPageBuilder({
    planOf: async () => "free",
    badge() {
      throw Object.assign(Error("hidden"), { code: "badge_placement" });
    },
  });
  await assert.rejects(misplaced("<html></html>", { owner: "a" }), {
    code: "unsupported_content",
  });
  const unknown = createPageBuilder({
    planOf: async () => {
      throw Error("billing unavailable");
    },
    badge,
  });
  await assert.rejects(unknown("<html></html>", { owner: "a" }), /billing unavailable/);
});
