import assert from "node:assert/strict";
import test from "node:test";
import { captureBoundWorkspaceJournal } from "../src/workspace/studio-bound-journal.mjs";
import { createStudioBindingController } from "../src/workspace/studio-binding-controller.mjs";
import { PRODUCTION_STUDIO_MODE } from "../src/workspace/studio-client-mode.mjs";

const projectId = "11111111-1111-4111-8111-111111111111";
const operationId = "22222222-2222-4222-8222-222222222222";
const otherId = "33333333-3333-4333-8333-333333333333";
const ref = (owner) => "w1_" + owner.repeat(43);
const record = {
  projectId,
  operationId,
  baseRevisionId: null,
  draftVersion: 0,
  contentHash: "a".repeat(64),
};
const deferred = () => {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { resolve, promise };
};
function fixture(mode = "test") {
  let owner = "A",
    now = 1000;
  const stores = new Map(),
    calls = [];
  const controller = createStudioBindingController({
    mode,
    hide: () => {},
    clock: () => now,
    setTimer: () => 1,
    clearTimer: () => {},
    readBinding: async () => ({
      status: "authenticated",
      accountRef: ref(owner),
      expiresAt: new Date(2000).toISOString(),
    }),
  });
  const journalFactory = ({ name }) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const store = stores.get(name);
    calls.push(["open", name]);
    return {
      read: async (key) => {
        calls.push(["read", key]);
        return store.get(key) ?? null;
      },
      reserve: async (value) => {
        calls.push(["reserve", value]);
        if (store.has(value.projectId)) return false;
        store.set(value.projectId, value);
        return true;
      },
      clear: async (key, operation) => {
        calls.push(["clear", key]);
        if (store.get(key)?.operationId !== operation) return false;
        store.delete(key);
        return true;
      },
      close: async () => {
        calls.push(["close", name]);
      },
    };
  };
  const capture = (extra) =>
    captureBoundWorkspaceJournal({
      mode,
      controller,
      name: mode === "test" ? "lw-test-pending" : "lw-workspace-v1-pending",
      journalFactory,
      ...extra,
    });
  const switchTo = async (value) => {
    owner = value;
    return controller.refresh();
  };
  return {
    controller,
    capture,
    switchTo,
    stores,
    calls,
    time: (value) => {
      now = value;
    },
    journalFactory,
  };
}

test("no unverified session means no journal allocation", async () => {
  const f = fixture();
  assert.equal(await f.capture(), null);
  assert.equal(f.calls.length, 0);
});
test("non-test and user-like database names are refused", async () => {
  const f = fixture();
  await f.switchTo("A");
  for (const extra of [
    { mode: "public" },
    { name: "user@example.invalid" },
    { name: "lw-test-../bad" },
    { name: "lw-test-" },
  ])
    await assert.rejects(f.capture(extra), /configuration/);
  assert.equal(f.calls.length, 0);
});
test("namespace is hashed, stable within owner and never raw binding", async () => {
  const f = fixture();
  await f.switchTo("A");
  const a = await f.capture();
  await a.reserve(record);
  await f.switchTo("A");
  const a2 = await f.capture();
  assert.deepEqual(await a2.read(projectId), record);
  const names = [...f.stores.keys()];
  assert.equal(names.length, 1);
  assert.match(names[0], /^lw-test-pending-owner-[a-f0-9]{64}$/);
  assert.equal(names[0].includes(ref("A")), false);
  await a2.close();
});
test("different account cannot read pending identity for the same project", async () => {
  const f = fixture();
  await f.switchTo("A");
  await (await f.capture()).reserve(record);
  await f.switchTo("B");
  const b = await f.capture();
  assert.equal(await b.read(projectId), null);
  assert.equal(f.stores.size, 2);
});
test("different account cannot clear another account's receipt", async () => {
  const f = fixture();
  await f.switchTo("A");
  await (await f.capture()).reserve(record);
  await f.switchTo("B");
  assert.equal(await (await f.capture()).clear(projectId, operationId), false);
  await f.switchTo("A");
  assert.deepEqual(await (await f.capture()).read(projectId), record);
});
test("same project reservations across different owners never collide", async () => {
  const f = fixture();
  await f.switchTo("A");
  assert.equal(await (await f.capture()).reserve(record), true);
  await f.switchTo("B");
  assert.equal(await (await f.capture()).reserve({ ...record, operationId: otherId }), true);
  assert.equal((await (await f.capture()).read(projectId)).operationId, otherId);
  await f.switchTo("A");
  assert.equal((await (await f.capture()).read(projectId)).operationId, operationId);
});
test("same-owner simultaneous captures use one reservation key", async () => {
  const f = fixture();
  await f.switchTo("A");
  const [a, b] = await Promise.all([f.capture(), f.capture()]);
  assert.deepEqual((await Promise.all([a.reserve(record), b.reserve(record)])).sort(), [
    false,
    true,
  ]);
  assert.equal(await b.clear(projectId, otherId), false);
  assert.equal(await a.clear(projectId, operationId), true);
  assert.equal(await b.read(projectId), null);
});
test("only bounded metadata is persisted even with extra private fields", async () => {
  const f = fixture();
  await f.switchTo("A");
  const a = await f.capture();
  assert.equal(
    await a.reserve({ ...record, html: "private", email: "private", accountRef: ref("A") }),
    true,
  );
  assert.deepEqual(await a.read(projectId), record);
  assert.deepEqual(f.calls.find((x) => x[0] === "reserve")[1], record);
});
for (const [label, invalid] of [
  ["invalid project", { projectId: "private" }],
  ["invalid operation", { operationId: "private" }],
  ["invalid base revision", { baseRevisionId: otherId }],
  ["invalid version", { draftVersion: -1 }],
  ["invalid hash", { contentHash: "private" }],
]) {
  test(label + " cannot reach storage", async () => {
    const f = fixture();
    await f.switchTo("A");
    const a = await f.capture();
    await assert.rejects(a.reserve({ ...record, ...invalid }), /metadata/);
    assert.equal(
      f.calls.some((x) => x[0] === "reserve"),
      false,
    );
  });
}
test("malformed stored metadata is not exposed", async () => {
  const f = fixture();
  await f.switchTo("A");
  const a = await f.capture();
  [...f.stores.values()][0].set(projectId, { ...record, html: "secret" });
  await assert.rejects(a.read(projectId), /stored metadata/);
});
test("stale capture cannot dispatch any read, reserve or clear", async () => {
  const f = fixture();
  await f.switchTo("A");
  const a = await f.capture();
  await f.switchTo("B");
  const count = f.calls.length;
  await assert.rejects(a.read(projectId), /lease changed/);
  await assert.rejects(a.reserve(record), /lease changed/);
  await assert.rejects(a.clear(projectId, operationId), /lease changed/);
  assert.equal(f.calls.length, count);
});
for (const method of ["read", "reserve", "clear"]) {
  test("invalidation settles pending " + method + " without leaking late value", async () => {
    const f = fixture(),
      d = deferred();
    await f.switchTo("A");
    const a = await f.capture({
      journalFactory: (config) => ({ ...f.journalFactory(config), [method]: () => d.promise }),
    });
    const args =
      method === "read" ? [projectId] : method === "reserve" ? [record] : [projectId, operationId];
    const pending = a[method](...args);
    f.controller.invalidate();
    await assert.rejects(pending, /lease changed/);
    d.resolve(method === "read" ? record : true);
    await Promise.resolve();
  });
}
test("binding switched while hashing cannot allocate old namespace", async () => {
  const f = fixture();
  await f.switchTo("A");
  const pending = f.capture();
  await f.switchTo("B");
  assert.equal(await pending, null);
  assert.equal(f.stores.size, 0);
});
test("close is terminal for capture and retains metadata for later same owner", async () => {
  const f = fixture();
  await f.switchTo("A");
  const a = await f.capture();
  await a.reserve(record);
  await Promise.all([a.close(), a.close()]);
  await assert.rejects(a.read(projectId), /lease changed/);
  const again = await f.capture();
  assert.deepEqual(await again.read(projectId), record);
  assert.equal(f.calls.filter((x) => x[0] === "close").length, 1);
});

test("local rolling promotion receipt retains only bounded metadata, never the working HTML", async () => {
  const f = fixture();
  await f.switchTo("A");
  const a = await f.capture();
  const rolling = {
    ...record,
    baseRevisionId: otherId,
    draftVersion: 1,
    rollingToken: "44444444-4444-4444-8444-444444444444",
  };
  assert.equal(await a.reserve({ ...rolling, html: "Private HTML must not reach journal" }), true);
  assert.deepEqual(await a.read(projectId), rolling);
  await f.switchTo("B");
  assert.equal(await (await f.capture()).read(projectId), null);
  await f.switchTo("A");
  assert.deepEqual(await (await f.capture()).read(projectId), rolling);
});

test("production bound journal retains rolling promotion metadata only under explicit composition", async () => {
  const f = fixture(PRODUCTION_STUDIO_MODE);
  await f.controller.refresh();
  const rolling = {
    ...record,
    baseRevisionId: otherId,
    draftVersion: 1,
    rollingToken: "44444444-4444-4444-8444-444444444444",
  };
  const off = await f.capture();
  await assert.rejects(off.reserve(rolling), /Invalid rolling receipt token/);
  const on = await f.capture({ rollingAutosave: true });
  assert.equal(await on.reserve({ ...rolling, html: "never stored" }), true);
  assert.deepEqual(await on.read(projectId), rolling);
  await assert.rejects(off.read(projectId), /Invalid stored metadata/);
  await f.switchTo("B");
  const other = await f.capture({ rollingAutosave: true });
  assert.equal(await other.read(projectId), null);
  await f.switchTo("A");
  assert.deepEqual(await (await f.capture({ rollingAutosave: true })).read(projectId), rolling);
});

test("metadata journal stores no name and uses separate stable owner namespace", async () => {
  const f = fixture();
  await f.switchTo("A");
  const settings = await f.capture({ name: "lw-test-pending-meta", recordKind: "metadata" });
  const rename = {
    projectId,
    operationId,
    expectedMetadataVersion: 1,
    contentHash: "b".repeat(64),
  };
  assert.equal(await settings.reserve({ ...rename, title: "Never stored" }), true);
  assert.deepEqual(await settings.read(projectId), rename);
  assert.equal(await (await f.capture()).read(projectId), null);
  await f.switchTo("B");
  assert.equal(
    await (
      await f.capture({ name: "lw-test-pending-meta", recordKind: "metadata" })
    ).read(projectId),
    null,
  );
  await f.switchTo("A");
  assert.deepEqual(
    await (
      await f.capture({ name: "lw-test-pending-meta", recordKind: "metadata" })
    ).read(projectId),
    rename,
  );
  assert.equal(JSON.stringify(f.calls).includes("Never stored"), false);
});
