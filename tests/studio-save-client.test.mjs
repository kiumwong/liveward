import assert from "node:assert/strict";
import test from "node:test";
import { createStudioSaveClient } from "../src/workspace/studio-save-client.mjs";
import { PRODUCTION_STUDIO_MODE } from "../src/workspace/studio-client-mode.mjs";

const projectId = "11111111-1111-4111-8111-111111111111";
const operationId = "22222222-2222-4222-8222-222222222222";
const receiptId = "33333333-3333-4333-8333-333333333333";
const otherId = "44444444-4444-4444-8444-444444444444";
const html = "<html><body>Original</body></html>";
const hash = Buffer.from(
  await crypto.subtle.digest("SHA-256", new TextEncoder().encode(html)),
).toString("hex");

function fixture({ draftVersion = 1, revisionId = receiptId, structured = false } = {}) {
  let record = {
    projectId,
    operationId,
    baseRevisionId: null,
    draftVersion: 0,
    contentHash: hash,
  };
  const calls = [];
  const journal = {
    read: async () => record,
    clear: async (project, op) => {
      if (project !== projectId || op !== record?.operationId) return false;
      record = null;
      return true;
    },
  };
  const client = createStudioSaveClient({
    mode: "test",
    journal,
    transport: async (path, init) => {
      calls.push({ path, method: init.method });
      if (path.endsWith(operationId)) {
        return Response.json({ status: "recorded", revisionId: receiptId, draftVersion: 1 });
      }
      const revision = structured
        ? { id: "rev-" + revisionId, sectionContractVersion: 1, sections: [] }
        : { id: "rev-" + revisionId, documentContractVersion: 1, html };
      return Response.json({
        project: { id: projectId, revisionId, draftVersion, revision },
      });
    },
  });
  return { client, calls, pending: () => record };
}

test("same-version different revision is uncertain, never clears the pending save", async () => {
  for (const structured of [false, true]) {
    const { client, calls, pending } = fixture({ revisionId: otherId, structured });
    assert.deepEqual(await client.check(projectId), { status: "outcome_unconfirmed" });
    assert.equal(pending().operationId, operationId);
    assert.ok(calls.every(({ method }) => method === "GET"));
  }
});

test("newer structured pointer settles the old receipt without sending HTML", async () => {
  const { client, calls, pending } = fixture({
    draftVersion: 2,
    revisionId: otherId,
    structured: true,
  });
  assert.deepEqual(await client.check(projectId), {
    status: "newer_revision",
    revisionId: otherId,
    draftVersion: 2,
  });
  assert.equal(pending(), null);
  assert.ok(calls.every(({ method }) => method === "GET"));
});

test("receipt pointing to its own non-document revision cannot confirm HTML", async () => {
  const { client, pending } = fixture({ structured: true });
  assert.deepEqual(await client.check(projectId), { status: "outcome_unconfirmed" });
  assert.equal(pending().operationId, operationId);
});

function freshSaveFixture({ afterReserve, afterRead, afterPost, reply } = {}) {
  let record = null;
  let epoch = 1;
  const captured = epoch;
  const calls = [];
  const switchAccount = () => epoch++;
  const client = createStudioSaveClient({
    mode: "test",
    newId: () => operationId,
    contextIsCurrent: () => epoch === captured,
    allowTransfer: () => true,
    journal: {
      read: async () => record,
      reserve: async (value) => {
        record = value;
        afterReserve?.(switchAccount);
        return true;
      },
      clear: async () => {
        record = null;
        return true;
      },
    },
    transport: async (path, init) => {
      calls.push(init.method);
      if (init.method === "POST") {
        afterPost?.(switchAccount);
        return reply();
      }
      afterRead?.(switchAccount);
      return Response.json({
        project: { id: projectId, revisionId: null, draftVersion: 0, revision: null },
      });
    },
  });
  return {
    client,
    calls,
    switchAccount,
    pending: () => record,
    save: () => client.save({ projectId, baseRevisionId: null, draftVersion: 0, html }),
  };
}

test("only exact definitive server refusals clear a first-attempt journal", async () => {
  for (const [status, code, expected] of [
    [409, "conflict", "conflict"],
    [503, "capacity_unavailable", "capacity"],
  ]) {
    const exact = freshSaveFixture({
      reply: () => Response.json({ error: code }, { status }),
    });
    assert.deepEqual(await exact.save(), { status: expected });
    assert.equal(exact.pending(), null);
    for (const body of [{ error: "unexpected" }, { error: code, extra: true }]) {
      const ambiguous = freshSaveFixture({
        reply: () => Response.json(body, { status }),
      });
      assert.deepEqual(await ambiguous.save(), { status: "outcome_unconfirmed" });
      assert.equal(ambiguous.pending().operationId, operationId);
      assert.deepEqual(ambiguous.calls, ["GET", "POST"]);
    }
  }
  const nonJson = freshSaveFixture({
    reply: () => new Response("Unexpected proxy response", { status: 409 }),
  });
  assert.deepEqual(await nonJson.save(), { status: "outcome_unconfirmed" });
  assert.equal(nonJson.pending().operationId, operationId);
});

test("account epoch changes stop new document transfer and suppress stale results", async () => {
  for (const hook of ["afterRead", "afterReserve", "afterPost"]) {
    const f = freshSaveFixture({
      [hook]: (change) => change(),
      reply: () => Response.json({ revisionId: receiptId, draftVersion: 1 }),
    });
    assert.deepEqual(await f.save(), { status: "session_changed" });
    assert.deepEqual(f.calls, hook === "afterPost" ? ["GET", "POST"] : ["GET"]);
    assert.equal(f.pending()?.operationId ?? null, hook === "afterRead" ? null : operationId);
    assert.deepEqual(await f.client.reopen(projectId), { status: "session_changed" });
    assert.deepEqual(await f.client.check(projectId), { status: "session_changed" });
    assert.deepEqual(await f.client.replay(projectId, html), { status: "session_changed" });
    assert.deepEqual(f.calls, hook === "afterPost" ? ["GET", "POST"] : ["GET"]);
  }
});

test("old-session rejected requests retain metadata and suppress stale notices", async () => {
  for (const phase of ["transport", "body"]) {
    for (const switched of [false, true]) {
      let fail;
      let entered;
      const started = new Promise((resolve) => {
        entered = resolve;
      });
      const rejectLater = () =>
        new Promise((resolve, reject) => {
          fail = reject;
          entered();
        });
      const f = freshSaveFixture({
        reply: () => {
          if (phase === "transport") return rejectLater();
          return { status: 200, json: rejectLater };
        },
      });
      const save = f.save();
      await started;
      if (switched) f.switchAccount();
      fail(Error("synthetic rejection"));
      assert.deepEqual(await save, {
        status: switched ? "session_changed" : "outcome_unconfirmed",
      });
      assert.equal(f.pending().operationId, operationId);
      assert.deepEqual(f.calls, ["GET", "POST"]);
    }
  }
});

test("stale in-flight handles and unavailable context sensors fail closed", async () => {
  let active = true;
  let calls = 0;
  let finish;
  let entered;
  const started = new Promise((resolve) => {
    entered = resolve;
  });
  const client = createStudioSaveClient({
    mode: "test",
    contextIsCurrent() {
      if (!active) throw Error("identity provider disposed");
      return true;
    },
    transport: async () => {
      calls++;
      entered();
      return new Promise((resolve) => {
        finish = resolve;
      });
    },
  });
  const pending = client.reopen(projectId);
  await started;
  assert.deepEqual(await client.reopen(projectId), { status: "busy" });
  active = false;
  // A new call on the obsolete controller must not surface a stale busy state.
  assert.deepEqual(await client.reopen(projectId), { status: "session_changed" });
  finish(
    Response.json({
      project: { id: projectId, revisionId: null, draftVersion: 0, revision: null },
    }),
  );
  assert.deepEqual(await pending, { status: "session_changed" });
  assert.deepEqual(await client.reopen(projectId), { status: "session_changed" });
  assert.equal(calls, 1);
});

const summary = { id: projectId, title: "Synthetic site", inputVersion: 1, revisionId: receiptId };
const metadata = (draftVersion = 1, revisionId = receiptId) => ({
  projectId,
  draftVersion,
  revisionId,
  revisions: revisionId === null ? [] : [{ revisionId, createdAt: 1000 }],
});
const deniedJournal = {
  read() {
    throw Error("no storage");
  },
  reserve() {
    throw Error("no storage");
  },
  clear() {
    throw Error("no storage");
  },
};

test("list and history are read-only and usable even with storage denied", async () => {
  const calls = [];
  const client = createStudioSaveClient({
    mode: "test",
    journal: deniedJournal,
    transport: async (path, init) => {
      calls.push([path, init.method]);
      return Response.json(path.endsWith("/history") ? metadata() : { projects: [summary] });
    },
  });
  assert.deepEqual(await client.list(), { status: "ok", projects: [summary] });
  assert.deepEqual(await client.history(projectId), { status: "ok", ...metadata() });
  assert.deepEqual(calls, [
    ["/api/projects", "GET"],
    ["/api/projects/" + projectId + "/history", "GET"],
  ]);
  assert.deepEqual(await client.history("invalid"), { status: "invalid" });
  assert.equal(calls.length, 2);
});

test("list and history reject malformed, duplicate, cross-project and over-limit envelopes", async () => {
  let value;
  const client = createStudioSaveClient({
    mode: "test",
    journal: deniedJournal,
    transport: async () => Response.json(value),
  });
  const badLists = [
    { projects: [summary, summary] },
    { projects: [{ ...summary, owner: "unexpected" }] },
    { projects: [{ ...summary, title: "" }] },
    { projects: Array(51).fill(summary) },
    { projects: [], extra: true },
  ];
  for (value of badLists) assert.deepEqual(await client.list(), { status: "outcome_unconfirmed" });
  const badHistories = [
    { ...metadata(), projectId: otherId },
    { ...metadata(), revisions: [{ revisionId: receiptId, createdAt: 1000, html }] },
    { ...metadata(), revisions: [{ revisionId: receiptId, createdAt: -1 }] },
    { ...metadata(), revisions: [{ revisionId: otherId, createdAt: 1000 }] },
    { ...metadata(), revisions: [...metadata().revisions, ...metadata().revisions] },
    { ...metadata(), revisions: Array(201).fill(metadata().revisions[0]) },
    { ...metadata(), draftVersion: 0 },
  ];
  for (value of badHistories)
    assert.deepEqual(await client.history(projectId), { status: "outcome_unconfirmed" });
  value = metadata(0, null);
  assert.deepEqual(await client.history(projectId), { status: "ok", ...value });
});

test("held R1 history cannot move a confirmed R2 save, with no extra mutation", async () => {
  let release;
  const hold = new Promise((resolve) => {
    release = resolve;
  });
  let current = receiptId,
    version = 1,
    pending = null;
  const calls = [];
  const client = createStudioSaveClient({
    mode: "test",
    newId: () => operationId,
    allowTransfer: () => true,
    journal: {
      read: async () => pending,
      reserve: async (r) => {
        pending = r;
        return true;
      },
      clear: async () => {
        pending = null;
        return true;
      },
    },
    transport: async (path, init) => {
      calls.push(init.method);
      if (path.endsWith("/history")) {
        await hold;
        return Response.json(metadata());
      }
      if (init.method === "POST") {
        current = otherId;
        version = 2;
        return Response.json({ revisionId: current, draftVersion: version });
      }
      return Response.json({
        project: {
          id: projectId,
          revisionId: current,
          draftVersion: version,
          revision: { id: "rev-" + current, documentContractVersion: 1, html },
        },
      });
    },
  });
  const old = client.history(projectId);
  const saved = await client.save({ projectId, baseRevisionId: receiptId, draftVersion: 1, html });
  assert.equal(saved.status, "confirmed");
  assert.equal(saved.revisionId, otherId);
  release();
  assert.deepEqual(await old, { status: "stale_history" });
  assert.deepEqual(calls, ["GET", "GET", "POST", "GET"]);
  assert.equal(pending, null);
  assert.deepEqual(await client.history(projectId, 2), { status: "stale_history" });
});

test("late list and history cannot return private metadata after owner invalidation", async () => {
  for (const action of ["list", "history"]) {
    let active = true,
      release;
    const held = new Promise((resolve) => {
      release = resolve;
    });
    const client = createStudioSaveClient({
      mode: "test",
      journal: deniedJournal,
      contextIsCurrent: () => active,
      transport: async () => {
        await held;
        return Response.json(action === "list" ? { projects: [summary] } : metadata());
      },
    });
    const result = action === "list" ? client.list() : client.history(projectId);
    active = false;
    release();
    assert.deepEqual(await result, { status: "session_changed" });
  }
});

const createInput = { operationId, title: " Synthetic site ", brief: "Brief" };
const briefInput = { projectId, operationId, expectedInputVersion: 1, brief: "Updated brief" };
const mutationReceipt = (inputVersion = 1, replacementId = projectId) => ({
  project: { id: replacementId, title: "Synthetic site", inputVersion, revisionId: null },
});

test("create/brief require explicit transfer permission and valid operation intent", async () => {
  let calls = 0;
  const transport = async () => {
    calls++;
    return Response.json({});
  };
  const denied = createStudioSaveClient({ mode: "test", transport, journal: deniedJournal });
  assert.deepEqual(await denied.createProject(createInput), { status: "local_only" });
  assert.deepEqual(await denied.saveBrief(briefInput), { status: "local_only" });
  const client = createStudioSaveClient({
    mode: "test",
    transport,
    journal: deniedJournal,
    allowBriefTransfer: () => true,
  });
  for (const input of [
    { ...createInput, operationId: "invalid" },
    { ...createInput, title: " " },
    { ...createInput, brief: "x".repeat(4001) },
  ])
    assert.deepEqual(await client.createProject(input), { status: "invalid" });
  for (const input of [
    { ...briefInput, operationId: "invalid" },
    { ...briefInput, expectedInputVersion: 0 },
    { ...briefInput, brief: "x".repeat(4001) },
  ])
    assert.deepEqual(await client.saveBrief(input), { status: "invalid" });
  assert.equal(calls, 0);
});

test("create/brief send original operation IDs and return acknowledgement, never a draft pointer", async () => {
  const calls = [];
  const client = createStudioSaveClient({
    mode: "test",
    journal: deniedJournal,
    allowBriefTransfer: () => true,
    transport: async (path, init) => {
      calls.push({ path, method: init.method, body: JSON.parse(init.body) });
      return Response.json(mutationReceipt(init.method === "POST" ? 1 : 2), {
        status: init.method === "POST" ? 201 : 200,
      });
    },
  });
  assert.deepEqual(await client.createProject(createInput), {
    status: "accepted",
    operationId,
    projectId,
    inputVersion: 1,
    title: "Synthetic site",
  });
  assert.deepEqual(await client.saveBrief(briefInput), {
    status: "accepted",
    operationId,
    projectId,
    inputVersion: 2,
    title: "Synthetic site",
  });
  assert.deepEqual(calls, [
    { path: "/api/projects", method: "POST", body: { ...createInput, title: "Synthetic site" } },
    {
      path: "/api/projects/" + projectId,
      method: "PATCH",
      body: { operationId, expectedInputVersion: 1, brief: briefInput.brief },
    },
  ]);
});

test("malformed or ambiguous acknowledgement stays unknown; no automatic replay", async () => {
  let calls = 0,
    response;
  const client = createStudioSaveClient({
    mode: "test",
    journal: deniedJournal,
    allowBriefTransfer: () => true,
    transport: async () => {
      calls++;
      return response();
    },
  });
  for (response of [
    () => Response.json(mutationReceipt(), { status: 200 }),
    () => Response.json(mutationReceipt(2), { status: 201 }),
    () =>
      Response.json(
        { project: { ...mutationReceipt().project, revisionId: receiptId } },
        { status: 201 },
      ),
    () => {
      throw Error("lost reply");
    },
  ])
    assert.deepEqual(await client.createProject(createInput), { status: "outcome_unconfirmed" });
  response = () => Response.json(mutationReceipt(2, otherId));
  assert.deepEqual(await client.saveBrief(briefInput), { status: "outcome_unconfirmed" });
  response = () => Response.json({ error: "conflict" }, { status: 409 });
  assert.deepEqual(await client.saveBrief(briefInput), { status: "conflict" });
  assert.equal(calls, 6);
});

test("old lease invalidated during brief transfer policy or acknowledgement cannot submit/paint", async () => {
  for (const stage of ["policy", "reply"]) {
    let current = true,
      calls = 0;
    const client = createStudioSaveClient({
      mode: "test",
      journal: deniedJournal,
      contextIsCurrent: () => current,
      allowBriefTransfer: async () => {
        if (stage === "policy") current = false;
        return true;
      },
      transport: async () => {
        calls++;
        current = false;
        return Response.json(mutationReceipt(2));
      },
    });
    assert.deepEqual(await client.saveBrief(briefInput), { status: "session_changed" });
    assert.equal(calls, stage === "policy" ? 0 : 1);
  }
});

test("production-composition rolling capability is explicit, pause-safe, and requires a separate automatic transfer seam", async () => {
  let capability = { available: false, writeAllowed: false };
  let limited = false;
  let writes = 0,
    transfers = 0;
  const calls = [];
  const transport = async (path, init) => {
    calls.push({ path, method: init.method });
    if (path === "/api/workspace/rolling-capability") return Response.json(capability);
    if (path.endsWith("/rolling-draft") && init.method === "GET")
      return Response.json({
        rolling: {
          token: operationId,
          baseRevisionId: receiptId,
          draftVersion: 1,
          html,
          updatedAt: 1000,
          stale: false,
        },
      });
    if (path.endsWith("/rolling-draft") && init.method === "PUT") {
      writes++;
      if (limited) return Response.json({ error: "rolling_limit" }, { status: 429 });
      const body = JSON.parse(init.body);
      return Response.json({ token: body.operationId, baseRevisionId: receiptId, draftVersion: 1 });
    }
    return Response.json({
      project: {
        id: projectId,
        revisionId: receiptId,
        draftVersion: 1,
        revision: { id: "rev-" + receiptId, documentContractVersion: 1, html },
      },
    });
  };
  const client = createStudioSaveClient({
    mode: PRODUCTION_STUDIO_MODE,
    rollingAutosave: true,
    transport,
    journal: { read: async () => null },
    allowTransfer: () => {
      throw Error("automatic write must not use Save consent");
    },
    allowRollingTransfer: ({ projectId: p, baseRevisionId, html: h }) => {
      transfers++;
      return p === projectId && baseRevisionId === receiptId && h === html;
    },
  });
  assert.deepEqual(await client.readRolling(projectId), { status: "disabled" });
  assert.deepEqual(
    calls.map((x) => x.path),
    ["/api/workspace/rolling-capability"],
  );
  capability = { available: true, writeAllowed: false };
  const recovered = await client.readRolling(projectId);
  assert.equal(recovered.rolling.html, html);
  assert.equal(recovered.writeAllowed, false);
  const args = {
    projectId,
    operationId: otherId,
    baseRevisionId: receiptId,
    draftVersion: 1,
    expectedToken: operationId,
    html,
  };
  assert.deepEqual(await client.putRolling(args), { status: "rolling_paused" });
  assert.equal(transfers, 0);
  assert.equal(writes, 0);
  capability = { available: true, writeAllowed: true };
  await client.readRolling(projectId);
  const saved = await client.putRolling(args);
  assert.equal(saved.status, "confirmed");
  assert.equal(transfers, 1);
  assert.equal(writes, 1);
  const withoutIntent = createStudioSaveClient({
    mode: PRODUCTION_STUDIO_MODE,
    rollingAutosave: true,
    transport,
    allowTransfer: () => true,
    journal: { read: async () => null },
  });
  assert.deepEqual(await withoutIntent.putRolling(args), { status: "local_only" });
  assert.equal(writes, 1);
  limited = true;
  assert.deepEqual(await client.putRolling(args), { status: "rolling_limit" });
  assert.equal(writes, 2);
  capability = { available: false, writeAllowed: true };
  assert.deepEqual(await client.readRolling(projectId), { status: "outcome_unconfirmed" });
});
