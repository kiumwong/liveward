import test from "node:test";
import assert from "node:assert/strict";
import {
  adapterEnabled,
  mapStatus,
  adaptList,
  adaptReopen,
  adaptHistoryResult,
  adaptReceiptResult,
  createCanonicalAdapter,
} from "../public/canonical-adapter.mjs";

const sha = async (html) =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(html)))]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
const P = "11111111-1111-4111-8111-111111111111";
const R1 = "22222222-2222-4222-8222-222222222222";
const R2 = "33333333-3333-4333-8333-333333333333";
const ON = { workspaceMountEnabled: true, canonicalClientEnabled: true };

function fakeLease(client, { current = () => true } = {}) {
  let closed = false;
  return {
    client,
    contextIsCurrent: () => !closed && current(),
    close: async () => {
      closed = true;
    },
    get closed() {
      return closed;
    },
  };
}
const okClient = (over = {}) => ({
  list: async () => ({
    status: "ok",
    projects: [{ id: P, title: "Cafe", inputVersion: 1, revisionId: R1 }],
  }),
  reopen: async () => ({
    status: "ok",
    project: {
      id: P,
      title: "Cafe",
      draftVersion: 1,
      revisionId: R1,
      revision: { id: "rev-" + R1, documentContractVersion: 1, html: "<h1>x</h1>" },
    },
  }),
  history: async () => ({
    status: "ok",
    projectId: P,
    revisionId: R1,
    draftVersion: 1,
    revisions: [{ revisionId: R1, createdAt: 1766300000000 }],
  }),
  save: async () => ({
    status: "confirmed",
    revisionId: R2,
    draftVersion: 2,
    contentHash: "a".repeat(64),
  }),
  check: async () => ({ status: "confirmed", revisionId: R2, draftVersion: 2 }),
  ...over,
});
const adapter = (client, over = {}) =>
  createCanonicalAdapter({ flags: ON, captureClient: async () => fakeLease(client), ...over });

test("flags default-off: both exact Boolean true required, publish/FE-1 off", async () => {
  assert.equal(adapterEnabled({}), false);
  assert.equal(adapterEnabled({ workspaceMountEnabled: true }), false);
  assert.equal(adapterEnabled(ON), true);
  assert.equal(
    adapterEnabled({ WORKSPACE_MOUNT_ENABLED: "true", CANONICAL_CLIENT_ENABLED: "true" }),
    false,
  );
  let captures = 0;
  const a = createCanonicalAdapter({
    flags: {},
    captureClient: async () => {
      captures++;
      return fakeLease(okClient());
    },
  });
  assert.equal((await a.list()).reason, "flag_off");
  assert.equal(captures, 0);
  assert.equal(a.fe1, false);
  assert.equal(a.publishGate().allowed, false);
});

test("mapStatus: session/unknown/conflict vocabulary, unknown status fails closed", () => {
  assert.equal(mapStatus("session_changed").quarantineBuffers, true);
  assert.equal(mapStatus("session_ended").reason, "signed_out");
  assert.equal(mapStatus("outcome_unconfirmed").unknown, true);
  assert.equal(mapStatus("pending_operation").unknown, true);
  assert.equal(mapStatus("stale_history").action, "discard");
  assert.equal(mapStatus("whatever").reason, "malformed_payload");
});

test("adaptList maps id->projectId, never synthesizes baseRevision/draftVersion", () => {
  const r = adaptList({
    status: "ok",
    projects: [{ id: P, title: "Cafe", inputVersion: 2, revisionId: null }],
  });
  assert.deepEqual(r.projects[0], {
    projectId: P,
    title: "Cafe",
    inputVersion: 2,
    revisionId: null,
    draftVersion: null,
    baseRevision: null,
  });
  assert.equal(
    adaptList({ status: "ok", projects: [{ id: "nope", title: "x", revisionId: null }] }).projects,
    null,
  );
  assert.equal(adaptList({ status: "session_changed" }).reason, "session_changed");
});

test("adaptReopen ok/empty/unsupported/malformed", () => {
  assert.equal(
    adaptReopen(
      {
        status: "ok",
        project: {
          id: P,
          title: "Cafe",
          draftVersion: 1,
          revisionId: R1,
          revision: { id: "rev-" + R1, documentContractVersion: 1, html: "<p>a</p>" },
        },
      },
      P,
    ).project.html,
    "<p>a</p>",
  );
  assert.equal(
    adaptReopen(
      {
        status: "empty",
        project: { id: P, title: "Cafe", draftVersion: 0, revisionId: null, revision: null },
      },
      P,
    ).project.html,
    "",
  );
  const u = adaptReopen(
    {
      status: "unsupported_revision",
      project: {
        id: P,
        title: "Cafe",
        draftVersion: 3,
        revisionId: R1,
        revision: { id: "rev-" + R1 },
      },
    },
    P,
  );
  assert.equal(u.reason, "unsupported_revision");
  assert.equal(u.project.html, null);
  assert.equal(
    adaptReopen(
      {
        status: "ok",
        project: {
          id: P,
          title: "Cafe",
          draftVersion: 1,
          revisionId: R1,
          revision: { id: "rev-" + R2, html: "x" },
        },
      },
      P,
    ).reason,
    "malformed_payload",
  );
});

test("adaptHistoryResult passes UUID payload through; stale paints nothing", () => {
  const ok = adaptHistoryResult(
    {
      status: "ok",
      projectId: P,
      revisionId: R1,
      draftVersion: 1,
      revisions: [{ revisionId: R1, createdAt: 1766300000000 }],
    },
    P,
  );
  assert.equal(ok.stale, false);
  assert.equal(ok.payload.draftVersion, 1);
  assert.deepEqual(adaptHistoryResult({ status: "stale_history" }, P).payload, null);
  assert.equal(
    adaptHistoryResult({ status: "ok", projectId: R2, draftVersion: 1, revisions: [] }, P).reason,
    "malformed_payload",
  );
});

test("adaptReceiptResult: confirmed->saved w/ UUID; no honest not_saved", () => {
  assert.equal(
    adaptReceiptResult({ status: "confirmed", revisionId: R2, draftVersion: 2 }).kind,
    "saved",
  );
  assert.equal(adaptReceiptResult({ status: "outcome_unconfirmed" }).kind, "still_unknown");
  assert.equal(
    adaptReceiptResult({ status: "confirmed", revisionId: "x", draftVersion: 2 }).unknown,
    true,
  );
});

test("list/open/history/save happy path tracks head, renders exact html", async () => {
  const rendered = [];
  const a = adapter(okClient(), { setDraftHtml: (html) => rendered.push(html) });
  assert.equal((await a.list()).projects[0].projectId, P);
  const opened = await a.open(P);
  assert.equal(opened.rendered, true);
  assert.deepEqual(rendered, ["<h1>x</h1>"]);
  assert.deepEqual(a.head(P), { revisionId: R1, draftVersion: 1 });
  assert.equal((await a.history(P)).stale, false);
  const saved = await a.save(P, "<h1>y</h1>");
  assert.equal(saved.kind, "saved");
  assert.deepEqual(a.head(P), { revisionId: R2, draftVersion: 2 });
});

test("save passes canonical shape {projectId,baseRevisionId,draftVersion,html}", async () => {
  let seen;
  const a = adapter(
    okClient({
      save: async (arg) => {
        seen = arg;
        return { status: "confirmed", revisionId: R2, draftVersion: 2 };
      },
    }),
  );
  await a.open(P);
  await a.save(P, "<p>z</p>");
  assert.deepEqual(seen, { projectId: P, baseRevisionId: R1, draftVersion: 1, html: "<p>z</p>" });
});

test("save blocked without head / without editor html; nothing dispatched", async () => {
  let saves = 0;
  const a = adapter(
    okClient({
      save: async () => {
        saves++;
        return { status: "confirmed", revisionId: R2, draftVersion: 2 };
      },
    }),
  );
  assert.equal((await a.save(P, "<p>x</p>")).reason, "no_head");
  await a.open(P);
  assert.equal((await a.save(P)).reason, "no_editor");
  assert.equal(saves, 0);
});

test("unknown receipt blocks all further save until check confirms", async () => {
  let saves = 0;
  const a = adapter(
    okClient({
      save: async () => {
        saves++;
        return { status: "outcome_unconfirmed" };
      },
      check: async () => ({
        status: "confirmed",
        revisionId: R2,
        draftVersion: 2,
        contentHash: await sha("<p>x</p>"),
      }),
    }),
  );
  await a.open(P);
  assert.equal((await a.save(P, "<p>x</p>")).unknown, true);
  assert.equal((await a.save(P, "<p>x2</p>")).reason, "unknown_receipt_pending");
  assert.equal(saves, 1);
  const checked = await a.check(P);
  assert.equal(checked.kind, "saved");
  assert.equal(checked.unknown, false);
  assert.deepEqual(a.head(P), { revisionId: R2, draftVersion: 2 });
});

test("check no_pending_operation does not clear adapter-observed unknown", async () => {
  const a = adapter(
    okClient({
      save: async () => ({ status: "pending_operation" }),
      check: async () => ({ status: "no_pending_operation" }),
    }),
  );
  await a.open(P);
  await a.save(P, "<p>x</p>");
  assert.equal((await a.check(P)).unknown, true);
  assert.equal(a.isUnknown(P), true);
});

test("check newer_revision clears unknown and observes newer head", async () => {
  const a = adapter(
    okClient({
      save: async () => ({ status: "outcome_unconfirmed" }),
      check: async () => ({ status: "newer_revision", revisionId: R2, draftVersion: 5 }),
    }),
  );
  await a.open(P);
  await a.save(P, "<p>x</p>");
  const r = await a.check(P);
  assert.equal(r.kind, "newer_revision");
  assert.equal(r.unknown, false);
  assert.deepEqual(a.head(P), { revisionId: R2, draftVersion: 5 });
});

test("history sends displayed draftVersion as minimum; stale_history discards", async () => {
  let minimum;
  const a = adapter(
    okClient({
      history: async (id, min) => {
        minimum = min;
        return { status: "stale_history" };
      },
    }),
  );
  await a.open(P);
  const r = await a.history(P);
  assert.equal(minimum, 1);
  assert.equal(r.stale, true);
  assert.equal(r.payload, null);
});

test("session_changed fences lease until explicit verified refresh", async () => {
  let captures = 0;
  const leases = [];
  const client = okClient({ list: async () => ({ status: "session_changed" }) });
  const a = createCanonicalAdapter({
    flags: ON,
    captureClient: async () => {
      captures++;
      const l = fakeLease(client);
      leases.push(l);
      return l;
    },
  });
  await a.open(P);
  assert.ok(a.head(P));
  assert.equal((await a.list()).reason, "session_changed");
  assert.equal(a.head(P), null);
  assert.equal(leases[0].closed, true);
  await a.list();
  assert.equal(captures, 1, "no implicit recapture after session change");
  await a.refresh({ identityChanged: true });
  assert.equal(captures, 2);
});

test("stale lease at paint time discards open/list/history", async () => {
  let live = true;
  const client = okClient({
    reopen: async () => {
      live = false;
      return okClient().reopen();
    },
  });
  const a = createCanonicalAdapter({
    flags: ON,
    captureClient: async () => fakeLease(client, { current: () => live }),
    setDraftHtml: () => assert.fail("must not paint"),
  });
  const r = await a.open(P);
  assert.equal(r.reason, "session_changed");
  assert.equal(r.project, null);
});

test("unsupported create/brief/rename/delete/restore send nothing", async () => {
  const a = adapter(okClient());
  for (const [fn, reason] of [
    ["create", "unsupported_create"],
    ["brief", "unsupported_brief"],
    ["renameProject", "unsupported_rename"],
    ["deleteProject", "unsupported_delete"],
    ["restoreRevision", "unsupported_restore"],
  ])
    assert.equal(
      (await a[fn](fn === "create" ? { operationId: P, title: "Example", brief: "Site" } : P))
        .reason,
      reason,
    );
});

test("storage_unavailable/local_only/conflict/capacity map to blocked/conflict, not unknown", async () => {
  for (const [status, action] of [
    ["storage_unavailable", "blocked"],
    ["local_only", "blocked"],
    ["conflict", "conflict"],
    ["capacity", "blocked"],
    ["busy", "blocked"],
  ]) {
    const a = adapter(okClient({ save: async () => ({ status }) }));
    await a.open(P);
    const r = await a.save(P, "<p>x</p>");
    assert.equal(r.action, action, status);
    assert.equal(a.isUnknown(P), false, status);
  }
});

test("invalid project id never reaches client", async () => {
  let calls = 0;
  const a = adapter(
    okClient({
      reopen: async () => {
        calls++;
        return { status: "ok" };
      },
    }),
  );
  assert.equal((await a.open("not-a-uuid")).reason, "invalid");
  assert.equal(calls, 0);
});

test("unrelated durable receipt cannot rebase an opened editor", async () => {
  let sends = 0;
  const a = adapter(
    okClient({
      check: async () => ({
        status: "confirmed",
        revisionId: R2,
        draftVersion: 2,
        contentHash: "a".repeat(64),
      }),
      save: async () => {
        sends++;
        return { status: "conflict" };
      },
    }),
  );
  await a.open(P);
  assert.equal((await a.check(P)).kind, "newer_revision");
  assert.equal((await a.save(P, "<p>stale</p>")).reason, "reopen_first");
  assert.equal(sends, 0);
});
test("pending operation with no same-editor digest cannot rebase", async () => {
  let sends = 0;
  const a = adapter(
    okClient({
      check: async () => ({
        status: "confirmed",
        revisionId: R2,
        draftVersion: 2,
        contentHash: await sha("<p>x</p>"),
      }),
      save: async () => {
        sends++;
        return { status: "pending_operation" };
      },
    }),
  );
  await a.open(P);
  await a.save(P, "<p>x</p>");
  assert.equal((await a.check(P)).kind, "newer_revision");
  assert.equal((await a.save(P, "<p>stale</p>")).reason, "reopen_first");
  assert.equal(sends, 1);
});
test("late open not_found is discarded after selecting another project", async () => {
  const Q = "55555555-5555-4555-8555-555555555555";
  let release, started;
  const began = new Promise((r) => {
      started = r;
    }),
    held = new Promise((r) => {
      release = r;
    });
  const a = adapter(
    okClient({
      reopen: async (id) => {
        if (id === P) {
          started();
          return held;
        }
        const other = await okClient().reopen();
        return { ...other, project: { ...other.project, id: Q } };
      },
    }),
  );
  const old = a.open(P);
  await began;
  assert.equal((await a.open(Q)).action, "accept");
  release({ status: "not_found" });
  assert.equal((await old).reason, "stale_selection");
});
test("History observing newer revision cannot grant an old editor a new write base", async () => {
  let sends = 0;
  const a = adapter(
    okClient({
      history: async () => ({
        status: "ok",
        projectId: P,
        revisionId: R2,
        draftVersion: 2,
        revisions: [{ revisionId: R2, createdAt: 1766300000000 }],
      }),
      save: async () => {
        sends++;
        return { status: "conflict" };
      },
    }),
  );
  await a.open(P);
  assert.equal((await a.history(P)).stale, false);
  assert.equal((await a.save(P, "<p>stale</p>")).reason, "reopen_first");
  assert.equal(sends, 0);
});

test("canonical list accepts created-but-unsaved projects and rejects zero input version", () => {
  const summary = { id: P, title: "New site", inputVersion: 1, revisionId: null };
  assert.equal(adaptList({ status: "ok", projects: [summary] }).projects[0].revisionId, null);
  assert.equal(
    adaptList({ status: "ok", projects: [{ ...summary, inputVersion: 0 }] }).projects,
    null,
  );
});
test("canonical History accepts numeric server timestamp only and requires actual head row", () => {
  const payload = {
    status: "ok",
    projectId: P,
    revisionId: R1,
    draftVersion: 1,
    revisions: [{ revisionId: R1, createdAt: 1766300000000 }],
  };
  assert.equal(adaptHistoryResult(payload, P).stale, false);
  for (const createdAt of ["2026-12-21", NaN, -1, 8.65e15])
    assert.equal(
      adaptHistoryResult({ ...payload, revisions: [{ revisionId: R1, createdAt }] }, P).stale,
      true,
    );
  assert.equal(adaptHistoryResult({ ...payload, revisions: [] }, P).stale, true);
});

test("local rolling adapter fences slot by selected project and does not advance immutable head", async () => {
  const token = "44444444-4444-4444-8444-444444444444";
  let written, promoted, reading;
  let finishRead;
  const client = okClient({
    putRolling: async (fields) => {
      written = fields;
      return { status: "confirmed", token };
    },
    readRolling: async () => {
      reading = true;
      return new Promise((resolve) => {
        finishRead = resolve;
      });
    },
    save: async (fields) => {
      promoted = fields;
      return { status: "confirmed", revisionId: R2, draftVersion: 2, contentHash: "a".repeat(64) };
    },
  });
  const off = adapter(client);
  assert.equal((await off.readRolling(P)).status, "disabled");
  const a = adapter(client, { rollingAutosave: true });
  await a.open(P, { paint: false });
  assert.equal(
    (await a.putRolling(P, { operationId: token, expectedToken: null, html: "<h1>edited</h1>" }))
      .status,
    "confirmed",
  );
  assert.equal(written.baseRevisionId, R1);
  assert.equal(written.draftVersion, 1);
  const saved = await a.save(P, "<h1>edited</h1>", {
    baseRevisionId: R1,
    draftVersion: 1,
    rollingToken: token,
  });
  assert.equal(saved.kind, "saved");
  assert.equal(promoted.rollingToken, token);
  const pending = a.readRolling(P);
  while (!reading) await new Promise((r) => setTimeout(r, 1));
  await a.refresh();
  finishRead({ status: "ok", rolling: { html: "private stale contents" } });
  assert.deepEqual(await pending, { status: "session_changed" });
});

test("#347 palette probe of open section site keeps selection for Redo receipt", async () => {
  let structured = false;
  const a = adapter(
    okClient({
      reopen: async () =>
        structured
          ? {
              status: "unsupported_revision",
              project: {
                id: P,
                title: "Cafe",
                draftVersion: 1,
                revisionId: R1,
                revision: { id: "rev-" + R1 },
              },
            }
          : {
              status: "ok",
              project: {
                id: P,
                title: "Cafe",
                draftVersion: 1,
                revisionId: R1,
                revision: { id: "rev-" + R1, documentContractVersion: 1, html: "<h1>x</h1>" },
              },
            },
    }),
  );
  assert.equal((await a.open(P)).action, "accept");
  structured = true;
  const probe = await a.open(P, { paint: false });
  assert.equal(probe.reason, "unsupported_revision");
  const receipt = a.advanceHeadFromSectionReceipt({
    projectId: P,
    baseRevisionId: R1,
    baseDraftVersion: 1,
    revisionId: R2,
    draftVersion: 2,
  });
  assert.equal(receipt.action, "accept");
});

test("#347 pendingOperation reads durable journal without settling it", async () => {
  const record = {
    projectId: P,
    operationId: R2,
    baseRevisionId: R1,
    draftVersion: 1,
    contentHash: "a".repeat(64),
  };
  let reads = 0;
  const a = createCanonicalAdapter({
    flags: ON,
    captureClient: async () => ({
      ...fakeLease(okClient()),
      journal: {
        read: async () => {
          reads++;
          return record;
        },
      },
    }),
  });
  assert.equal((await a.open(P)).action, "accept");
  const pending = await a.pendingOperation(P);
  assert.equal(pending.pending, true);
  assert.equal(pending.baseRevisionId, R1);
  assert.equal(reads, 1);
});
