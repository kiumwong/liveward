import test from "node:test";
import assert from "node:assert/strict";
import { stageWorkspaceBrowserAssets } from "../scripts/stage-workspace-browser.mjs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { after } from "node:test";
const stageRoot = await mkdtemp(join(tmpdir(), "lw-studio-fixture-"));
await stageWorkspaceBrowserAssets({ mode: "test", outputDir: stageRoot });
const generated = await import(pathToFileURL(join(stageRoot, "entry.mjs")).href);
after(() => rm(stageRoot, { recursive: true, force: true }));
import { createVerifiedWorkspacePorts } from "../public/join/verified-workspace-ports.mjs";
const A = "w1_" + "A".repeat(43),
  B = "w1_" + "B".repeat(43);
const wire = (accountRef) =>
  Response.json(
    { status: "authenticated", accountRef, expiresAt: new Date(Date.now() + 60_000).toISOString() },
    { headers: { "Cache-Control": "private, no-store" } },
  );
test("one staged binding owns real capture and generation/quota identity; switch invalidates old lease", async () => {
  let account = A,
    hidden = 0,
    reads = 0,
    storage = 0;
  const ports = createVerifiedWorkspacePorts({
    mode: "test",
    generated,
    fetchFn: async (url) => {
      assert.equal(url, "/api/workspace/account-binding");
      reads++;
      return wire(account);
    },
    hide: () => hidden++,
    readIndexedDB: () => {
      storage++;
      throw Error("denied");
    },
    allowTransfer: () => false,
    allowBriefTransfer: () => false,
  });
  try {
    assert.equal(ports.getIdentity(), null);
    const p = ports.refresh();
    assert.equal(ports.refresh(), p);
    const a = await p;
    assert.equal(a.accountRef, A);
    assert.equal(a.verified, true);
    assert.equal(reads, 1);
    const lease = await ports.captureClient();
    assert.ok(lease?.contextIsCurrent());
    account = B;
    const next = ports.refresh();
    assert.equal(ports.getIdentity(), null);
    assert.equal(lease.contextIsCurrent(), false);
    assert.equal((await next).accountRef, B);
    assert.equal((await lease.client.list()).status, "session_changed");
    const newLease = await ports.captureClient();
    assert.ok(newLease?.contextIsCurrent());
    assert.equal(storage, 2);
    assert.ok(hidden >= 2);
    await lease.close();
    await newLease.close();
  } finally {
    ports.dispose();
  }
});
test("unverified or incomplete composition cannot capture", async () => {
  assert.throws(() => createVerifiedWorkspacePorts({ mode: "production", generated }));
  const ports = createVerifiedWorkspacePorts({
    mode: "test",
    generated,
    fetchFn: async () =>
      Response.json(
        { status: "anonymous" },
        { status: 401, headers: { "Cache-Control": "no-store" } },
      ),
    hide: () => {},
    readIndexedDB: () => undefined,
    allowTransfer: () => false,
    allowBriefTransfer: () => false,
  });
  try {
    assert.equal(await ports.refresh(), null);
    assert.equal(await ports.captureClient(), null);
  } finally {
    ports.dispose();
  }
});

test("account-owned memory recovery does not expose A draft to B, allows same A return", async () => {
  let account = A;
  const projectId = "11111111-1111-4111-8111-111111111111";
  const draft = {
    projectId,
    baseRevisionId: null,
    draftVersion: 0,
    html: "<html><body>Unsaved synthetic A</body></html>",
  };
  const ports = createVerifiedWorkspacePorts({
    mode: "test",
    generated,
    fetchFn: async () => wire(account),
    hide: () => {},
    readIndexedDB: () => undefined,
    allowTransfer: () => false,
    allowBriefTransfer: () => false,
  });
  try {
    await ports.refresh();
    assert.equal(ports.currentBuffer().retain(draft).status, "retained");
    account = B;
    await ports.refresh();
    assert.equal(ports.currentBuffer().read(projectId).status, "empty");
    account = A;
    await ports.refresh();
    assert.deepEqual(ports.currentBuffer().read(projectId), { status: "ok", draft });
  } finally {
    ports.dispose();
  }
});

import { connectVerifiedWorkspaceLifecycle } from "../public/join/verified-workspace-ports.mjs";
test("a running Create keeps its lease across a tab switch, but not across leaving or signing out", async () => {
  let running = true;
  let kept = 0;
  const ports = createVerifiedWorkspacePorts({
    mode: "test",
    generated,
    fetchFn: async () => wire(A),
    hide: () => {},
    readIndexedDB: () => undefined,
    allowTransfer: () => false,
    allowBriefTransfer: () => false,
  });
  const doc = new EventTarget(),
    win = new EventTarget(),
    logout = new EventTarget();
  const show = (state) => {
    doc.visibilityState = state;
    doc.dispatchEvent(new Event("visibilitychange"));
  };
  doc.visibilityState = "visible";
  let checks = 0;
  const disconnect = connectVerifiedWorkspaceLifecycle({
    ports,
    doc,
    win,
    logout,
    refresh: async () => {
      checks++;
    },
    keepWhileHidden: () => running,
    onKept: () => kept++,
  });
  try {
    await ports.refresh();
    const held = ports.getIdentity();
    show("hidden");
    assert.deepEqual(ports.getIdentity(), held);
    show("visible");
    await disconnect.whenIdle();
    assert.equal(checks, 1, "coming back still re-checks the session");
    assert.equal(ports.getIdentity().epoch, held.epoch);
    assert.equal(kept, 1);
    // A real navigation while hidden ends the kept lease; only becoming visible resumes.
    show("hidden");
    win.dispatchEvent(new Event("popstate"));
    assert.equal(ports.getIdentity(), null);
    assert.equal(await ports.refresh(), null);
    assert.equal(checks, 1);
    show("visible");
    await disconnect.whenIdle();
    await ports.refresh();
    running = false;
    show("hidden");
    assert.equal(ports.getIdentity(), null);
    assert.equal(kept, 2, "nothing is kept when no Create is running");
    running = true;
    for (const leave of [
      () => win.dispatchEvent(new Event("pagehide")),
      () => logout.dispatchEvent(new Event("click")),
    ]) {
      show("visible");
      win.dispatchEvent(new Event("pageshow"));
      await disconnect.whenIdle();
      await ports.refresh();
      assert.equal(ports.getIdentity()?.accountRef, A);
      leave();
      assert.equal(ports.getIdentity(), null);
    }
  } finally {
    disconnect();
    ports.dispose();
  }
});

test("actual staged lease fences on pagehide, hidden visibility and logout before network verification", async () => {
  let reads = 0;
  const ports = createVerifiedWorkspacePorts({
    mode: "test",
    generated,
    fetchFn: async () => {
      reads++;
      return wire(A);
    },
    hide: () => {},
    readIndexedDB: () => undefined,
    allowTransfer: () => false,
    allowBriefTransfer: () => false,
  });
  const doc = new EventTarget(),
    win = new EventTarget(),
    logout = new EventTarget();
  doc.visibilityState = "visible";
  const disconnect = connectVerifiedWorkspaceLifecycle({
    ports,
    doc,
    win,
    logout,
    refresh: ports.refresh,
  });
  try {
    await ports.refresh();
    const lease = await ports.captureClient();
    doc.visibilityState = "hidden";
    doc.dispatchEvent(new Event("visibilitychange"));
    assert.equal(ports.getIdentity(), null);
    assert.equal(lease.contextIsCurrent(), false);
    assert.equal(await ports.refresh(), null);
    assert.equal(reads, 1);
    doc.visibilityState = "visible";
    doc.dispatchEvent(new Event("visibilitychange"));
    assert.equal((await ports.refresh()).accountRef, A);
    win.dispatchEvent(new Event("pagehide"));
    assert.equal(ports.getIdentity(), null);
    assert.equal(await ports.refresh(), null);
    win.dispatchEvent(new Event("pageshow"));
    await ports.refresh();
    assert.equal(reads, 3);
    logout.dispatchEvent(new Event("click"));
    assert.equal(ports.getIdentity(), null);
    win.dispatchEvent(new Event("focus"));
    assert.equal(await ports.refresh(), null);
    assert.equal(reads, 3);
    await lease.close();
  } finally {
    disconnect();
    ports.dispose();
  }
});

import { fakeCreationIndexedDB } from "./fake-creation-indexeddb.mjs";
test("durable create recovery across controller reload uses original operation only, never stores brief/title", async () => {
  const indexedDB = fakeCreationIndexedDB();
  const op1 = "11111111-1111-4111-8111-111111111111",
    op2 = "22222222-2222-4222-8222-222222222222",
    project = "33333333-3333-4333-8333-333333333333";
  const title = "Private test café",
    brief = "Sensitive synthetic brief";
  let account = A,
    requests = [];
  const make = () =>
    createVerifiedWorkspacePorts({
      mode: "test",
      generated,
      hide: () => {},
      readIndexedDB: () => indexedDB,
      allowTransfer: () => false,
      allowBriefTransfer: () => true,
      fetchFn: async (url, init) => {
        if (url === "/api/workspace/account-binding") return wire(account);
        assert.equal(url, "/api/projects");
        const request = JSON.parse(init.body);
        requests.push(request);
        // Model first server-created operation with lost HTTP reply.
        if (requests.length === 1) throw Error("synthetic lost reply");
        return Response.json(
          { project: { id: project, title: request.title, inputVersion: 1, revisionId: null } },
          { status: 201 },
        );
      },
    });
  let ports = make();
  await ports.refresh();
  const first = await ports.createDurably({ title, brief, operationId: op1 });
  assert.equal(first.action, "unknown");
  assert.equal(requests.length, 1);
  const persisted = indexedDB.records();
  assert.equal(persisted.length, 1);
  assert.equal(persisted[0].operationId, op1);
  assert.deepEqual(Object.keys(persisted[0]).sort(), [
    "baseRevisionId",
    "contentHash",
    "draftVersion",
    "operationId",
    "projectId",
  ]);
  assert.ok(!JSON.stringify(persisted).includes(title));
  assert.ok(!JSON.stringify(persisted).includes(brief));
  ports.dispose();
  account = B;
  ports = make();
  await ports.refresh();
  assert.equal((await ports.readCreationPending()).status, "empty");
  ports.dispose();
  account = A;
  ports = make();
  await ports.refresh();
  try {
    assert.equal((await ports.readCreationPending()).status, "pending");
    assert.equal(requests.length, 1);
    const changed = await ports.createDurably({ title, brief: "Changed", operationId: op2 });
    assert.equal(changed.reason, "creation_unconfirmed");
    assert.equal(requests.length, 1);
    const recovered = await ports.createDurably({ title, brief, operationId: op2 });
    assert.equal(recovered.action, "accept");
    assert.equal(recovered.operationId, op1);
    assert.equal(requests.length, 2);
    assert.equal(requests[1].operationId, op1);
    assert.equal((await ports.readCreationPending()).status, "empty");
    assert.equal(indexedDB.records().length, 0);
  } finally {
    ports.dispose();
  }
});
test("denied creation journal refuses before POST", async () => {
  let posts = 0;
  const ports = createVerifiedWorkspacePorts({
    mode: "test",
    generated,
    hide: () => {},
    readIndexedDB: () => {
      throw Error("denied");
    },
    allowTransfer: () => false,
    allowBriefTransfer: () => true,
    fetchFn: async (url) => {
      if (url === "/api/workspace/account-binding") return wire(A);
      posts++;
      throw Error("unexpected");
    },
  });
  try {
    await ports.refresh();
    assert.equal(
      (
        await ports.createDurably({
          title: "Test",
          brief: "Test",
          operationId: "11111111-1111-4111-8111-111111111111",
        })
      ).reason,
      "storage_unavailable",
    );
    assert.equal(posts, 0);
  } finally {
    ports.dispose();
  }
});

test("whole lifecycle refresh coalesces focus storms, retries once after a new epoch, and never resumes after logout", async () => {
  const doc = new EventTarget(),
    win = new EventTarget(),
    logout = new EventTarget();
  doc.visibilityState = "visible";
  let refreshes = 0,
    pauses = 0,
    signouts = 0;
  const gates = [];
  const ports = {
    pause() {
      pauses++;
    },
    resume() {},
    signOut() {
      signouts++;
    },
  };
  const disconnect = connectVerifiedWorkspaceLifecycle({
    ports,
    doc,
    win,
    logout,
    refresh: async (current) => {
      refreshes++;
      await new Promise((resolve) => gates.push({ resolve, current }));
      return current();
    },
  });
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  try {
    for (let n = 0; n < 10; n++) {
      win.dispatchEvent(new Event("focus"));
      win.dispatchEvent(new Event("pageshow"));
      doc.dispatchEvent(new Event("visibilitychange"));
    }
    await tick();
    assert.equal(refreshes, 1);
    assert.equal(gates[0].current(), true);
    doc.visibilityState = "hidden";
    doc.dispatchEvent(new Event("visibilitychange"));
    assert.equal(pauses, 1);
    assert.equal(gates[0].current(), false);
    doc.visibilityState = "visible";
    doc.dispatchEvent(new Event("visibilitychange"));
    win.dispatchEvent(new Event("focus"));
    await tick();
    assert.equal(refreshes, 1);
    gates[0].resolve();
    await tick();
    assert.equal(refreshes, 2);
    assert.equal(gates[1].current(), true);
    logout.dispatchEvent(new Event("click"));
    assert.equal(signouts, 1);
    assert.equal(gates[1].current(), false);
    win.dispatchEvent(new Event("focus"));
    doc.dispatchEvent(new Event("visibilitychange"));
    gates[1].resolve();
    await tick();
    assert.equal(refreshes, 2);
  } finally {
    disconnect();
  }
});

test("case 54 pagehide latch releases only on pageshow and logout is terminal", async () => {
  const doc = new EventTarget(),
    win = new EventTarget(),
    logout = new EventTarget();
  doc.visibilityState = "visible";
  let pauses = 0,
    resumes = 0,
    refreshes = 0,
    signouts = 0,
    guard;
  const disconnect = connectVerifiedWorkspaceLifecycle({
    ports: {
      pause() {
        pauses++;
      },
      resume() {
        resumes++;
      },
      signOut() {
        signouts++;
      },
    },
    doc,
    win,
    logout,
    refresh: async (current) => {
      refreshes++;
      guard = current;
    },
  });
  const tick = () => new Promise((r) => setImmediate(r));
  try {
    win.dispatchEvent(new Event("pagehide"));
    assert.equal(pauses, 1);
    win.dispatchEvent(new Event("focus"));
    doc.dispatchEvent(new Event("visibilitychange"));
    await tick();
    assert.equal(refreshes, 0);
    assert.equal(resumes, 0);
    win.dispatchEvent(new Event("pageshow"));
    win.dispatchEvent(new Event("focus"));
    await tick();
    assert.equal(refreshes, 1);
    assert.equal(guard(), true);
    logout.dispatchEvent(new Event("click"));
    assert.equal(signouts, 1);
    assert.equal(guard(), false);
    doc.visibilityState = "hidden";
    doc.dispatchEvent(new Event("visibilitychange"));
    win.dispatchEvent(new Event("pagehide"));
    assert.equal(pauses, 1, "terminal logout must not invoke a later pause");
    doc.visibilityState = "visible";
    win.dispatchEvent(new Event("pageshow"));
    win.dispatchEvent(new Event("focus"));
    await tick();
    assert.equal(refreshes, 1);
  } finally {
    disconnect();
  }
});
