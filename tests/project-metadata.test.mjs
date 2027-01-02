import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import {
  captureRevisionEvidence,
  verifyRevisionEvidence,
} from "../src/workspace/restore-evidence.mjs";
import { readFileSync } from "node:fs";
import { createProjectMetadataStore } from "../src/workspace/project-metadata.mjs";
import { createWorkspaceAccountBinding } from "../src/workspace/account-binding.mjs";
import { createWorkspaceHttp } from "../src/workspace/http.mjs";
import { digestToken } from "../src/auth/session.mjs";

test("unmounted metadata store on synthetic production schema: bound rename and check", async (t) => {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec("PRAGMA foreign_keys=ON");
  const fixture = JSON.parse(
    readFileSync(new URL("./fixtures/workspace-production-schema.json", import.meta.url), "utf8"),
  );
  assert.equal(fixture.format, "synthetic-only");
  for (const type of ["table", "index", "view", "trigger"])
    for (const row of fixture.rows.filter((row) => row.type === type)) sql.exec(row.sql);
  sql.exec(
    readFileSync(
      new URL(
        "../local-production-review/migration-draft/workspace-project-metadata.proposed.sql",
        import.meta.url,
      ),
      "utf8",
    ),
  );

  let loseAck = false;
  const db = {
    withSession(mode) {
      assert.equal(mode, "first-primary");
      return db;
    },
    prepare(statement) {
      const bind = (...args) => {
        const run = () => {
          const stmt = sql.prepare(statement);
          const params = /\?\d/.test(statement)
            ? [Object.fromEntries(args.map((v, i) => [String(i + 1), v]))]
            : args;
          const results = stmt.columns().length ? stmt.all(...params) : (stmt.run(...params), []);
          return { success: true, results };
        };
        return { run, all: async () => run(), first: async () => run().results[0] ?? null };
      };
      return { bind, ...bind() };
    },
    async batch(statements) {
      sql.exec("BEGIN");
      let result;
      try {
        result = statements.map((s) => s.run());
        sql.exec("COMMIT");
      } catch (error) {
        sql.exec("ROLLBACK");
        throw error;
      }
      if (loseAck) throw Error("Lost acknowledgement after commit");
      return result;
    },
  };
  const uid = () => crypto.randomUUID();
  const [a, b, p, q, sourceId, incarnation] = Array.from({ length: 6 }, uid);
  const now = Date.now();
  const token = (n) => Buffer.alloc(32, n).toString("base64url");
  const digests = Object.fromEntries(
    await Promise.all([1, 2, 3, 4, 5].map(async (n) => [n, await digestToken(token(n))])),
  );
  for (const owner of [a, b])
    sql
      .prepare("INSERT INTO auth_accounts VALUES (?,?,?,1)")
      .run(owner, "https://accounts.google.com", owner);
  for (const [n, owner, linked, expired, revoked] of [
    [1, a, true, false, false],
    [2, b, true, false, false],
    [3, a, false, false, false],
    [4, a, true, true, false],
    [5, a, true, false, true],
  ]) {
    sql
      .prepare("INSERT INTO auth_account_sessions VALUES (?,?,?,?)")
      .run(digests[n], owner, now + (expired ? -1 : 60000), Number(revoked));
    if (linked) {
      const state = "state-" + n;
      sql
        .prepare("INSERT INTO public_oauth_flows VALUES (?,?,?,?,?,?,?,?,2)")
        .run(state, "challenge-" + n, "proof-" + n, "browser-" + n, "", "", now - 1000, now + 1000);
      sql.prepare("INSERT INTO public_oauth_session_links VALUES (?,?)").run(state, digests[n]);
    }
  }
  sql.prepare("INSERT INTO deployment_identity VALUES (1,?,1)").run(sourceId);
  sql
    .prepare("INSERT INTO workspace_erasure_authority VALUES (1,?,?,?)")
    .run(sourceId, incarnation, b);
  for (const [project, owner] of [
    [p, a],
    [q, b],
  ])
    sql
      .prepare(
        "INSERT INTO workspace_projects(id,owner,title,brief,input_version,updated_at) VALUES (?,?,'Original','Brief',3,123)",
      )
      .run(project, owner);
  const revisionId = uid();
  const document = JSON.stringify({
    documentContractVersion: 1,
    html: "<html><body>Preserved</body></html>",
  });
  sql
    .prepare(
      "INSERT INTO workspace_revisions(id,project_id,owner,parent_id,content_hash,content,created_at) VALUES (?,?,?,NULL,?,?,?)",
    )
    .run(revisionId, p, a, createHash("sha256").update(document).digest("hex"), document, now);
  sql
    .prepare("UPDATE workspace_projects SET revision_id=?,draft_version=1 WHERE id=?")
    .run(revisionId, p);
  const store = createProjectMetadataStore(db, {
    expectedAccountId: a,
    sourceFence: { sourceId, incarnation },
  });
  const other = createProjectMetadataStore(db, {
    expectedAccountId: b,
    sourceFence: { sourceId, incarnation },
  });
  assert.throws(
    () => createProjectMetadataStore(db, { expectedAccountId: a }),
    /bound actor and source/,
  );
  const ctx = { sessionDigest: digests[1], now, projectId: p };
  const first = { ...ctx, operationId: uid(), expectedMetadataVersion: 1, title: "New" };
  assert.deepEqual(await store.read(ctx), {
    status: "ok",
    projectId: p,
    title: "Original",
    metadataVersion: 1,
  });
  assert.deepEqual(await store.checkRename(first), { status: "outcome_unconfirmed" });
  assert.deepEqual(await store.rename({ ...first, title: "x".repeat(66) }), { status: "invalid" });
  assert.deepEqual(await store.rename({ ...first, title: "\ud800" }), { status: "invalid" });
  loseAck = true;
  assert.deepEqual(await store.rename(first), { status: "outcome_unconfirmed" });
  loseAck = false;
  const result = {
    status: "ok",
    receipt: { projectId: p, operationId: first.operationId, title: "New", metadataVersion: 2 },
  };
  assert.deepEqual(await store.checkRename(first), result);
  assert.deepEqual(await store.rename(first), result);
  assert.deepEqual(await store.rename({ ...first, title: "Different" }), { status: "conflict" });
  assert.deepEqual(await store.rename({ ...first, operationId: uid() }), { status: "conflict" });
  assert.deepEqual(await other.rename({ ...first, sessionDigest: digests[2] }), {
    status: "not_found",
  });
  for (const n of [2, 3, 4, 5])
    assert.deepEqual(await store.rename({ ...first, sessionDigest: digests[n] }), {
      status: "session_ended",
    });
  sql.prepare("UPDATE deployment_identity SET restore_ready=0").run();
  assert.deepEqual(await store.checkRename(first), { status: "session_ended" });
  sql.prepare("UPDATE deployment_identity SET restore_ready=1").run();
  const stale = createProjectMetadataStore(db, {
    expectedAccountId: a,
    sourceFence: { sourceId, incarnation: uid() },
  });
  assert.deepEqual(await stale.checkRename(first), { status: "session_ended" });
  const second = { ...first, operationId: uid(), expectedMetadataVersion: 2, title: "Newest" };
  assert.equal((await store.rename(second)).status, "ok");
  assert.deepEqual(await store.checkRename(first), result);
  assert.deepEqual(await store.read(ctx), {
    status: "ok",
    projectId: p,
    title: "Newest",
    metadataVersion: 3,
  });
  assert.deepEqual(
    {
      ...sql
        .prepare(
          "SELECT brief,input_version,updated_at,revision_id,draft_version FROM workspace_projects WHERE id=?",
        )
        .get(p),
    },
    {
      brief: "Brief",
      input_version: 3,
      updated_at: 123,
      revision_id: revisionId,
      draft_version: 1,
    },
  );
  assert.equal(
    sql.prepare("SELECT content FROM workspace_revisions WHERE id=?").get(revisionId).content,
    document,
  );
  assert.equal(
    sql.prepare("SELECT COUNT(*) c FROM workspace_metadata_operations WHERE owner=?").get(a).c,
    2,
  );
  // Actual shared HTTP auth/binding path with the synthetic pinned actor store.
  // The route is test-only; the production schema/erasure rollout is separate.
  const origin = "https://studio.example.invalid";
  const binding = await createWorkspaceAccountBinding({
    mode: "test",
    db,
    key: new Uint8Array(32).fill(7),
    clock: () => now,
  });
  const handleOptions = {
    mode: "test",
    studioOrigin: origin,
    accountBinding: binding,
    clock: () => now,
    bindStores: (expectedAccountId) => ({
      metadata: createProjectMetadataStore(db, {
        expectedAccountId,
        sourceFence: { sourceId, incarnation },
      }),
    }),
  };
  const handle = createWorkspaceHttp({ ...handleOptions, projectMetadata: true });
  const off = createWorkspaceHttp(handleOptions);
  const request = (route, n, ref, method = "GET", body, extra = {}) =>
    new Request(origin + route, {
      method,
      headers: {
        Cookie: "__Host-liveward_session=" + token(n),
        Origin: origin,
        "Content-Type": "application/json",
        "X-Liveward-Mutation": "1",
        ...(ref ? { "X-Liveward-Account-Ref": ref } : {}),
        ...extra,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const refA = (await (await handle(request("/api/workspace/account-binding", 1))).json())
    .accountRef;
  const refB = (await (await handle(request("/api/workspace/account-binding", 2))).json())
    .accountRef;
  assert.match(refA, /^w1_/);
  assert.match(refB, /^w1_/);
  const route = "/api/projects/" + q + "/metadata";
  assert.equal((await off(request(route, 2, refB))).status, 404);
  assert.equal((await handle(request(route, 1, refA))).status, 404);
  assert.equal((await handle(request(route, 2, refA))).status, 409);
  assert.equal((await handle(request(route, 2, undefined))).status, 409);
  assert.equal((await handle(request(route, 3, refA))).status, 401);
  const read = await handle(request(route, 2, refB));
  assert.equal(read.headers.get("Cache-Control"), "no-store, private");
  assert.deepEqual(await read.json(), {
    projectId: q,
    title: "Original",
    metadataVersion: 1,
    writeAllowed: true,
  });
  const intent = { operationId: uid(), expectedMetadataVersion: 1, title: "Private B" };
  const countB = () =>
    sql.prepare("SELECT COUNT(*) c FROM workspace_metadata_operations WHERE owner=?").get(b).c;
  assert.equal((await handle(request(route + "/check", 2, refB, "POST", intent))).status, 503);
  assert.equal(countB(), 0);
  assert.equal(
    (await handle(request(route, 2, refB, "PATCH", { ...intent, owner: a }))).status,
    400,
  );
  assert.equal(
    (await handle(request(route, 2, refB, "PATCH", intent, { Origin: "https://other.invalid" })))
      .status,
    403,
  );
  assert.equal(
    (await handle(request(route, 2, refB, "PATCH", { ...intent, title: "x".repeat(3000) }))).status,
    400,
  );
  assert.equal(countB(), 0);
  loseAck = true;
  assert.equal((await handle(request(route, 2, refB, "PATCH", intent))).status, 503);
  loseAck = false;
  const confirmed = await handle(request(route + "/check", 2, refB, "POST", intent));
  assert.deepEqual(await confirmed.json(), {
    receipt: {
      projectId: q,
      operationId: intent.operationId,
      title: "Private B",
      metadataVersion: 2,
    },
  });
  assert.equal(countB(), 1);
  assert.equal((await handle(request(route, 2, refB, "PATCH", intent))).status, 200);
  assert.equal(countB(), 1);
  assert.equal(
    (await handle(request(route + "/check", 2, refB, "POST", { ...intent, title: "Changed" })))
      .status,
    409,
  );
  assert.equal(
    (await handle(request(route, 2, refB, "PATCH", { ...intent, operationId: uid() }))).status,
    409,
  );
  assert.deepEqual(await (await handle(request(route, 2, refB))).json(), {
    projectId: q,
    title: "Private B",
    metadataVersion: 2,
    writeAllowed: true,
  });
  assert.deepEqual(
    await (await handle(request(route + "/operations/" + intent.operationId, 2, refB))).json(),
    {
      receipt: {
        projectId: q,
        operationId: intent.operationId,
        title: "Private B",
        metadataVersion: 2,
      },
    },
  );
  assert.equal(
    (await handle(request(route + "/operations/" + intent.operationId, 1, refA))).status,
    404,
  );
  assert.equal((await handle(request(route + "/operations/" + uid(), 2, refB))).status, 503);
  assert.equal(countB(), 1);
  // Lost request before dispatch: cancel the exact original intent without
  // knowing its plaintext. Late original PATCH is permanently refused.
  const lost = { operationId: uid(), expectedMetadataVersion: 2, title: "Forgotten" };
  const hash = createHash("sha256")
    .update(JSON.stringify(["rename", q, lost.title, 2]))
    .digest("hex");
  const cancel = { operationId: lost.operationId, expectedMetadataVersion: 2, contentHash: hash };
  assert.equal((await handle(request(route + "/cancel", 1, refA, "POST", cancel))).status, 404);
  assert.equal(
    (
      await handle(
        request(route + "/cancel", 2, refB, "POST", cancel, { Origin: "https://other.invalid" }),
      )
    ).status,
    403,
  );
  const cancelled = { cancelled: { projectId: q, ...cancel } };
  assert.deepEqual(
    await (await handle(request(route + "/cancel", 2, refB, "POST", cancel))).json(),
    cancelled,
  );
  assert.deepEqual(
    await (await handle(request(route + "/operations/" + lost.operationId, 2, refB))).json(),
    cancelled,
  );
  assert.equal((await handle(request(route, 2, refB, "PATCH", lost))).status, 409);
  assert.equal(
    (
      await handle(
        request(route + "/cancel", 2, refB, "POST", { ...cancel, contentHash: "e".repeat(64) }),
      )
    ).status,
    503,
  );
  assert.deepEqual(
    await (await handle(request(route + "/cancel", 2, refB, "POST", cancel))).json(),
    cancelled,
  );
  const committedHash = createHash("sha256")
    .update(JSON.stringify(["rename", q, intent.title, 1]))
    .digest("hex");
  const already = await handle(
    request(route + "/cancel", 2, refB, "POST", {
      operationId: intent.operationId,
      expectedMetadataVersion: 1,
      contentHash: committedHash,
    }),
  );
  assert.deepEqual(await already.json(), {
    receipt: {
      projectId: q,
      operationId: intent.operationId,
      title: "Private B",
      metadataVersion: 2,
    },
  });
  assert.equal(countB(), 2);
  assert.deepEqual(await (await handle(request(route, 2, refB))).json(), {
    projectId: q,
    title: "Private B",
    metadataVersion: 2,
    writeAllowed: true,
  });
  const cancelEvidence = await captureRevisionEvidence(db, {
    mode: "test",
    owner: b,
    includeMetadata: true,
  });
  assert.equal(cancelEvidence.status, "captured");
  assert.equal(cancelEvidence.metadataCount, 2);
  assert.deepEqual(
    await verifyRevisionEvidence(db, {
      mode: "test",
      owner: b,
      includeMetadata: true,
      expected: cancelEvidence,
    }),
    { status: "consistent" },
  );
  // The old proof format must refuse a database with metadata receipts.
  const options = { mode: "test", owner: a, includeMetadata: true };
  assert.deepEqual(await captureRevisionEvidence(db, { mode: "test", owner: a }), {
    status: "unavailable",
  });
  const evidence = await captureRevisionEvidence(db, options);
  assert.equal(evidence.status, "captured");
  assert.equal(evidence.version, 5);
  assert.equal(evidence.metadataCount, 2);
  assert.deepEqual(await verifyRevisionEvidence(db, { ...options, expected: evidence }), {
    status: "consistent",
  });
  // Backup corruption trials are reverted locally; no receipt ever changes
  // through the serving HTTP path. Detect missing/changed/extra rows and
  // a version pointer which no longer matches the chain.
  assert.throws(
    () =>
      sql
        .prepare("UPDATE workspace_metadata_operations SET written_at=written_at+1 WHERE owner=?")
        .run(a),
    /immutable/,
  );
  assert.throws(
    () => sql.prepare("DELETE FROM workspace_metadata_operations WHERE owner=?").run(a),
    /live project/,
  );
  assert.throws(
    () => sql.prepare("DELETE FROM auth_accounts WHERE id=?").run(a),
    /metadata erasure incomplete/,
  );
  const tamper = async (fn) => {
    sql.exec("BEGIN");
    try {
      sql.exec(
        "DROP TRIGGER workspace_metadata_operation_immutable; DROP TRIGGER workspace_metadata_operation_no_retire",
      );
      fn();
      assert.notEqual(
        (await verifyRevisionEvidence(db, { ...options, expected: evidence })).status,
        "consistent",
      );
    } finally {
      sql.exec("ROLLBACK");
    }
  };
  await tamper(() =>
    sql
      .prepare("DELETE FROM workspace_metadata_operations WHERE owner=? AND operation_id=?")
      .run(a, first.operationId),
  );
  await tamper(() =>
    sql
      .prepare(
        "UPDATE workspace_metadata_operations SET written_at=written_at+1 WHERE owner=? AND operation_id=?",
      )
      .run(a, first.operationId),
  );
  await tamper(() =>
    sql
      .prepare(
        "UPDATE workspace_metadata_operations SET fingerprint=? WHERE owner=? AND operation_id=?",
      )
      .run("e".repeat(64), a, first.operationId),
  );
  await tamper(() =>
    sql
      .prepare("UPDATE workspace_projects SET metadata_version=metadata_version-1 WHERE id=?")
      .run(p),
  );
  await tamper(() =>
    sql.prepare("UPDATE workspace_projects SET title='Unrelated' WHERE id=?").run(p),
  );
  await tamper(() =>
    sql
      .prepare(
        "UPDATE workspace_metadata_operations SET project_id=? WHERE owner=? AND operation_id=?",
      )
      .run(q, a, first.operationId),
  );
  await tamper(() =>
    sql
      .prepare(
        "INSERT INTO workspace_metadata_operations (owner,operation_id,fingerprint,project_id,title,base_version,committed_version,written_at) VALUES (?,?,?,?,?,?,?,?)",
      )
      .run(
        a,
        uid(),
        createHash("sha256")
          .update(JSON.stringify(["rename", p, "Extra", 3]))
          .digest("hex"),
        p,
        "Extra",
        3,
        4,
        now,
      ),
  );
  assert.deepEqual(await verifyRevisionEvidence(db, { ...options, expected: evidence }), {
    status: "consistent",
  });
  assert.deepEqual(
    await verifyRevisionEvidence(db, { ...options, expected: { ...evidence, version: 2 } }),
    { status: "unavailable" },
  );
  const fill = sql.prepare(
    "INSERT INTO workspace_metadata_operations (owner,operation_id,fingerprint,project_id,title,base_version,committed_version,written_at) VALUES (?,?,?,?,?,?,?,?)",
  );
  sql.exec("BEGIN");
  for (let base = 3; base < 5001; base++)
    fill.run(a, uid(), "f".repeat(64), p, "Newest", base, base + 1, now);
  sql.exec("COMMIT");
  assert.equal(
    sql.prepare("SELECT COUNT(*) c FROM workspace_metadata_operations WHERE owner=?").get(a).c,
    5000,
  );
  assert.deepEqual(
    await store.rename({
      ...first,
      operationId: uid(),
      expectedMetadataVersion: 5001,
      title: "Over cap",
    }),
    { status: "capacity" },
  );
  assert.deepEqual(await store.checkRename(first), result);
  sql.prepare("DELETE FROM workspace_projects WHERE id=?").run(p);
  assert.equal(
    sql.prepare("SELECT COUNT(*) c FROM workspace_metadata_operations WHERE owner=?").get(a).c,
    0,
  );
  assert.deepEqual(sql.prepare("PRAGMA foreign_key_check").all(), []);
});
