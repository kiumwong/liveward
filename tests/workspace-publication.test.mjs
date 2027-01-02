// Publishing from the private workspace (#62 over #60) on local Workerd/D1
// (Miniflare). Synthetic accounts and sessions only. Nothing is mounted and no
// numbered migration is applied.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Miniflare } from "miniflare";
import { PALETTE_PRESETS } from "../public/join/palette-studio.mjs";
import { googleAccountSchema } from "../src/auth/google-account-store.mjs";
import {
  accountSitesRemoved,
  closeAccountSites,
  confirmRecorded,
  forgetAccount,
  SCHEMA_PROJECTION,
  transferOwnership,
} from "../src/publication.mjs";
import {
  createWorkspacePublisher,
  d1Adapter,
  workspacePublicationSchema,
} from "../src/workspace/publication.mjs";
import { revisionHtml } from "../src/workspace/section-edit.mjs";
import { sectionRevisionSchema } from "./fixtures/section-revisions-schema.mjs";
import { workspaceSchema } from "./fixtures/workspace-d1-schema.mjs";

const now = 1_800_000_000_000;
const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const session = (c) => ({ sessionDigest: c.repeat(43), now });
const PAGE = (text) => `<!doctype html><html><body>${text}</body></html>`;
const build = (html) => html.replace("</body>", "<footer>Liveward</footer></body>");
const statements = (sql) =>
  sql
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);

async function local(t) {
  const root = await mkdtemp(join(tmpdir(), "liveward-workspace-pub-"));
  const mf = new Miniflare({
    resourcePersistencePath: join(root, "data"),
    unsafeDevRegistryPath: join(root, "registry"),
    workers: [
      {
        config: {
          name: "workspace-publication",
          compatibilityDate: "2025-05-05",
          env: {
            DB: { type: "d1", id: "workspace-publication" },
            PUBLIC: { type: "d1", id: "workspace-publication-public" },
          },
          manifest: {
            mainModule: "index.mjs",
            modules: {
              "index.mjs": {
                type: "esm",
                contents: "export default{fetch(){return new Response()}}",
              },
            },
          },
        },
      },
    ],
    cf: false,
  });
  t.after(async () => {
    await mf.dispose();
    await rm(root, { recursive: true, force: true });
  });
  const db = await mf.getD1Database("DB");
  const projection = await mf.getD1Database("PUBLIC");
  await projection.batch(statements(SCHEMA_PROJECTION).map((sql) => projection.prepare(sql)));
  await db.batch(
    [
      ...googleAccountSchema,
      ...workspaceSchema,
      ...sectionRevisionSchema,
      ...workspacePublicationSchema,
    ].map((sql) => db.prepare(sql)),
  );
  const run = (sql, ...params) =>
    db
      .prepare(sql)
      .bind(...params)
      .run();
  for (const [id, c] of [
    [A, "a"],
    [B, "b"],
  ]) {
    await run("INSERT INTO auth_accounts VALUES (?,'https://accounts.google.com',?,1)", id, id);
    await run("INSERT INTO auth_account_sessions VALUES (?,?,?,0)", c.repeat(43), id, now + 1000);
  }
  await run("INSERT INTO auth_account_sessions VALUES (?,?,?,1)", "r".repeat(43), A, now + 1000);
  await run("INSERT INTO auth_account_sessions VALUES (?,?,?,0)", "e".repeat(43), A, now);
  const project = (id, owner) =>
    run("INSERT INTO workspace_projects VALUES (?,?,'Cafe','brief',1,?,NULL,0)", id, owner, now);
  const revision = (id, projectId, owner, content) =>
    run(
      "INSERT INTO workspace_revisions VALUES (?,?,?,NULL,?,?,?)",
      id,
      projectId,
      owner,
      "0".repeat(64),
      JSON.stringify(content),
      now,
    );
  await project("cafe", A);
  await project("bobs", B);
  await revision("r1", "cafe", A, { documentContractVersion: 1, html: PAGE('one "é"') });
  await revision("s1", "cafe", A, { sectionContractVersion: 1, sections: [] });
  await revision("b1", "bobs", B, { documentContractVersion: 1, html: PAGE("bob") });
  return {
    db,
    projection,
    run,
    revision,
    store: d1Adapter(db),
    publicStore: d1Adapter(projection),
  };
}
const code = (expected) => (e) => e.code === expected;

test("a session publishes its own account's saved version; everyone else is refused", async (t) => {
  const { db, projection, run, revision, store, publicStore } = await local(t);
  const asked = [];
  const publisher = createWorkspacePublisher({
    db,
    projection,
    build,
    limits: async (owner) => (asked.push(owner), { accountSites: 1, totalSites: 20 }),
    check: async () => ({ state: "confirmed", at: now }),
  });
  const page = await publisher.review(session("a"), { projectId: "cafe", revisionId: "r1" });
  assert.equal(page.html, build(PAGE('one "é"')), "exact saved bytes, built once");
  const request = {
    projectId: "cafe",
    kind: "publish",
    revisionId: "r1",
    expectedEpoch: 0,
    opKey: "operation-key-000001",
    reviewedDigest: page.digest,
    address: "sunrise-cafe",
  };
  // Another account, even when the request claims to be the owner.
  await assert.rejects(publisher.change(session("b"), { ...request, owner: A }), code("not_found"));
  await assert.rejects(
    publisher.review(session("b"), { projectId: "cafe", revisionId: "r1" }),
    code("not_found"),
  );
  await assert.rejects(publisher.status(session("b"), { projectId: "cafe" }), code("not_found"));
  // Revoked, expired, unknown and malformed sessions.
  for (const bad of [session("r"), session("e"), session("z"), { sessionDigest: "x", now }, {}])
    await assert.rejects(publisher.change(bad, request), code("session_ended"));
  // A section draft is published as the page Studio renders from it, or refused.
  await assert.rejects(
    publisher.review(session("a"), { projectId: "cafe", revisionId: "s1" }),
    code("unsupported_content"),
  );
  const sections = {
    sectionContractVersion: 1,
    sections: [{ id: "hero", kind: "hero", fields: { title: "Tea 'n' cake", body: "Daily" } }],
    theme: { ...PALETTE_PRESETS[0].palette },
  };
  const drafted = crypto.randomUUID();
  await revision(drafted, "cafe", A, sections);
  const shown = await publisher.review(session("a"), { projectId: "cafe", revisionId: drafted });
  assert.equal(shown.html, build(revisionHtml({ ...sections, id: "rev-" + drafted })));
  assert.match(shown.html, /--bg: #f6f0e4;/, "the saved colours are published (#68)");
  assert.equal((await store.first("SELECT COUNT(*) n FROM publications")).n, 0);

  const out = await publisher.change(session("a"), request);
  assert.deepEqual([out.siteId, out.projectedLive], ["sunrise-cafe", true]);
  assert.equal(asked.at(-1), A, "limits are resolved for the session's account");
  const row = await publicStore.first("SELECT * FROM public_sites");
  assert.equal(row.html, page.html);
  await confirmRecorded(store, async () => ({ state: "confirmed", at: now }));
  assert.equal((await publisher.status(session("a"), { projectId: "cafe" })).status, "live");

  // Ownership is the workspace row itself, and founder transfers fail closed.
  await assert.rejects(
    transferOwnership(store, publicStore, { role: "founder" }, "cafe", B, "transfer-key-000001"),
  );
  assert.equal(
    (await store.first("SELECT owner FROM workspace_projects WHERE id='cafe'")).owner,
    A,
  );

  // Account closure: the site comes down first, then the project can go.
  const erase = () => run("DELETE FROM workspace_projects WHERE owner = ?", A);
  await assert.rejects(erase(), /site removal is not confirmed/);
  await assert.rejects(
    run("DELETE FROM auth_accounts WHERE id = ?", A),
    /account sites are not closed/,
  );
  await run("UPDATE auth_accounts SET active = 0 WHERE id = ?", A);
  await assert.rejects(
    publisher.change(session("a"), { ...request, kind: "unpublish" }),
    code("session_ended"),
  );
  const closing = await closeAccountSites(store, publicStore, { role: "system" }, A);
  assert.deepEqual(closing, { ready: false, failed: [] });
  assert.equal((await publicStore.first("SELECT state FROM public_sites")).state, "revoked");
  await assert.rejects(erase(), /site removal is not confirmed/);
  await confirmRecorded(store, async () => ({ state: "confirmed", at: now }));
  assert.equal(await accountSitesRemoved(store, A), true);
  await erase();
  assert.equal((await store.first("SELECT COUNT(*) n FROM workspace_revisions")).n, 1);
  assert.equal(await forgetAccount(store, A), true);
});

test("a page builder and server limits are required", () => {
  for (const missing of [{ build }, { limits: () => ({}) }])
    assert.throws(() => createWorkspacePublisher({ db: {}, projection: {}, ...missing }));
});

test("the proposed migration file is exactly the reviewed schema", async () => {
  const file = await readFile(
    new URL(
      "../local-production-review/migration-draft/publication-schema.proposed.sql",
      import.meta.url,
    ),
    "utf8",
  );
  assert.equal(
    file.replace(/^--.*\n/gm, "").trim(),
    workspacePublicationSchema.map((sql) => sql + ";").join("\n\n"),
  );
});
