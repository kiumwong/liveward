// Disposable operator rehearsal on the actual pinned production source and
// independent closure-ledger DDL plus the proposed rolling schema. No live
// database, hosted backup, real identity, provider, or unfreeze.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { createBoundWorkspaceHttp } from "../src/workspace/bound-http.mjs";
import {
  verifyProductionWorkspace,
  WORKSPACE_MODULES,
  WORKSPACE_MANIFEST_PATH,
} from "../src/workspace-production-policy.mjs";
import { RELEASE_WORKSPACE_ASSETS } from "../src/workspace-production-router.mjs";
import { readFile, mkdtemp, cp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Miniflare } from "miniflare";
import { digestToken } from "../src/auth/session.mjs";
import { closeWorkspacePublicAccountResult } from "../src/auth/public-account-closure.mjs";
import { createD1WorkspaceStore } from "../src/workspace/d1.mjs";
import { createRevisionStore } from "../src/workspace/revisions.mjs";
import { createRollingAutosaveStore } from "../src/workspace/rolling-autosave.mjs";
import {
  captureRevisionEvidence,
  captureRollingBudgetEvidence,
} from "../src/workspace/restore-evidence.mjs";
import { checkWorkspaceAccounting } from "../src/workspace/accounting-reconcile.mjs";
import {
  productionSchemaDigest,
  productionSchemaQuery,
} from "../src/workspace/schema-attestation.mjs";
import { createProjectMetadataStore } from "../src/workspace/project-metadata.mjs";
import { projectMetadataSchema } from "../tests/fixtures/project-metadata-schema.mjs";
import { rollingAutosaveSchema } from "../tests/fixtures/rolling-autosave-schema.mjs";
import { checkPinnedWorkspaceSchema } from "./lib/workspace-schema-review.mjs";
import { createWorkspaceClosureLedger } from "./lib/workspace-closure-ledger.mjs";
import { eraseWorkspaceClosedAccount } from "./lib/workspace-erasure-candidate.mjs";
import { freezeWorkspaceLifecycle } from "./lib/workspace-lifecycle-freeze.mjs";
import {
  replayFrozenWorkspacePage,
  workspaceRestoreLedgerCandidateSchema,
  workspaceRestoreSweepLedgerSchema,
} from "./lib/workspace-restore-candidate.mjs";
import {
  digestStoppedWorkspaceBackup,
  stageVerifiedWorkspaceBackup,
  openVerifiedWorkspaceBackup,
} from "./lib/workspace-backup-artifact.mjs";
import { verifyWorkspaceRestoreEvidenceBundle } from "./lib/workspace-restore-evidence-bundle.mjs";

const proof = JSON.parse(
  await readFile(new URL("../tests/fixtures/workspace-production-schema.json", import.meta.url)),
);
const withPublication = process.argv.includes("--publication");
const withMetadata = process.argv.includes("--metadata");
const fixtureSchemaPin = withMetadata
  ? withPublication
    ? "0e8c08a79fb28eed3db12fbfe8b786ab32dfb82de167a737dc904d6403768480"
    : "e83c42e6fe4b32dc5f2c1118c905e710a03eb5c6292bda22a6257f18bd7ffd9c"
  : withPublication
    ? "ed8ca143269949a7e40dab6ecaa5693f4984672c6ee4eb7e08bcf7f930addb3e"
    : "f32422f7c3537d91d12969fc03cd67553688f0b322f9cb9f4145a97aa105d41a";
const rollingSchemaPin = withPublication
  ? "2c221ac6d22df6715844e3576c2c3bf6ecace55cb6578ca6fbbef81b8ebf67e0"
  : "61b5485be4bceea9bec929660354d7e7b929d0b25f55f7985ab74b2cafcfb234";
const root = await mkdtemp(join(tmpdir(), "lw-rolling-operator-"));
const sourcePath = join(root, "source"),
  backupPath = join(root, "backup");
function start(name, path, id) {
  return new Miniflare({
    resourcePersistencePath: path,
    unsafeDevRegistryPath: join(root, name + "-registry"),
    workers: [
      {
        config: {
          name,
          compatibilityDate: "2026-03-24",
          env: { DB: { type: "d1", id } },
          manifest: {
            mainModule: "worker.mjs",
            modules: {
              "worker.mjs": {
                type: "esm",
                contents: "export default{fetch(){return new Response(null,{status:404})}}",
              },
            },
          },
        },
      },
    ],
    cf: false,
  });
}
let srcRuntime = start("rolling-source", sourcePath, "source-db"),
  restore;
const ledgerRuntime = start("rolling-ledger", join(root, "ledger"), "receipt-db");
const uid = () => crypto.randomUUID();
const mode = { mode: "test" };
const read = (db, q, ...args) =>
  db
    .prepare(q)
    .bind(...args)
    .first();
const run = (db, q, ...args) =>
  db
    .prepare(q)
    .bind(...args)
    .run();
const sourceId = uid(),
  incarnation = uid();
try {
  let source = await srcRuntime.getD1Database("DB");
  const ledger = await ledgerRuntime.getD1Database("DB");
  const load = async (db, rows) => {
    for (const type of ["table", "index", "trigger", "view"]) {
      const stmts = rows.filter((row) => row.type === type).map((row) => db.prepare(row.sql));
      if (stmts.length) await db.batch(stmts);
    }
  };
  await load(source, proof.rows);
  await load(ledger, proof.receiptRows);
  if (withPublication) {
    // Match the existing migration's statements exactly; add the reviewed
    // publication schema before rolling, not a hand-created alternative.
    const ddl = await readFile(
      new URL("../migrations/0013_publication.sql", import.meta.url),
      "utf8",
    );
    const reference = new DatabaseSync(":memory:");
    try {
      for (const type of ["table", "index", "trigger", "view"])
        for (const row of proof.rows) if (row.type === type) reference.exec(row.sql);
      reference.exec(ddl);
      const existing = new Set(proof.rows.map((row) => row.name));
      const additions = reference
        .prepare(productionSchemaQuery)
        .all()
        .filter((row) => !existing.has(row.name));
      await load(source, additions);
    } finally {
      reference.close();
    }
    assert.equal(
      await productionSchemaDigest((await source.prepare(productionSchemaQuery).all()).results),
      "b3d265e15337449905f4b3a171f9b93efceb4b10a5821a90f945986d0b142afe",
    );
  }
  await source.batch((await rollingAutosaveSchema()).map((q) => source.prepare(q)));
  assert.equal(
    await productionSchemaDigest((await source.prepare(productionSchemaQuery).all()).results),
    rollingSchemaPin,
  );
  if (withMetadata) {
    await source.batch((await projectMetadataSchema()).map((q) => source.prepare(q)));
    assert.equal(
      await productionSchemaDigest((await source.prepare(productionSchemaQuery).all()).results),
      withPublication
        ? "ed4fd9053980fb12037dec42a3252902a789103bfb4136f854937b061b33a646"
        : "7ab4462d4fbca76ae680c8b9133f0b11f92f47e250f479ae5f4b62eb45fd508e",
    );
  }
  const reviewed = await checkPinnedWorkspaceSchema(source, fixtureSchemaPin, mode);
  assert.equal(reviewed.status, "fixture_schema_matches");
  const manifest = reviewed.manifest;
  async function seed(n) {
    const accountId = uid(),
      subject = "rolling-fixture-" + n,
      state = uid(),
      now = Date.now(),
      sec = Math.floor(now / 1000),
      sessionDigest = await digestToken(Buffer.alloc(32, n).toString("base64url"));
    await source.batch([
      source
        .prepare("INSERT INTO auth_accounts VALUES (?,?,?,1)")
        .bind(accountId, "https://accounts.google.com", subject),
      source
        .prepare("INSERT INTO auth_account_sessions VALUES (?,?,?,0)")
        .bind(sessionDigest, accountId, now + 300000),
      source
        .prepare("INSERT INTO public_oauth_flows VALUES (?,?,?,?,?,?,?,?,2)")
        .bind(state, uid(), uid(), uid(), "", "", now, now + 60000),
      source
        .prepare("INSERT INTO public_oauth_session_links VALUES (?,?)")
        .bind(state, sessionDigest),
      source
        .prepare("INSERT INTO auth_google_profiles VALUES (?,?,?,?)")
        .bind(accountId, JSON.stringify({ name: "Synthetic" }), now, now),
      source
        .prepare("INSERT INTO public_account_reconfirmation VALUES (?,?,?,?,?,?,?,2)")
        .bind(sessionDigest, uid(), subject, "", "", sec, sec + 300),
    ]);
    const ctx = { sessionDigest, now };
    const projects = createD1WorkspaceStore(source, { expectedAccountId: accountId });
    const revisions = createRevisionStore(source, { expectedAccountId: accountId });
    const created = await projects.create({
      ...ctx,
      operationId: uid(),
      title: "Synthetic",
      brief: "Local only",
    });
    assert.equal(created.status, "ok");
    const projectId = created.project.id;
    const saved = await revisions.apply({
      ...ctx,
      projectId,
      operationId: uid(),
      baseRevisionId: null,
      draftVersion: 0,
      revision: {
        id: "draft",
        documentContractVersion: 1,
        html: "<html><body>Saved</body></html>",
      },
    });
    assert.equal(saved.status, "ok");
    const slot = await createRollingAutosaveStore(source, {
      mode: "test",
      expectedAccountId: accountId,
    }).put({
      ...ctx,
      projectId,
      operationId: uid(),
      baseRevisionId: saved.revisionId,
      draftVersion: 1,
      expectedToken: null,
      html: "<html><body>Private working " + n + "</body></html>",
    });
    assert.equal(slot.status, "ok");
    return { accountId, subject, sessionDigest, projectId };
  }
  const A = await seed(1),
    B = await seed(2);
  await run(source, "INSERT INTO deployment_identity VALUES (1,?,1)", sourceId);
  for (const db of [source, ledger])
    await run(
      db,
      "INSERT INTO workspace_erasure_authority VALUES(1,?,?,?)",
      sourceId,
      incarnation,
      B.accountId,
    );
  await run(
    ledger,
    "INSERT INTO workspace_lifecycle_control VALUES(1,?,0,'workspace_receipt_ledger')",
    sourceId,
  );
  const day = (await read(source, "SELECT date('now') AS day")).day;
  await run(
    source,
    "INSERT INTO generation_quota(day,count) VALUES (?,0),(?,0)",
    day,
    "!neurons:" + day,
  );
  const receipt = createWorkspaceClosureLedger({
    mode: "test",
    source,
    ledger,
    expectedSourceId: sourceId,
  });
  assert.equal(await receipt.isEnabled(), true);
  let oldB;
  if (withMetadata) {
    const studioOrigin = "https://studio.example.invalid";
    const assetManifest = JSON.stringify({
      version: 1,
      mode: "production",
      files: Object.fromEntries(
        WORKSPACE_MODULES.map((name) => [name, { sha256: "a".repeat(64), bytes: 100 }]),
      ),
    });
    const release = {
      ...RELEASE_WORKSPACE_ASSETS,
      sourceId,
      incarnation,
      manifestSha256: createHash("sha256").update(assetManifest).digest("hex"),
      metadataSchemaPins: {
        base: "702a716ba048592f467576965dcd02ee80f5dd491941400f26239935008573e2",
        publishing: "9e930f0a9902a841416f3259bab3c9e52693f598baaf880b0042646bfbb5e863",
        rolling: "7ab4462d4fbca76ae680c8b9133f0b11f92f47e250f479ae5f4b62eb45fd508e",
        rollingPublishing: "ed4fd9053980fb12037dec42a3252902a789103bfb4136f854937b061b33a646",
      },
    };
    const env = {
      DB: source,
      WORKSPACE_CLOSURE_LEDGER: ledger,
      STUDIO_ORIGIN: studioOrigin,
      WORKSPACE_MOUNT_ENABLED: "true",
      WORKSPACE_RELEASE_READY: "true",
      GOOGLE_AUTH_MODE: "public",
      PUBLIC_GOOGLE_AUTH_ENABLED: "true",
      WORKSPACE_ACCOUNT_REF_KEY: "0123456789abcdef".repeat(4),
      WORKSPACE_ROLLING_AUTOSAVE: "on",
      WORKSPACE_PROJECT_METADATA: "on",
      AI: {
        run() {
          throw Error("Unexpected fixture inference");
        },
      },
      ASSETS: {
        fetch: async (req) =>
          new URL(req.url).pathname === WORKSPACE_MANIFEST_PATH
            ? new Response(assetManifest, { headers: { "Content-Type": "application/json" } })
            : new Response(null, { status: 404 }),
      },
    };
    const verify = () =>
      verifyProductionWorkspace({
        env,
        release,
        request: new Request(studioOrigin + "/api/studio/config"),
      });
    const verified = await verify();
    assert.ok(verified);
    const mount = async (v) =>
      createBoundWorkspaceHttp({ mode: v.mode, studioOrigin, db: source, key: v.key });
    const handle = await mount(verified);
    const request = (number, ref, path, method = "GET", body) =>
      new Request(studioOrigin + path, {
        method,
        headers: {
          Cookie: "__Host-liveward_session=" + Buffer.alloc(32, number).toString("base64url"),
          Origin: studioOrigin,
          "Content-Type": "application/json",
          "X-Liveward-Mutation": "1",
          ...(ref ? { "X-Liveward-Account-Ref": ref } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    const refA = (await (await handle(request(1, null, "/api/workspace/account-binding"))).json())
      .accountRef;
    const refB = (await (await handle(request(2, null, "/api/workspace/account-binding"))).json())
      .accountRef;
    assert.match(refA, /^w1_/);
    assert.match(refB, /^w1_/);
    const pathB = "/api/projects/" + B.projectId + "/metadata";
    assert.equal((await handle(request(1, refA, pathB))).status, 404);
    assert.equal((await handle(request(2, refA, pathB))).status, 409);
    assert.deepEqual(await (await handle(request(2, refB, pathB))).json(), {
      projectId: B.projectId,
      title: "Synthetic",
      metadataVersion: 1,
      writeAllowed: true,
    });
    for (const [account, number] of [
      [A, 1],
      [B, 2],
    ]) {
      const store = createProjectMetadataStore(source, {
        expectedAccountId: account.accountId,
        sourceFence: { sourceId, incarnation },
      });
      const first = {
        sessionDigest: account.sessionDigest,
        now: Date.now(),
        projectId: account.projectId,
        operationId: uid(),
        expectedMetadataVersion: 1,
        title: "Private " + number,
      };
      const path = "/api/projects/" + account.projectId + "/metadata";
      const ref = number === 1 ? refA : refB;
      const intent = {
        operationId: first.operationId,
        expectedMetadataVersion: 1,
        title: first.title,
      };
      const response = await handle(request(number, ref, path, "PATCH", intent));
      assert.equal(response.status, 200);
      const result = { status: "ok", ...(await response.json()) };
      assert.equal(result.status, "ok");
      assert.deepEqual(await store.checkRename(first), result);
      // A cancellation marker is retained and included in restore evidence,
      // but does not change the name or its metadata version.
      const cancelId = uid();
      const cancelledHash = createHash("sha256")
        .update(JSON.stringify(["rename", account.projectId, "Unsent", 2]))
        .digest("hex");
      const cancel = {
        operationId: cancelId,
        expectedMetadataVersion: 2,
        contentHash: cancelledHash,
      };
      const marker = await handle(request(number, ref, path + "/cancel", "POST", cancel));
      assert.equal(marker.status, 200);
      assert.deepEqual(await marker.json(), {
        cancelled: { projectId: account.projectId, ...cancel },
      });
      assert.equal(
        (
          await handle(
            request(number, ref, path, "PATCH", {
              operationId: cancelId,
              expectedMetadataVersion: 2,
              title: "Unsent",
            }),
          )
        ).status,
        409,
      );
      assert.equal((await store.read(first)).metadataVersion, 2);
      if (account === B) {
        oldB = result;
        env.WORKSPACE_PROJECT_METADATA = "off";
        const paused = await mount(await verify());
        const pausedResponse = await paused(
          request(number, ref, path, "PATCH", {
            operationId: uid(),
            expectedMetadataVersion: 2,
            title: "Blocked",
          }),
        );
        assert.equal(pausedResponse.status, 409);
        assert.deepEqual(await pausedResponse.json(), { error: "metadata_paused" });
        const checked = await paused(request(number, ref, path + "/check", "POST", intent));
        assert.equal(checked.status, 200);
        assert.deepEqual(await checked.json(), { receipt: oldB.receipt });
        const next = {
          ...first,
          operationId: uid(),
          expectedMetadataVersion: 2,
          title: "Newest B",
        };
        env.WORKSPACE_PROJECT_METADATA = "on";
        const reopened = await mount(await verify());
        assert.equal(
          (
            await reopened(
              request(number, ref, path, "PATCH", {
                operationId: next.operationId,
                expectedMetadataVersion: 2,
                title: next.title,
              }),
            )
          ).status,
          200,
        );
        assert.deepEqual(await store.checkRename(first), oldB);
        assert.deepEqual(await store.read(first), {
          status: "ok",
          projectId: B.projectId,
          title: "Newest B",
          metadataVersion: 3,
        });
      }
    }
  }
  const expectedBudget = await captureRollingBudgetEvidence(source, mode);
  const expectedB = await captureRevisionEvidence(source, {
    ...mode,
    owner: B.accountId,
    includeRolling: true,
    includeMetadata: withMetadata,
  });
  assert.equal(expectedB.version, withMetadata ? 6 : 4);
  if (withMetadata) assert.equal(expectedB.metadataCount, 3);
  assert.equal(expectedB.rollingCount, 1);
  assert.equal(expectedBudget.writes, 2);
  const protectedSubject = B.subject;
  const closed = await closeWorkspacePublicAccountResult(
    source,
    {
      sessionDigest: A.sessionDigest,
      verifiedSubject: A.subject,
      protectedSubject,
      approved: true,
      confirmed: true,
    },
    receipt,
    manifest,
  );
  assert.equal(closed, "closed");
  const independent = await read(
    ledger,
    "SELECT closed_at,erased_at FROM workspace_closure_receipts WHERE account_id=?",
    A.accountId,
  );
  assert.ok(independent.closed_at);
  assert.equal(independent.erased_at, null);
  assert.ok(
    await read(
      source,
      "SELECT project_id FROM workspace_rolling_drafts WHERE owner=?",
      A.accountId,
    ),
  );
  await run(
    source,
    "UPDATE public_account_erasure_queue SET eligible_at=unixepoch()-1 WHERE account_id=?",
    A.accountId,
  );
  await srcRuntime.dispose();
  srcRuntime = null;
  const artifactDigest = await digestStoppedWorkspaceBackup(sourcePath);
  await cp(sourcePath, backupPath, { recursive: true });
  srcRuntime = start("rolling-source-reopened", sourcePath, "source-db");
  source = await srcRuntime.getD1Database("DB");
  assert.equal(
    await eraseWorkspaceClosedAccount(
      source,
      {
        ...mode,
        sourceId,
        incarnation,
        accountId: A.accountId,
        closedAt: independent.closed_at,
        protectedSubject,
      },
      ledger,
      manifest,
    ),
    "erased",
  );
  assert.equal(
    await read(
      source,
      "SELECT project_id FROM workspace_rolling_drafts WHERE owner=?",
      A.accountId,
    ),
    null,
  );
  assert.equal(await read(source, "SELECT id FROM auth_accounts WHERE id=?", A.accountId), null);
  if (withMetadata) {
    assert.equal(
      await read(
        source,
        "SELECT operation_id FROM workspace_metadata_operations WHERE owner=?",
        A.accountId,
      ),
      null,
    );
    assert.equal(
      (
        await read(
          source,
          "SELECT COUNT(*) AS count FROM workspace_metadata_operations WHERE owner=?",
          B.accountId,
        )
      ).count,
      3,
    );
  }
  assert.deepEqual(await captureRollingBudgetEvidence(source, mode), expectedBudget);
  assert.deepEqual(await checkWorkspaceAccounting(source, { ...mode, rollingAutosave: true }), {
    status: "consistent",
  });
  assert.deepEqual(
    await freezeWorkspaceLifecycle(source, ledger, {
      ...mode,
      sourceId,
      incarnation,
      isolated: true,
      exclusiveOperator: true,
    }),
    { status: "frozen" },
  );
  const cut = (
    await ledger
      .prepare(
        "SELECT account_id,closed_at,erased_at FROM workspace_closure_receipts ORDER BY account_id",
      )
      .all()
  ).results;
  assert.equal(cut.length, 1);
  assert.ok(cut[0].erased_at);
  await ledger.batch(
    [...workspaceRestoreLedgerCandidateSchema, ...workspaceRestoreSweepLedgerSchema].map((q) =>
      ledger.prepare(q),
    ),
  );
  const runId = uid(),
    artifactRef = uid(),
    attempts = 0,
    units = 0;
  await run(
    ledger,
    "INSERT INTO workspace_restore_cut VALUES(1,?,?,?,?,?,?,?)",
    sourceId,
    runId,
    artifactRef,
    artifactDigest,
    day,
    attempts,
    units,
  );
  await run(
    ledger,
    "INSERT INTO workspace_restore_cut_receipts VALUES(?,?,?,?)",
    runId,
    cut[0].account_id,
    cut[0].closed_at,
    cut[0].erased_at,
  );
  await run(
    ledger,
    "INSERT INTO workspace_restore_cut_meters VALUES(?,?,?,?)",
    runId,
    day,
    attempts,
    units,
  );
  const base = {
    ...mode,
    sourceId,
    runId,
    artifactRef,
    artifactDigest,
    protectedSubject,
    reviewedSchema: manifest,
    day,
    attempts,
    units,
    after: "",
    limit: 5,
    receipts: cut,
    next: null,
  };
  const backupStage = await stageVerifiedWorkspaceBackup(backupPath, root, base);
  assert.ok(backupStage);
  restore = await openVerifiedWorkspaceBackup(backupStage);
  assert.ok(restore);
  const target = restore.target;
  assert.ok(
    await read(
      target,
      "SELECT project_id FROM workspace_rolling_drafts WHERE owner=?",
      A.accountId,
    ),
  );
  const sweep = {
    ...base,
    backupStage,
    expectedReceipts: 1,
    expectedMeters: [{ day, attempts, units }],
    pageSize: 2,
  };
  const replay = await replayFrozenWorkspacePage(target, ledger, sweep);
  assert.equal(replay.complete, true);
  assert.equal(
    await read(
      target,
      "SELECT project_id FROM workspace_rolling_drafts WHERE owner=?",
      A.accountId,
    ),
    null,
  );
  if (withMetadata) {
    assert.equal(
      await read(
        target,
        "SELECT operation_id FROM workspace_metadata_operations WHERE owner=?",
        A.accountId,
      ),
      null,
    );
    assert.equal(
      (
        await read(
          target,
          "SELECT COUNT(*) AS count FROM workspace_metadata_operations WHERE owner=?",
          B.accountId,
        )
      ).count,
      3,
    );
  }
  const bundle = {
    sweep,
    expectedOwners: [{ owner: B.accountId, evidence: expectedB }],
    fixtureSchemaPin,
    includeRolling: true,
    includeMetadata: withMetadata,
    expectedRollingBudget: expectedBudget,
  };
  const valid = await verifyWorkspaceRestoreEvidenceBundle(target, ledger, bundle);
  assert.deepEqual(valid, {
    status: "frozen",
    packetComplete: true,
    ownersChecked: 1,
    projectsChecked: 1,
    revisionsChecked: 1,
    rollingChecked: 1,
    ...(withMetadata ? { metadataChecked: 3 } : {}),
    receiptsChecked: 1,
  });
  assert.equal(
    (await read(target, "SELECT restore_ready FROM deployment_identity")).restore_ready,
    0,
  );
  assert.deepEqual(
    await verifyWorkspaceRestoreEvidenceBundle(target, ledger, {
      ...bundle,
      expectedRollingBudget: undefined,
    }),
    { status: "frozen", packetComplete: false, reason: "rolling_budget_evidence" },
  );
  await run(target, "UPDATE workspace_rolling_daily_budget SET accepted_writes=1");
  assert.deepEqual(await verifyWorkspaceRestoreEvidenceBundle(target, ledger, bundle), {
    status: "frozen",
    packetComplete: false,
    reason: "rolling_budget_evidence",
  });
  await run(target, "UPDATE workspace_rolling_daily_budget SET accepted_writes=2");
  assert.deepEqual(await verifyWorkspaceRestoreEvidenceBundle(target, ledger, bundle), valid);
  if (withMetadata) {
    assert.deepEqual(
      await verifyWorkspaceRestoreEvidenceBundle(target, ledger, {
        ...bundle,
        includeMetadata: false,
      }),
      { status: "frozen", packetComplete: false, reason: "expected_inventory" },
    );
    await run(target, "UPDATE workspace_projects SET metadata_version=2 WHERE id=?", B.projectId);
    assert.deepEqual(await verifyWorkspaceRestoreEvidenceBundle(target, ledger, bundle), {
      status: "frozen",
      packetComplete: false,
      reason: "workspace_evidence",
    });
    await run(target, "UPDATE workspace_projects SET metadata_version=3 WHERE id=?", B.projectId);
    assert.deepEqual(await verifyWorkspaceRestoreEvidenceBundle(target, ledger, bundle), valid);
  }
  console.log(
    withMetadata
      ? "PASS actual D1 operator close + erase + stopped artifact replay: erased metadata receipts and cancel markers gone; survivor v6 exact receipt chain, cancel marker and working slot; tampered version refused; source frozen"
      : "PASS actual D1 operator close + erase + stopped artifact replay: erased owner's working slot gone, survivor exact, v4 bundle and global counter verified while source frozen",
  );
} finally {
  await restore?.close();
  await srcRuntime?.dispose();
  await ledgerRuntime.dispose();
  await rm(root, { recursive: true, force: true });
}
