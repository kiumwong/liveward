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

const P = "11111111-1111-4111-8111-111111111111";
const R1 = "22222222-2222-4222-8222-222222222222";
const R2 = "33333333-3333-4333-8333-333333333333";
const ON = { WORKSPACE_MOUNT_ENABLED: "true", CANONICAL_CLIENT_ENABLED: "true" };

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

test("flags default-off: both exact 'true' required, publish/FE-1 off", async () => {
  assert.equal(adapterEnabled({}), false);
  assert.equal(adapterEnabled({ WORKSPACE_MOUNT_ENABLED: "true" }), false);
  assert.equal(adapterEnabled(ON), true);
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
          draftVersion: 1,
          revisionId: R1,
          revision: { id: "rev-" + R1, html: "<p>a</p>" },
        },
      },
      P,
    ).project.html,
    "<p>a</p>",
  );
  assert.equal(
    adaptReopen(
      { status: "empty", project: { id: P, draftVersion: 0, revisionId: null, revision: null } },
      P,
    ).project.html,
    "",
  );
  const u = adaptReopen(
    {
      status: "unsupported_revision",
      project: { id: P, draftVersion: 3, revisionId: R1, revision: { id: "rev-" + R1 } },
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
    { status: "ok", projectId: P, revisionId: R1, draftVersion: 1, revisions: [] },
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
      check: async () => ({ status: "confirmed", revisionId: R2, draftVersion: 2 }),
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

test("session_changed closes lease, clears heads, next call recaptures", async () => {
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
    assert.equal((await a[fn](P)).reason, reason);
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

test("a late old-lease reopen cannot paint after a new verified lease is captured", async () => {
  let release, started;
  const begun = new Promise((resolve) => {
    started = resolve;
  });
  const held = new Promise((resolve) => {
    release = resolve;
  });
  const old = fakeLease(
    okClient({
      reopen: async () => {
        started();
        return held;
      },
    }),
  );
  const next = fakeLease(okClient());
  const leases = [old, next];
  const rendered = [];
  const a = createCanonicalAdapter({
    flags: ON,
    captureClient: async () => leases.shift(),
    setDraftHtml: (html) => rendered.push(html),
  });
  const opening = a.open(P);
  await begun;
  await a.refresh();
  release(await okClient().reopen());
  assert.equal((await opening).reason, "session_changed");
  assert.deepEqual(rendered, []);
  assert.equal(a.head(P), null);
  assert.equal(next.closed, false);
});

test("a late refusal from old lease cannot close the refreshed lease", async () => {
  let release, started;
  const begun = new Promise((resolve) => {
    started = resolve;
  });
  const held = new Promise((resolve) => {
    release = resolve;
  });
  const old = fakeLease(
    okClient({
      list: async () => {
        started();
        return held;
      },
    }),
  );
  const next = fakeLease(okClient());
  const leases = [old, next];
  const a = createCanonicalAdapter({ flags: ON, captureClient: async () => leases.shift() });
  const listing = a.list();
  await begun;
  await a.refresh();
  release({ status: "session_changed" });
  assert.equal((await listing).reason, "session_changed");
  assert.equal(next.closed, false);
  assert.equal((await a.list()).action, "accept");
});

test("replacing an expired lease cannot dispatch a save with its former project head", async () => {
  let live = true;
  let saves = 0;
  const old = fakeLease(okClient(), { current: () => live });
  const next = fakeLease(
    okClient({
      save: async () => {
        saves++;
        return { status: "confirmed", revisionId: R2, draftVersion: 2 };
      },
    }),
  );
  const leases = [old, next];
  const a = createCanonicalAdapter({ flags: ON, captureClient: async () => leases.shift() });
  await a.open(P);
  live = false;
  const saved = await a.save(P, "<p>old private content</p>");
  assert.equal(saved.reason, "session_changed");
  assert.equal(saves, 0);
  assert.equal(a.head(P), null);
});

test("a late save acknowledgement cannot establish a head in a refreshed lease", async () => {
  let release, started;
  const begun = new Promise((resolve) => {
    started = resolve;
  });
  const held = new Promise((resolve) => {
    release = resolve;
  });
  const old = fakeLease(
    okClient({
      save: async () => {
        started();
        return held;
      },
    }),
  );
  const next = fakeLease(okClient());
  const leases = [old, next];
  const a = createCanonicalAdapter({ flags: ON, captureClient: async () => leases.shift() });
  await a.open(P);
  const saving = a.save(P, "<p>changed</p>");
  await begun;
  await a.refresh();
  release({ status: "confirmed", revisionId: R2, draftVersion: 2 });
  assert.equal((await saving).reason, "session_changed");
  assert.equal(a.head(P), null);
});

test("refresh fences an unfinished capture; a late capture is closed", async () => {
  let release, started;
  const begun = new Promise((resolve) => {
    started = resolve;
  });
  const held = new Promise((resolve) => {
    release = resolve;
  });
  const old = fakeLease(okClient());
  const next = fakeLease(okClient());
  let captures = 0;
  const a = createCanonicalAdapter({
    flags: ON,
    captureClient: async () => {
      if (++captures === 1) {
        started();
        return held;
      }
      return next;
    },
  });
  const first = a.list();
  await begun;
  assert.equal((await a.refresh()).action, "accept");
  release(old);
  assert.equal((await first).action, "blocked");
  assert.equal(old.closed, true);
  assert.equal(next.closed, false);
  assert.equal((await a.list()).action, "accept");
});

test("history cannot grant a newer write base without explicitly reopening", async () => {
  let dispatched = 0;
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
        dispatched++;
        return { status: "confirmed", revisionId: R2, draftVersion: 3 };
      },
    }),
  );
  await a.open(P);
  await a.history(P);
  assert.equal((await a.save(P, "<p>old editor content</p>")).reason, "newer_revision");
  assert.equal(dispatched, 0);
});

test("history by itself does not authorize editing a revision never reopened", async () => {
  let dispatched = 0;
  const a = adapter(
    okClient({
      save: async () => {
        dispatched++;
        return { status: "confirmed", revisionId: R2, draftVersion: 2 };
      },
    }),
  );
  await a.history(P);
  assert.equal((await a.save(P, "<p>not loaded</p>")).reason, "no_head");
  assert.equal(dispatched, 0);
});

test("newer_revision receipt outcome requires explicit reopen before Save", async () => {
  let dispatched = 0;
  const a = adapter(
    okClient({
      save: async () => {
        dispatched++;
        return { status: "outcome_unconfirmed" };
      },
      check: async () => ({ status: "newer_revision", revisionId: R2, draftVersion: 2 }),
    }),
  );
  await a.open(P);
  await a.save(P, "<p>old edits</p>");
  await a.check(P);
  assert.equal((await a.save(P, "<p>new edits based on old content</p>")).reason, "newer_revision");
  assert.equal(dispatched, 1);
});

test("an explicit exact newer reopen restores the current write base", async () => {
  let count = 0;
  let written;
  const a = adapter(
    okClient({
      reopen: async () => {
        if (++count === 1) return okClient().reopen();
        return {
          status: "ok",
          project: {
            id: P,
            draftVersion: 2,
            revisionId: R2,
            revision: { id: "rev-" + R2, html: "<p>newer</p>" },
          },
        };
      },
      history: async () => ({
        status: "ok",
        projectId: P,
        revisionId: R2,
        draftVersion: 2,
        revisions: [{ revisionId: R2, createdAt: 1766300000000 }],
      }),
      save: async (input) => {
        written = input;
        return { status: "confirmed", revisionId: R1, draftVersion: 3 };
      },
    }),
  );
  await a.open(P);
  await a.history(P);
  assert.equal((await a.save(P, "<p>old</p>")).reason, "newer_revision");
  assert.equal((await a.open(P)).project.html, "<p>newer</p>");
  assert.equal((await a.save(P, "<p>safe edit</p>")).kind, "saved");
  assert.deepEqual(written, {
    projectId: P,
    baseRevisionId: R2,
    draftVersion: 2,
    html: "<p>safe edit</p>",
  });
});
