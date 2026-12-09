import test from "node:test";
import assert from "node:assert/strict";
import { createIntentFixture } from "./fixtures/oauth-intent-fixture.mjs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const context = {
  sessionDigest: "A".repeat(43),
  handoffId: "fixture-handoff-0001",
  now: 1800000000,
};
test("intent bound to original session and handoff, verifier stays server-side", async () => {
  const db = createIntentFixture();
  try {
    const i = await db.create(context);
    assert.equal(i.verifier, undefined);
    const req = { ...context, state: i.state };
    assert.equal(await db.consume({ ...req, sessionDigest: "B".repeat(43) }), null);
    assert.equal(await db.consume({ ...req, handoffId: "fixture-handoff-0002" }), null);
    const result = await db.consume(req);
    assert.equal(result.nonce, i.nonce);
    assert.match(result.verifier, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(await db.consume(req), null);
  } finally {
    db.close();
  }
});
test("expired intent rejected and pruned", async () => {
  const db = createIntentFixture();
  try {
    const i = await db.create(context);
    assert.equal(await db.consume({ ...context, state: i.state, now: i.expiresAt }), null);
    assert.equal(db.prune(i.expiresAt), 1);
  } finally {
    db.close();
  }
});
test("persisted intent survives restart, only one consumer across two connections", async () => {
  const dir = mkdtempSync(join(tmpdir(), "lw-intent-"));
  const path = join(dir, "db.sqlite");
  let a = createIntentFixture(path),
    b;
  try {
    const i = await a.create(context);
    a.close();
    a = createIntentFixture(path);
    b = createIntentFixture(path);
    const req = { ...context, state: i.state };
    const results = await Promise.all([a.consume(req), b.consume(req)]);
    assert.equal(results.filter(Boolean).length, 1);
    assert.equal(await b.consume(req), null);
  } finally {
    a.close();
    b?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
