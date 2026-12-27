// Test-only raw migration rehearsal using fixture SQL. No Wrangler deployment,
// no remote credentials, no production data or production-ready markers.
import assert from "node:assert/strict";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { Miniflare } from "miniflare";
import {
  productionSchemaDigest,
  productionReceiptSchemaDigest,
  productionSchemaQuery,
} from "../src/workspace/schema-attestation.mjs";

const read = (name) => readFile(new URL("../" + name, import.meta.url), "utf8");
const fixtureDir = "tests/fixtures/workspace-proposed-migration/";
const fixture = JSON.parse(await read(fixtureDir + "ddl-statements.json"));
const expected = JSON.parse(await read("tests/fixtures/workspace-production-schema.json"));
const baselineNames = [
  "0001_initial.sql",
  "0002_operation_metrics.sql",
  "0003_reference_metrics.sql",
  "0004_quality_metrics.sql",
  "0005_reference_telemetry.sql",
  "0007_google_auth_test.sql",
  "0012_public_google_oauth.sql",
].map((n) => "migrations/" + n);
const proposedNames = [
  "workspace-schema.proposed.sql",
  "free-ledger.proposed.sql",
  "workspace-lifecycle.proposed.sql",
  "workspace-receipt-ledger.proposed.sql",
].map((n) => fixtureDir + n);
const normalize = (s) =>
  s
    .split("\n")
    .filter((x) => x.trim())
    .join("\n")
    .trim();
assert.deepEqual(Object.keys(fixture), [...baselineNames, ...proposedNames]);
for (const name of [...baselineNames, ...proposedNames]) {
  const { sha256, statements } = fixture[name],
    bytes = await read(name);
  assert.equal(createHash("sha256").update(bytes).digest("hex"), sha256, name);
  assert.equal(normalize(statements.join("\n")), normalize(bytes), name);
}
const root = await mkdtemp(join(tmpdir(), "lw-raw-migration-review-"));
const mf = new Miniflare({
  resourcePersistencePath: join(root, "data"),
  unsafeDevRegistryPath: join(root, "registry"),
  workers: [
    {
      config: {
        name: "raw-review",
        compatibilityDate: "2026-03-24",
        env: {
          SOURCE: { type: "d1", id: "source-local" },
          RECEIPTS: { type: "d1", id: "receipt-local" },
        },
        manifest: {
          mainModule: "entry.mjs",
          modules: {
            "entry.mjs": {
              type: "esm",
              contents: "export default { fetch(){return new Response('local only')} }",
            },
          },
        },
      },
    },
  ],
});
try {
  const { SOURCE: source, RECEIPTS: receipts } = await mf.getBindings();
  const apply = (db, name) => db.batch(fixture[name].statements.map((s) => db.prepare(s)));
  for (const name of baselineNames) await apply(source, name);
  const sid = crypto.randomUUID(),
    inc = crypto.randomUUID(),
    protectedId = crypto.randomUUID();
  await source.prepare("INSERT INTO deployment_identity VALUES(1,?,0)").bind(sid).run();
  await source
    .prepare("INSERT INTO generation_quota VALUES('2026-12-21',2),('!neurons:2026-12-21',45)")
    .run();
  const prior = (await source.prepare("SELECT * FROM generation_quota ORDER BY day").all()).results;
  for (const name of proposedNames.slice(0, 3)) await apply(source, name);
  await apply(receipts, proposedNames[3]);
  const rows = async (db) => (await db.prepare(productionSchemaQuery).all()).results;
  assert.equal(await productionSchemaDigest(await rows(source)), expected.schemaSha256);
  assert.equal(
    await productionReceiptSchemaDigest(await rows(receipts)),
    expected.receiptSchemaSha256,
  );
  assert.deepEqual(
    (await source.prepare("SELECT * FROM generation_quota ORDER BY day").all()).results,
    prior,
  );
  await source
    .prepare("INSERT INTO workspace_erasure_authority VALUES(1,?,?,?)")
    .bind(sid, inc, protectedId)
    .run();
  await receipts
    .prepare("INSERT INTO workspace_lifecycle_control VALUES(1,?,1,'workspace_receipt_ledger')")
    .bind(sid)
    .run();
  await receipts
    .prepare("INSERT INTO workspace_erasure_authority VALUES(1,?,?,?)")
    .bind(sid, inc, protectedId)
    .run();
  assert.equal(
    (await source.prepare("SELECT restore_ready FROM deployment_identity").first()).restore_ready,
    0,
  );
  assert.equal(
    (await receipts.prepare("SELECT frozen FROM workspace_lifecycle_control").first()).frozen,
    1,
  );
  assert.equal((await source.prepare("PRAGMA foreign_key_check").all()).results.length, 0);
  const claimant = crypto.randomUUID(),
    closedAt = 100;
  await receipts
    .prepare("INSERT INTO workspace_closure_receipts VALUES(?,?,NULL)")
    .bind(claimant, closedAt)
    .run();
  await assert.rejects(
    receipts
      .prepare("UPDATE workspace_closure_receipts SET closed_at=101 WHERE account_id=?")
      .bind(claimant)
      .run(),
    /immutable/,
  );
  await assert.rejects(
    receipts
      .prepare("INSERT OR REPLACE INTO workspace_closure_receipts VALUES(?,101,NULL)")
      .bind(claimant)
      .run(),
    /already exists/,
  );
  await assert.rejects(
    receipts
      .prepare("DELETE FROM workspace_closure_receipts WHERE account_id=?")
      .bind(claimant)
      .run(),
    /retirement/,
  );
  console.log(
    "PASS exact raw fixture migration drafts reproduce pinned independent source and receipt DDL, no prior quota changes, frozen roles, immutable receipts; no remote work",
  );
} finally {
  await mf.dispose();
  await rm(root, { recursive: true, force: true });
}
